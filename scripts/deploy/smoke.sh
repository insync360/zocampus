#!/usr/bin/env bash
# Post-deploy smoke test through CloudFront, with retries (CloudFront and fresh instances can take a minute).
#
# Usage: bash scripts/deploy/smoke.sh <cloudfront domain> [check api: true|false] [expected release sha]
#   GET https://<domain>/            must return 2xx with the app's index.html
#   GET https://<domain>/api/health  must return 2xx JSON whose "release" equals the expected sha (when given), so a
#                                    placeholder ("release":"placeholder") or a server still on the old build never
#                                    passes. Skipped when the second argument is false.
#
# The /api/health contract (Prompt 3): JSON including "release": the RELEASE_SHA the instance booted.
#
# SMOKE_ATTEMPTS (default 18) and SMOKE_DELAY_SECONDS (default 10) bound the API retries.
set -euo pipefail

domain="${1:?usage: smoke.sh <cloudfront domain> [true|false] [expected sha]}"
check_api="${2:-true}"
expected="${3:-}"
attempts="${SMOKE_ATTEMPTS:-18}"
delay="${SMOKE_DELAY_SECONDS:-10}"
domain="${domain#https://}"
domain="${domain%/}"

if [[ -n "$expected" && ! "$expected" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::expected release must be a full git sha, got '$expected'"
  exit 2
fi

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

if [[ "$check_api" != "true" ]]; then
  echo "::notice::API smoke test skipped"
  exit 0
fi

echo "GET https://$domain/api/health${expected:+ (expecting release $expected)}"
for ((i = 1; i <= attempts; i++)); do
  if health="$(curl -fsS --connect-timeout 5 --max-time 15 "https://$domain/api/health" 2>/dev/null)"; then
    if [[ -z "$expected" ]]; then
      echo "  ok: $health"
      exit 0
    fi
    release=""
    if [[ "$health" =~ \"release\"[[:space:]]*:[[:space:]]*\"([^\"]*)\" ]]; then
      release="${BASH_REMATCH[1]}"
    fi
    if [[ "$release" == "$expected" ]]; then
      echo "  ok: release $release"
      exit 0
    fi
    echo "  attempt $i: release is '${release:-missing}', not $expected"
  else
    echo "  attempt $i: /api/health did not answer 2xx"
  fi
  if ((i < attempts)); then sleep "$delay"; fi
done
echo "::error::https://$domain/api/health never reported release $expected"
exit 1
