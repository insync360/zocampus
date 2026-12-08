#!/usr/bin/env bash
# Publishes the React build (dist/) to the app bucket that CloudFront serves, in three phases:
#
#   bash scripts/deploy/publish-app.sh assets   <build dir> <app bucket>
#       Before the servers roll. Uploads the content-hashed files under assets/ (immutable for a year). Nothing
#       references them yet, so users still get the old app.
#   bash scripts/deploy/publish-app.sh activate <build dir> <app bucket>
#       After the servers rolled. Uploads every unhashed file (sw.js, the manifest, icons) and index.html last, all
#       no-cache, which switches users to the new app. If the rollout fails first, the old app stays live.
#       Staging's app bucket alone gets apps/android-twa/staging/assetlinks.json in place of the build's: it trusts the
#       Android test app's key, which must never be in a build (production is given the archive staging verified).
#       Every other bucket keeps the build's own file (Play's app-signing key for in.zocampus.app, which the TWA and the
#       native app share), and gets nothing at all if that file names the staging package or a staging key.
#       The iOS universal-links file (.well-known/apple-app-site-association) is built with a placeholder Team ID. It
#       goes up only with APPLE_TEAM_ID set: the placeholder becomes that Team ID, and the bundle id becomes the
#       staging app's on staging's bucket. Without APPLE_TEAM_ID it isn't published (a warning; universal links stay
#       off); a malformed APPLE_TEAM_ID or file stops the publish before anything is uploaded. The placeholder is never
#       served. Always application/json, as Apple requires (the name has no extension).
#   bash scripts/deploy/publish-app.sh prune    <build dir> <app bucket> [<previous build dir>]
#       After the CloudFront invalidation. Deletes objects that neither this build nor the previous one has, so a
#       tab that loaded the previous app can still lazy-load its chunks. It fails safe: see the prune case below.
set -euo pipefail
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/lib"
staging_links="$lib_dir/../../../apps/android-twa/staging/assetlinks.json"
staging_keys="$lib_dir/../../../apps/android-twa/staging/signing-fingerprints.json"
# shellcheck source-path=SCRIPTDIR source=lib/aws.sh
source "$lib_dir/aws.sh"

phase="${1:-}"
dir="${2:-}"
bucket="${3:-}"
keep_dir="${4:-}"
if [[ ! "$phase" =~ ^(assets|activate|prune)$ ]] || [[ ! -f "$dir/index.html" ]] || [[ -z "$bucket" ]]; then
  echo "usage: publish-app.sh assets|activate|prune <build dir containing index.html> <app bucket> [<previous build dir>]" >&2
  exit 2
fi

IMMUTABLE='public, max-age=31536000, immutable'
NO_CACHE='no-cache'

LINKS='.well-known/assetlinks.json'
AASA='.well-known/apple-app-site-association'
# shared/installApp.ts APPLE_TEAM_ID_PLACEHOLDER, and the iOS bundle ids (apps/mobile/app.config.ts).
AASA_PLACEHOLDER='APPLE_TEAM_ID'
IOS_BUNDLE='in.zocampus.app'
IOS_STAGING_BUNDLE='in.zocampus.app.staging'

# The exact name infra/modules/storage gives staging's app bucket; anything else is not staging.
is_staging_app_bucket() { [[ "$1" =~ ^school-os-staging-app-[0-9]{12}$ ]]; }

# One statement, for the test app and no other, with a signing fingerprint.
check_staging_links() {
  if ! node -e '
    const links = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const t = links[0].target
    const keys = t.sha256_cert_fingerprints
    const ok =
      links.length === 1 &&
      links[0].relation.includes("delegate_permission/common.handle_all_urls") &&
      t.namespace === "android_app" &&
      t.package_name === "in.zocampus.app.staging" &&
      keys.length > 0 &&
      keys.every((k) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(k))
    process.exit(ok ? 0 : 1)
  ' <"$staging_links" 2>/dev/null; then
    echo "::error::$staging_links is missing or isn't the test app's assetlinks.json: nothing uploaded (npm run twa:manifest)" >&2
    return 1
  fi
}

# Anywhere but staging: the build's links must not trust the staging package or any staging key (taken from staging's
# links file and its fingerprints file, whichever exist). The build only ever reads Play's fingerprints, so this
# catches a mistake, not a normal build. It fails closed: with no staging fingerprint to compare against (both files
# missing, empty or unreadable) nothing is uploaded, rather than checking the package name alone.
check_build_links() {
  local links="$1/$LINKS" status=0
  [[ -f "$links" ]] || return 0
  STAGING_LINKS="$staging_links" STAGING_KEYS="$staging_keys" node -e '
    const fs = require("fs")
    const read = (f) => { try { return fs.readFileSync(f, "utf8") } catch { return "" } }
    const text = fs.readFileSync(0, "utf8").toUpperCase()
    const keys = new Set([...(read(process.env.STAGING_LINKS) + read(process.env.STAGING_KEYS))
      .toUpperCase().matchAll(/([0-9A-F]{2}:){31}[0-9A-F]{2}/g)].map((m) => m[0]))
    if (keys.size === 0) process.exit(3)
    const bad = text.includes("IN.ZOCAMPUS.APP.STAGING") || [...keys].some((k) => text.includes(k))
    process.exit(bad ? 1 : 0)
  ' <"$links" 2>/dev/null || status=$?
  case "$status" in
    0) return 0 ;;
    3) echo "::error::no staging fingerprint could be read from $staging_links or $staging_keys, so $LINKS can't be checked: nothing uploaded to $bucket" >&2 ;;
    1) echo "::error::$LINKS in the build trusts the staging app or a staging key: nothing uploaded to $bucket" >&2 ;;
    *) echo "::error::$LINKS could not be checked (node exited $status): nothing uploaded to $bucket" >&2 ;;
  esac
  return 1
}

# Writes the Apple file to publish into $apple_file, or leaves it empty when there is nothing to publish (the build has
# no such file, or APPLE_TEAM_ID is unset). Returns 1, uploading nothing, on a malformed Team ID or file.
apple_file=''
prepare_apple_links() {
  local src="$1/$AASA" team="${APPLE_TEAM_ID:-}" bundle="$IOS_BUNDLE" status=0
  [[ -f "$src" ]] || return 0
  if [[ -z "$team" ]]; then
    echo "::warning::APPLE_TEAM_ID is not set: $AASA not published to $bucket (iOS universal links stay off)" >&2
    return 0
  fi
  if [[ ! "$team" =~ ^[A-Z0-9]{10}$ ]]; then
    echo "::error::APPLE_TEAM_ID is not an Apple Team ID (ten upper-case letters and digits): nothing uploaded to $bucket" >&2
    return 1
  fi
  is_staging_app_bucket "$bucket" && bundle="$IOS_STAGING_BUNDLE"
  apple_file="$(mktemp)"
  # The build's file must be exactly what the build writes: one entry, the production app under the placeholder.
  TEAM="$team" BUNDLE="$bundle" PLACEHOLDER="$AASA_PLACEHOLDER" PROD="$IOS_BUNDLE" node -e '
    const e = process.env
    const aasa = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const details = aasa && aasa.applinks && aasa.applinks.details
    const d = Array.isArray(details) && details.length === 1 ? details[0] : null
    const ok =
      d && Array.isArray(d.appIDs) && d.appIDs.length === 1 && d.appIDs[0] === `${e.PLACEHOLDER}.${e.PROD}` &&
      Array.isArray(d.components) && d.components.length > 0
    if (!ok) process.exit(1)
    d.appIDs = [`${e.TEAM}.${e.BUNDLE}`]
    const out = JSON.stringify(aasa, null, 2)
    if (out.includes(e.PLACEHOLDER)) process.exit(1)
    process.stdout.write(out + "\n")
  ' <"$src" >"$apple_file" 2>/dev/null || status=$?
  if ((status)); then
    echo "::error::$AASA in the build isn't the placeholder file the build writes: nothing uploaded to $bucket" >&2
    rm -f "$apple_file"
    apple_file=''
    return 1
  fi
}

list_files() { (cd "$1" && find . -type f | sed 's#^\./##'); }

case "$phase" in
  assets)
    # Hashed names: the same name always means the same bytes, so a size check is enough to skip unchanged files.
    if [[ -d "$dir/assets" ]]; then
      aws s3 sync "$dir/assets" "s3://$bucket/assets" --size-only --cache-control "$IMMUTABLE" --no-progress
    fi
    ;;

  activate)
    # Always copied, never synced: a rollback's older files can have the same size and an older timestamp, and
    # sync would skip them. index.html goes last.
    own_links=()
    if is_staging_app_bucket "$bucket"; then
      check_staging_links
      own_links=(--exclude "$LINKS")
    else
      check_build_links "$dir"
    fi
    prepare_apple_links "$dir"
    # The build's Apple file is never copied as it is: it holds the placeholder (prepare_apple_links).
    aws s3 cp "$dir" "s3://$bucket" --recursive --exclude 'assets/*' --exclude 'index.html' \
      --exclude '*.webmanifest' --exclude "$AASA" ${own_links[@]+"${own_links[@]}"} --cache-control "$NO_CACHE" \
      --no-progress
    if ((${#own_links[@]})); then
      aws s3 cp "$staging_links" "s3://$bucket/$LINKS" --content-type 'application/json' \
        --cache-control "$NO_CACHE" --no-progress
    fi
    if [[ -n "$apple_file" ]]; then
      aws s3 cp "$apple_file" "s3://$bucket/$AASA" --content-type 'application/json' --cache-control "$NO_CACHE" \
        --no-progress
      rm -f "$apple_file"
    fi
    if compgen -G "$dir/*.webmanifest" >/dev/null; then
      aws s3 cp "$dir" "s3://$bucket" --recursive --exclude '*' --include '*.webmanifest' \
        --content-type 'application/manifest+json' --cache-control "$NO_CACHE" --no-progress
    fi
    aws s3 cp "$dir/index.html" "s3://$bucket/index.html" --content-type 'text/html; charset=utf-8' \
      --cache-control "$NO_CACHE" --no-progress
    ;;

  prune)
    # Fails safe. The bucket listing comes from aws_out (no carriage returns: under Git Bash aws.exe ends every line
    # with CRLF, and a key ending in \r matched nothing in the keep-list, so the old loop "deleted" sw.js, the
    # manifest and the icons of the live build). A key named in the keep-list is never deleted, nor is index.html
    # (the keep-list is an associative array, compared exactly: no grep that could misread a key such as "-x.js");
    # a key holding a control character is refused (exit 1 at the end); a previous build dir that was given must
    # exist; and unless every file of this build (which assets and activate just uploaded) is in the listing, the
    # listing can't be matched against the build and nothing is deleted.
    if [[ -n "$keep_dir" && ! -d "$keep_dir" ]]; then
      echo "::error::previous build dir '$keep_dir' does not exist: nothing deleted" >&2
      exit 1
    fi
    declare -A keep=() listed=()
    build_files="$(list_files "$dir")"
    while IFS= read -r f; do [[ -n "$f" ]] && keep["$f"]=1; done <<<"$build_files"
    if [[ -n "$keep_dir" ]]; then
      prev_files="$(list_files "$keep_dir")"
      while IFS= read -r f; do [[ -n "$f" ]] && keep["$f"]=1; done <<<"$prev_files"
    fi
    keys="$(aws_out s3api list-objects-v2 --bucket "$bucket" --query 'Contents[].[Key]' --output text)"
    while IFS= read -r key; do [[ -n "$key" ]] && listed["$key"]=1; done <<<"$keys"
    missing=0
    while IFS= read -r f; do
      # The Apple file isn't uploaded without APPLE_TEAM_ID (activate), so the listing may lack it.
      [[ "$f" == "$AASA" ]] && continue
      if [[ -n "$f" && -z "${listed[$f]:-}" ]]; then
        echo "::error::the listing of s3://$bucket lacks $f, which this build just uploaded" >&2
        missing=1
      fi
    done <<<"$build_files"
    if ((missing)) || [[ -z "${listed[index.html]:-}" ]]; then
      echo "::error::the bucket listing doesn't match this build: nothing deleted" >&2
      exit 1
    fi
    refused=0
    while IFS= read -r key; do
      [[ -z "$key" || "$key" == "None" ]] && continue
      if has_control_char "$key"; then
        echo "::error::refusing to delete a key with a control character: $(printf '%q' "$key")" >&2
        refused=1
        continue
      fi
      if [[ "$key" == "index.html" || -n "${keep[$key]:-}" ]]; then
        continue
      fi
      aws s3 rm "s3://$bucket/$key" --only-show-errors
      echo "Deleted $key"
    done <<<"$keys"
    exit "$refused"
    ;;
esac
