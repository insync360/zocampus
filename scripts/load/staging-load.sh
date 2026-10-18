#!/usr/bin/env bash
# The load test against STAGING (Prompt 37; docs/runbooks/load-test.md, "A staging run"). A decision for the owner:
# it costs money (a bigger instance for the day, if that is what is being tested), it puts 10 synthetic schools into
# staging's database for the length of the test, and it sends real traffic through CloudFront. This script refuses to
# do anything but print the plan unless --confirm is given AND LOAD_TEST_CONFIRM=staging is set.
#
# It knows one environment, staging, by name: every AWS resource it touches is derived from the literal "staging",
# so there is no argument or variable that could point it at production.
#
# Usage: bash scripts/load/staging-load.sh <plan|seed|run|cleanup|status> [--confirm] [--schools N]
#
#   plan      (default) print what each step would do, and the checks; touches nothing
#   seed      load the synthetic schools (loadtest-01 ...) into staging through the SSM tunnel, as app_user and
#             platform_app with IAM tokens, WITHOUT fee records (they could never be deleted afterwards), and write
#             the manifest to MANIFEST_OUT (session tokens and the synthetic staff's password: outside the repo)
#   run       run the morning peak with k6 against https://loadtest-NN.staging.zocampus.in (needs MANIFEST)
#   cleanup   delete every row of the synthetic schools (each as itself, through row-level security), end their
#             sessions and disable their accounts. What stays: the emptied LOADTEST schools rows and their audit log.
#   status    the synthetic schools and their row counts
#
# Environment: LOAD_TEST_CONFIRM=staging (required with --confirm), K6_BIN (default k6), MANIFEST (run),
#              MANIFEST_OUT (seed: required, where to write the manifest), AWS_REGION, LOCAL_PORT, TUNNEL_WAIT_SECONDS,
#              WINDOW / VISITS / THINK_SCALE (run: as morning-peak.js).
# Needs: bash, node 22 and this checkout's npm ci (tsx), the AWS CLI v2 signed in as an operator, the Session
#        Manager plugin; k6 for run. Staging must be up (09:00 to 21:00 IST).
# Exit codes: 0 done (or the plan printed), 1 a step failed, 2 bad usage or refused, 3 staging is not running.
set -euo pipefail
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/../deploy/lib"
# shellcheck source-path=SCRIPTDIR source=../deploy/lib/tunnel.sh
source "$lib_dir/tunnel.sh"
here="$(cd "$(dirname "${BASH_SOURCE[0]//\\//}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"

usage() {
  sed -n '10,22p' "$0" >&2
  exit 2
}

command="${1:-plan}"
case "$command" in plan | seed | run | cleanup | status) ;; *) usage ;; esac
shift || true
confirm=false
schools=10
while (($#)); do
  case "$1" in
    --confirm) confirm=true ;;
    --schools)
      schools="${2:-}"
      shift
      ;;
    *) usage ;;
  esac
  shift
done
[[ "$schools" =~ ^([1-9]|1[0-9]|20)$ ]] || usage

if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  echo "staging-load.sh is an operator's tool, never run from CI." >&2
  exit 2
fi
for override in ASG_NAME DB_TUNNEL_DOCUMENT PARAM_ROOT BASE_URLS BASE_DOMAIN; do
  if [[ -n "${!override:-}" ]]; then
    echo "$override is not supported by staging-load.sh (it would bypass the target): unset it" >&2
    exit 2
  fi
done

env_name=staging
region="${AWS_REGION:-ap-south-1}"
asg="school-os-$env_name-app"
document="school-os-$env_name-db-tunnel"
param_root="/school-os/$env_name"
wait_seconds="${TUNNEL_WAIT_SECONDS:-60}"
run_as=""

plan() {
  cat <<PLAN
Load test against staging ($command): $([[ "$confirm" == true ]] && echo CONFIRMED || echo "PLAN ONLY (add --confirm)")
  1. seed     $schools synthetic schools loadtest-01..$(printf '%02d' "$schools") (LOADTEST School NN, flagged
              settings.synthetic=load-test), 1,200 students and 300 signed-in people each, no fee records; through
              the $document tunnel as app_user and platform_app (IAM tokens). Takes about a minute a school.
  2. run      k6 morning-peak.js against https://loadtest-NN.staging.zocampus.in, every school checked as
              synthetic by the API before any load is sent (WINDOW=${WINDOW:-900} s).
  3. cleanup  every synthetic school's rows deleted (as that school, under row-level security), sessions ended,
              accounts disabled. The emptied school rows and their audit log stay.
  Refused: production (not a target this script can name), any school not flagged synthetic, CI.
  Before step 1: the owner's go-ahead, staging's instance sizes for the test decided, staging up (09:00-21:00 IST).
PLAN
}

if [[ "$command" == plan || "$confirm" != true ]]; then
  plan
  if [[ "$command" != plan ]]; then echo "PLAN ONLY: nothing was done. Add --confirm (and LOAD_TEST_CONFIRM=staging)."; fi
  exit 0
fi
if [[ "${LOAD_TEST_CONFIRM:-}" != "staging" ]]; then
  echo "refusing: --confirm needs LOAD_TEST_CONFIRM=staging in the environment as well (the owner's go-ahead)" >&2
  exit 2
fi

if [[ "$command" == seed && -z "${MANIFEST_OUT:-}" ]]; then
  echo "seed needs MANIFEST_OUT=<a file outside the repository> (the manifest holds session tokens)" >&2
  exit 2
fi
if [[ "$command" == run ]]; then
  [[ -n "${MANIFEST:-}" && -f "$MANIFEST" ]] || {
    echo "run needs MANIFEST (the file seed wrote)" >&2
    exit 2
  }
  k6_bin="${K6_BIN:-k6}"
  command -v "$k6_bin" >/dev/null || {
    echo "k6 not found (set K6_BIN)" >&2
    exit 1
  }
  # morning-peak.js builds only https://loadtest-NN.staging.zocampus.in addresses for LOAD_TARGET=staging.
  LOAD_TARGET=staging LOAD_TEST_CONFIRM=staging MANIFEST="$(native_path "$MANIFEST")" \
    "$k6_bin" run "$(native_path "$here/morning-peak.js")"
  exit $?
fi

# seed, cleanup, status: the synthetic-school tooling through the tunnel.
for tool in aws node session-manager-plugin; do
  command -v "$tool" >/dev/null || {
    echo "$tool is not installed" >&2
    exit 1
  }
done
tunnel_init
mkdir -p "$work/release/certs"
cp "$repo/server/certs/rds-global-bundle.pem" "$work/release/certs/"
read_db_params
case "$db_host" in
  school-os-staging.*) ;;
  *)
    echo "refusing: $param_root/app/DB_HOST is $db_host, not staging's database" >&2
    exit 2
    ;;
esac
find_instance
open_tunnel
for pair in "app_user:$work/token/app_user" "platform_app:$work/token/platform_app"; do
  user="${pair%%:*}"
  token="$(mint_token "$user")" || {
    echo "could not mint an IAM token for $user" >&2
    exit 1
  }
  write_token "${pair#*:}" "$token"
done
unset token
start_token_refresher "${TOKEN_REFRESH_SECONDS:-600}" app_user "$work/token/app_user" platform_app "$work/token/platform_app"
base_node_env
node_env+=(
  APP_ENV=staging LOAD_TEST_CONFIRM=staging
  SEED_DB_AUTH=password
  SEED_APP_DB_USER=app_user "SEED_APP_DB_PASSWORD_FILE=$(native_path "$work/token/app_user")"
  SEED_PLATFORM_DB_USER=platform_app "SEED_PLATFORM_DB_PASSWORD_FILE=$(native_path "$work/token/platform_app")"
)
args=("$command" --target staging --schools "$schools")
if [[ "$command" == seed ]]; then
  args+=(--no-fees --manifest "$(native_path "$MANIFEST_OUT")")
fi
# From this checkout (the tooling is never in a release archive), with the allowlisted environment only.
node_bin="$(command -v node)"
status=0
(
  cd "$repo/server" || exit 1
  while IFS= read -r name; do unset "$name" 2>/dev/null || true; done < <(compgen -e)
  # shellcheck disable=SC2163 # exports NAME=value assignments, on purpose
  for assignment in "${node_env[@]}"; do export "$assignment"; done
  exec "$node_bin" --import tsx src/ops/load/seed-cli.ts "${args[@]}"
) || status=$?
exit "$status"
