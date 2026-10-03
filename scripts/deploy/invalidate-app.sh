#!/usr/bin/env bash
# Invalidates the app's entry points (/index.html and /) in CloudFront and waits for the invalidation to complete.
# Runs after publish-app.sh activate, before publish-app.sh prune (see docs/backend/deploy.md).
#
# Usage: bash scripts/deploy/invalidate-app.sh <CloudFront distribution id>
#
# Works on the Linux runners and from an operator's Git Bash on Windows:
#   - Git Bash (MSYS) rewrites arguments that look like POSIX paths, so '/index.html' and '/' would reach aws.exe as
#     C:/Program Files/Git/index.html and C:/Program Files/Git/. MSYS_NO_PATHCONV=1 (and MSYS2_ARG_CONV_EXCL='*')
#     turn that off for the create call.
#   - The invalidation id goes through aws_out (no trailing carriage return from aws.exe), and an empty or malformed
#     id fails here with a clear message instead of leaving the wait to hang or fail obscurely.
set -euo pipefail
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/lib"
# shellcheck source-path=SCRIPTDIR source=lib/aws.sh
source "$lib_dir/aws.sh"

distribution="${1:-}"
if [[ ! "$distribution" =~ ^[A-Z0-9]+$ ]]; then
  echo "usage: invalidate-app.sh <CloudFront distribution id (letters and digits)>" >&2
  exit 2
fi

id="$(MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' aws_out cloudfront create-invalidation \
  --distribution-id "$distribution" --paths '/index.html' '/' --query 'Invalidation.Id' --output text)"
if [[ -z "$id" || "$id" == "None" || ! "$id" =~ ^[A-Z0-9]+$ ]]; then
  echo "::error::CloudFront returned no usable invalidation id ('$id') for $distribution; not waiting. Check the distribution id and that /index.html and / reached CloudFront unchanged (on Git Bash: MSYS_NO_PATHCONV=1)." >&2
  exit 1
fi
echo "Invalidation $id"
aws cloudfront wait invalidation-completed --distribution-id "$distribution" --id "$id"
echo "Invalidation $id completed"
