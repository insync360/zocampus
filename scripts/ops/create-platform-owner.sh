#!/usr/bin/env bash
# Creates the first platform owner on an AWS environment, where the seed's local demo owner never exists, and prints
# a one-time enrolment link for them: the release's own dist/platform-owner.js, run on the operator's machine through
# the same SSM tunnel, IAM tokens and allowlisted node environment as seed-remote.sh (scripts/deploy/lib/tunnel.sh).
#
# Usage: bash scripts/ops/create-platform-owner.sh <server-<sha>.tgz> <environment> --email <address> [--name <name>] [--reissue] [--production]
#
#   staging | production   the environment (anything else is refused); production also needs --production
#   --email                the owner's email (they sign in to /platform with it)
#   --name                 their name (default "Platform owner"; kept as it is for an existing account if omitted)
#   --reissue              revoke the open link and issue a new one; needed when the owner already has a password
#                          (using the new link replaces their password and authenticator: the recovery path)
#   --production           required with production, refused with staging (production needs the user's approval)
#
# What it prints: on stdout, the link and nothing else (https://<app>/platform/enrol#token=...). It works once, for
# 24 hours; the database keeps only the token's sha256. Open it yourself, set a password, enrol an authenticator.
# Everything else (progress, the masked log lines) goes to stderr. The link is never logged or written to a file.
#
# Who may run it: an operator, with their own AWS credentials (SSO), which may rds-db:connect as platform_app. The deploy
# role cannot (it signs in only as migrator) and must not: making an owner is a deliberate human action, never part of
# a deploy. The script refuses to run in GitHub Actions.
#
# Environment (all optional): AWS_REGION (ap-south-1), LOCAL_PORT (a free port from 15432),
# TUNNEL_WAIT_SECONDS (60), TOKEN_REFRESH_SECONDS (600).
#
# Needs: bash (Git Bash on Windows), tar, node 22, the AWS CLI v2 and the Session Manager plugin.
# Exit codes: 0 link issued, 1 failure, 2 bad usage, a refused environment or a refusal (an owner with a password
# already exists, or a link is still open: pass --reissue), 3 no running app server to tunnel through.
set -euo pipefail
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/../deploy/lib"
# shellcheck source-path=SCRIPTDIR source=../deploy/lib/tunnel.sh
source "$lib_dir/tunnel.sh"

usage() {
  sed -n '6,14p' "$0" >&2
  exit 2
}

archive="${1:-}"
env_name="${2:-}"
owner_args=()
email=""
production=false
if (($# >= 2)); then
  set -- "${@:3}"
  while (($# > 0)); do
    case "$1" in
      --email | --name)
        if (($# < 2)) || [[ -z "$2" || "$2" == --* ]]; then usage; fi
        if [[ "$1" == --email ]]; then email="$2"; fi
        owner_args+=("$1" "$2")
        shift 2
        ;;
      --reissue)
        owner_args+=(--reissue)
        shift
        ;;
      --production)
        production=true
        shift
        ;;
      *) usage ;;
    esac
  done
fi
if [[ -z "$archive" || ! "$env_name" =~ ^[a-z][a-z0-9-]{0,30}$ || -z "$email" ]]; then usage; fi
if [[ ! -f "$archive" ]]; then
  echo "no such archive: $archive" >&2
  exit 2
fi

# --- The guards, before anything touches AWS.
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  echo "create-platform-owner.sh is an operator's tool: making a platform owner is never part of a deploy. Run it" >&2
  echo "from your own machine with your own AWS credentials." >&2
  exit 2
fi
case "$env_name" in
  staging)
    if [[ "$production" == true ]]; then
      echo "--production is for production only" >&2
      exit 2
    fi
    ;;
  production)
    if [[ "$production" != true ]]; then
      echo "refusing production without --production (a production owner needs the user's approval)" >&2
      exit 2
    fi
    ;;
  *)
    echo "refusing $env_name: only staging or production (locally, use npm run platform:owner)" >&2
    exit 2
    ;;
esac

region="${AWS_REGION:-ap-south-1}"
# Derived from the environment name only, so nothing may point the run at another environment's group, tunnel or
# parameters.
asg="school-os-$env_name-app"
document="school-os-$env_name-db-tunnel"
param_root="/school-os/$env_name"
for override in ASG_NAME DB_TUNNEL_DOCUMENT PARAM_ROOT; do
  if [[ -n "${!override:-}" ]]; then
    echo "$override is not supported by create-platform-owner.sh (it would bypass the environment guards): unset it" >&2
    exit 2
  fi
done
wait_seconds="${TUNNEL_WAIT_SECONDS:-60}"
run_as=""

require_tools
tunnel_init

# --- The release's own platform-owner.js and CA bundle.
extract_release "$archive" dist/platform-owner.js certs/rds-global-bundle.pem package.json
echo "Creating a platform owner on $env_name with release ${revision:-unknown}" >&2

read_db_params

# --- Where the app is, for the link: the API's own APP_BASE_URL (a plain String parameter under /app/).
if ! app_base_url="$(aws_out ssm get-parameter --region "$region" --name "$param_root/app/APP_BASE_URL" \
  --query Parameter.Value --output text)" || [[ ! "$app_base_url" =~ ^https://[^/[:space:]]+$ ]]; then
  echo "could not read an https origin from $param_root/app/APP_BASE_URL (apply infra/envs/$env_name first)" >&2
  exit 1
fi

find_instance
# Progress to stderr: stdout carries the link only.
open_tunnel >&2

# --- Who signs in: platform_app only (withPlatform), with an IAM token in a file, re-minted while it runs.
platform_token="$work/token/platform_app"
if ! token="$(mint_token platform_app)" || [[ -z "$token" ]]; then
  echo "could not mint an IAM token for platform_app" >&2
  exit 1
fi
write_token "$platform_token" "$token"
unset token
start_token_refresher "${TOKEN_REFRESH_SECONDS:-600}" platform_app "$platform_token"

base_node_env
node_env+=(
  APP_ENV="$env_name"
  APP_BASE_URL="$app_base_url"
  OPS_DB_AUTH=password
  OPS_PLATFORM_DB_USER=platform_app
  "OPS_PLATFORM_DB_PASSWORD_FILE=$(native_path "$platform_token")"
)

status=0
# node's stdout (the link) goes straight to the operator's terminal; its log lines go to stderr.
run_node dist/platform-owner.js "${owner_args[@]}" || status=$?
if ((status == 2)); then
  echo "platform-owner.js refused (see the log above); nothing was changed" >&2
  exit 2
fi
if ((status != 0)); then
  echo "platform-owner.js failed (exit $status)" >&2
  echo "If its log above shows 28P01 or 28000, the database rejected the sign-in: your credentials need" >&2
  echo "rds-db:connect as platform_app (an operator's SSO role; never the deploy role)." >&2
  exit 1
fi
echo "Enrolment link issued on $env_name: open it within 24 hours (it works once)." >&2
