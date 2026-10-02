#!/usr/bin/env bash
# Post-deploy smoke test through CloudFront, with retries (CloudFront and fresh instances can take a minute).
#
# Usage: bash scripts/deploy/smoke.sh <cloudfront domain> [check api: true|false]
#   GET https://<domain>/            must return 2xx with the app's index.html
#   GET https://<domain>/api/health  must return 2xx (skipped when the second argument is false)
set -euo pipefail

domain="${1:?usage: smoke.sh <cloudfront domain> [true|false]}"
check_api="${2:-true}"
domain="${domain#https://}"
domain="${domain%/}"

fetch() {
  curl -fsS --retry 12 --retry-delay 10 --retry-all-errors --connect-timeout 5 --max-time 15 "$1"
}

echo "GET https://$domain/"
body="$(fetch "https://$domain/")"
if ! grep -q 'id="root"' <<<"$body"; then
  echo "::error::https://$domain/ did not return the app's index.html"
  exit 1
fi
echo "  ok"

if [[ "$check_api" == "true" ]]; then
  echo "GET https://$domain/api/health"
  fetch "https://$domain/api/health"
  echo
  echo "  ok"
else
  echo "::notice::API smoke test skipped"
fi
