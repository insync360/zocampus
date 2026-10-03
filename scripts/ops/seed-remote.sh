#!/usr/bin/env bash
# Loads the demo school, Aarambh Public School, into an AWS environment's private RDS database (and, on staging only,
# gives its five demo staff their sign-ins): the release's own dist/seed.js --demo-school-only, run on the operator's
# machine through the same SSM tunnel as the migrate step (scripts/deploy/lib/tunnel.sh; see migrate-remote.sh).
#
# Usage: bash scripts/ops/seed-remote.sh <server-<sha>.tgz> <environment> [--reset] [--production-demo-school]
#
#   staging                   loads Aarambh and gives Priya, Meera, Ramesh, Shalini and Mary sign-ins with the password
#                             in /school-os/staging/ops/DEMO_STAFF_PASSWORD (read with the operator's credentials).
#   production                refused unless --production-demo-school is given, and then loads Aarambh only: never
#                             demo sign-ins (this script doesn't read /ops/, and seed.js refuses a password there too).
#   --reset                   staging only: delete Aarambh's rows and load them again, in one transaction.
#   any other environment     refused.
#
# Re-running is safe: the seed upserts on stable ids (only updated_at moves, and one audit entry is added).
#
# Who may run it: an operator, with their own AWS credentials (SSO AdministratorAccess), which may rds-db:connect as
# any database user. The seed signs in as app_user and platform_app (both rds_iam since migration 0002), each with an
# IAM token this script mints for it; seed.js gets the tokens in files, never AWS credentials. The deploy role can sign
# in only as migrator, so it cannot run this, and must not be given more: seeding is a deliberate operator action,
# never part of a deploy. The script refuses to run in GitHub Actions.
#
# Environment (all optional): AWS_REGION (ap-south-1), LOCAL_PORT (a free port from 15432),
# TUNNEL_WAIT_SECONDS (60), TOKEN_REFRESH_SECONDS (600).
#
# Needs: bash, tar, node 22, the AWS CLI v2 and the Session Manager plugin (session-manager-plugin).
# Exit codes: 0 seeded, 1 failure, 2 bad usage or a refused environment, 3 no running app server to tunnel through.
set -euo pipefail
# The tunnel, token and allowlisted-node pieces, shared with migrate-remote.sh (also: MSYS path conversion off).
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/../deploy/lib"
# shellcheck source-path=SCRIPTDIR source=../deploy/lib/tunnel.sh
source "$lib_dir/tunnel.sh"

usage() {
  sed -n '6,13p' "$0" >&2
  exit 2
}

archive="${1:-}"
env_name="${2:-}"
reset=false
production_demo_school=false
if (($# >= 2)); then
  for arg in "${@:3}"; do
    case "$arg" in
      --reset) reset=true ;;
      --production-demo-school) production_demo_school=true ;;
      *) usage ;;
    esac
  done
fi
if [[ -z "$archive" || ! "$env_name" =~ ^[a-z][a-z0-9-]{0,30}$ ]]; then usage; fi
if [[ ! -f "$archive" ]]; then
  echo "no such archive: $archive" >&2
  exit 2
fi

# --- The guards, before anything touches AWS.
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  echo "seed-remote.sh is an operator's tool: the deploy role cannot sign in as app_user or platform_app, and a" >&2
  echo "deploy must never seed. Run it from your own machine with your own AWS credentials." >&2
  exit 2
fi
case "$env_name" in
  staging)
    if [[ "$production_demo_school" == true ]]; then
      echo "--production-demo-school is for production only" >&2
      exit 2
    fi
    ;;
  production)
    if [[ "$production_demo_school" != true ]]; then
      echo "refusing to seed production: pass --production-demo-school to load the demo school (Aarambh) there," >&2
      echo "without any demo sign-ins" >&2
      exit 2
    fi
    if [[ "$reset" == true ]]; then
      echo "--reset is for staging only: it deletes and reloads the demo school's rows" >&2
      exit 2
    fi
    ;;
  *)
    echo "refusing to seed $env_name: only staging (or production with --production-demo-school)" >&2
    exit 2
    ;;
esac

region="${AWS_REGION:-ap-south-1}"
# Derived from the environment name only: the guards above judge that name, so nothing may point the run at another
# environment's group, tunnel or parameters (a staging --reset, or staging's sign-ins, landing on production).
asg="school-os-$env_name-app"
document="school-os-$env_name-db-tunnel"
param_root="/school-os/$env_name"
for override in ASG_NAME DB_TUNNEL_DOCUMENT PARAM_ROOT; do
  if [[ -n "${!override:-}" ]]; then
    echo "$override is not supported by seed-remote.sh (it would bypass the environment guards): unset it" >&2
    exit 2
  fi
done
wait_seconds="${TUNNEL_WAIT_SECONDS:-60}"
# Always the operator's own user: no sudo hand-off (that is for the deploy workflow's migrate step).
run_as=""

require_tools
tunnel_init

# --- The release to seed with: its own seed.js (the demo school embedded) and CA bundle.
extract_release "$archive" dist/seed.js certs/rds-global-bundle.pem package.json
echo "Seeding $env_name with release ${revision:-unknown}$([[ "$reset" == true ]] && echo ' (reset)')"

read_db_params

# --- The demo sign-ins' password: staging only, from /ops/ (outside the API's /app/ environment). Read before the
# tunnel opens, so a missing parameter stops here. Never printed; it reaches node only through its environment.
demo_password=""
if [[ "$env_name" == staging ]]; then
  demo_param="$param_root/ops/DEMO_STAFF_PASSWORD"
  if ! demo_password="$(aws_out ssm get-parameter --region "$region" --name "$demo_param" --with-decryption \
    --query Parameter.Value --output text)" || [[ -z "$demo_password" ]]; then
    echo "could not read $demo_param (create_demo_password in infra/envs/staging makes it)" >&2
    exit 1
  fi
fi

find_instance
open_tunnel

# --- Who signs in: app_user (withSchool) and platform_app (withPlatform), each with its own IAM token in a file,
# re-minted while the seed runs.
app_token="$work/token/app_user"
platform_token="$work/token/platform_app"
for pair in "app_user:$app_token" "platform_app:$platform_token"; do
  user="${pair%%:*}"
  if ! token="$(mint_token "$user")" || [[ -z "$token" ]]; then
    echo "could not mint an IAM token for $user" >&2
    exit 1
  fi
  write_token "${pair#*:}" "$token"
done
unset token
start_token_refresher "${TOKEN_REFRESH_SECONDS:-600}" app_user "$app_token" platform_app "$platform_token"

base_node_env
# APP_ENV tells seed.js where it is: demo sign-ins only with staging, and a password with production stops it.
node_env+=(
  APP_ENV="$env_name"
  SEED_DB_AUTH=password
  SEED_APP_DB_USER=app_user
  "SEED_APP_DB_PASSWORD_FILE=$(native_path "$app_token")"
  SEED_PLATFORM_DB_USER=platform_app
  "SEED_PLATFORM_DB_PASSWORD_FILE=$(native_path "$platform_token")"
)
if [[ -n "$demo_password" ]]; then node_secret_env+=("DEMO_STAFF_PASSWORD=$demo_password"); fi
seed_args=(--demo-school-only)
if [[ "$reset" == true ]]; then seed_args+=(--reset); fi

status=0
run_node dist/seed.js "${seed_args[@]}" || status=$?
unset demo_password
node_secret_env=()
if ((status != 0)); then
  echo "seed.js failed (exit $status)" >&2
  echo "If its log above shows 28P01 or 28000, the database rejected the sign-in: your credentials need" >&2
  echo "rds-db:connect as app_user and platform_app (an operator's SSO role; never the deploy role)." >&2
  exit 1
fi
echo "Seeded $env_name (release ${revision:-unknown})"
