#!/usr/bin/env bash
# Publishes the React build (dist/) to the app bucket that CloudFront serves, in three phases:
#
#   bash scripts/deploy/publish-app.sh assets   <build dir> <app bucket>
#       Before the servers roll. Uploads the content-hashed files under assets/ (immutable for a year). Nothing
#       references them yet, so users still get the old app.
#   bash scripts/deploy/publish-app.sh activate <build dir> <app bucket>
#       After the servers rolled. Uploads every unhashed file (sw.js, the manifest, icons) and index.html last, all
#       no-cache, which switches users to the new app. If the rollout fails first, the old app stays live.
#   bash scripts/deploy/publish-app.sh prune    <build dir> <app bucket> [<previous build dir>]
#       After the CloudFront invalidation. Deletes objects that neither this build nor the previous one has, so a
#       tab that loaded the previous app can still lazy-load its chunks.
set -euo pipefail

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
    aws s3 cp "$dir" "s3://$bucket" --recursive --exclude 'assets/*' --exclude 'index.html' \
      --exclude '*.webmanifest' --cache-control "$NO_CACHE" --no-progress
    if compgen -G "$dir/*.webmanifest" >/dev/null; then
      aws s3 cp "$dir" "s3://$bucket" --recursive --exclude '*' --include '*.webmanifest' \
        --content-type 'application/manifest+json' --cache-control "$NO_CACHE" --no-progress
    fi
    aws s3 cp "$dir/index.html" "s3://$bucket/index.html" --content-type 'text/html; charset=utf-8' \
      --cache-control "$NO_CACHE" --no-progress
    ;;

  prune)
    keep="$(mktemp)"
    trap 'rm -f "$keep"' EXIT
    {
      list_files "$dir"
      if [[ -n "$keep_dir" && -d "$keep_dir" ]]; then list_files "$keep_dir"; fi
    } | sort -u >"$keep"
    aws s3api list-objects-v2 --bucket "$bucket" --query 'Contents[].[Key]' --output text |
      while read -r key; do
        [[ -z "$key" || "$key" == "None" ]] && continue
        if ! grep -qxF "$key" "$keep"; then
          aws s3 rm "s3://$bucket/$key" --only-show-errors
          echo "Deleted $key"
        fi
      done
    ;;
esac
