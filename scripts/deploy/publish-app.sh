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
    aws s3 cp "$dir" "s3://$bucket" --recursive --exclude 'assets/*' --exclude 'index.html' \
      --exclude '*.webmanifest' ${own_links[@]+"${own_links[@]}"} --cache-control "$NO_CACHE" --no-progress
    if ((${#own_links[@]})); then
      aws s3 cp "$staging_links" "s3://$bucket/$LINKS" --content-type 'application/json' \
        --cache-control "$NO_CACHE" --no-progress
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
