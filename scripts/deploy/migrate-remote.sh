#!/usr/bin/env bash
# Runs a release's migrate step (dist/migrate.js: the SQL migrations, then pg-boss's schema and queues) against an
# environment's private RDS database from outside the VPC: the deploy workflow's runner, or an operator's machine.
#
# The database has no public address and the app servers never hold migration rights. This script opens an SSM
# port-forwarding session through one running app server, using a Session document that can only forward to the
# database's own endpoint on 5432 (infra/modules/database: school-os-<env>-db-tunnel), and runs the release's
# migrate.js locally against 127.0.0.1:<port>. TLS runs end to end between this machine and RDS and is verified
# against the database's real host name with the CA bundle from the archive, so the app server only relays encrypted
# bytes: it never sees the credentials.
#
# Usage: bash scripts/deploy/migrate-remote.sh <server-<sha>.tgz> <environment> [--as migrator|master|master-iam]
#
#   --as migrator (default)  sign in as the `migrator` role with an RDS IAM token that this script mints with the AWS
#                            CLI (aws rds generate-db-auth-token; the deploy role has rds-db:connect for migrator only).
#   --as master              the first migration on a NEW database only: the RDS master user with the password RDS
#                            keeps in Secrets Manager (read with the caller's credentials; the deploy role cannot).
#                            Migration 0002 creates the roles, which needs CREATEROLE. See docs/backend/deploy.md.
#   --as master-iam          the master user with an IAM token (the caller's credentials), for any later run that
#                            needs it. Once 0002 has committed, the master is a member of migrator and so (nested)
#                            of rds_iam, and RDS then accepts only IAM tokens for it: its password no longer works.
#
# Environment (all optional): AWS_REGION (ap-south-1), ASG_NAME (school-os-<env>-app), DB_TUNNEL_DOCUMENT
# (school-os-<env>-db-tunnel), PARAM_ROOT (/school-os/<env>), LOCAL_PORT (a free port from 15432),
# TUNNEL_WAIT_SECONDS (60), TOKEN_REFRESH_SECONDS (600), MIGRATE_RUN_AS (Linux: an unprivileged user to run node as,
# through passwordless sudo; the deploy workflow sets it).
#
# Needs: bash, tar, node 22, the AWS CLI v2 and the Session Manager plugin (session-manager-plugin).
# Exit codes: 0 migrated (or already up to date), 1 failure, 2 bad usage, 3 no running app server to tunnel through.
#
# The release's code (dist/migrate.js and its node_modules) never gets the caller's AWS credentials. It receives
# only the database settings and a password: for migrator, a file holding an IAM token that this script re-mints
# every TOKEN_REFRESH_SECONDS while the migration runs (node reads the file for each new connection, so a long
# migration never connects with an expired token); for the first migration, the master password.
#
# How strongly node is kept away from the credentials depends on where this runs:
#   - With MIGRATE_RUN_AS (the deploy workflow, Linux): node runs as that separate, unprivileged user through sudo,
#     with only the allowlisted variables. It cannot read this job's environment through /proc (another user's
#     /proc/<pid>/environ is unreadable), cannot ptrace it, and has no AWS_* or ACTIONS_ID_TOKEN_REQUEST_* variables
#     to sign or fetch credentials with. Before running, the script checks that user can't read $GITHUB_ENV.
#   - Without it (an operator's laptop, Git Bash): node runs as the operator with an allowlisted environment and a
#     throwaway HOME. That stops accidental use (the AWS SDK finding credentials in the environment or ~/.aws); it
#     is NOT a boundary against hostile code, which as the same user could read the operator's files or processes.
set -euo pipefail
# The tunnel, token and allowlisted-node pieces, shared with scripts/ops/seed-remote.sh. (It also turns off Git Bash's
# MSYS path conversion, which would rewrite /school-os/... parameter names into Windows paths.)
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/lib"
# shellcheck source-path=SCRIPTDIR source=lib/tunnel.sh
source "$lib_dir/tunnel.sh"

archive="${1:-}"
env_name="${2:-}"
mode=migrator
if [[ "${3:-}" == "--as" ]]; then mode="${4:-}"; elif [[ -n "${3:-}" ]]; then mode=invalid; fi
if [[ -z "$archive" || ! "$env_name" =~ ^[a-z][a-z0-9-]{0,30}$ || ! "$mode" =~ ^(migrator|master|master-iam)$ ]]; then
  sed -n '12,29p' "$0" >&2
  exit 2
fi
if [[ ! -f "$archive" ]]; then
  echo "no such archive: $archive" >&2
  exit 2
fi

region="${AWS_REGION:-ap-south-1}"
asg="${ASG_NAME:-school-os-$env_name-app}"
document="${DB_TUNNEL_DOCUMENT:-school-os-$env_name-db-tunnel}"
param_root="${PARAM_ROOT:-/school-os/$env_name}"
wait_seconds="${TUNNEL_WAIT_SECONDS:-60}"

require_tools
run_as="${MIGRATE_RUN_AS:-}"
check_run_as
tunnel_init

# --- The release to migrate with: its own migrate.js, migrations (embedded) and CA bundle.
extract_release "$archive" dist/migrate.js certs/rds-global-bundle.pem package.json
echo "Migrating $env_name with release ${revision:-unknown} as $mode"

read_db_params
find_instance
open_tunnel

# --- Who signs in: a password string handed to node, never AWS credentials. Nothing secret is printed.
# Reads one field of the JSON on stdin; a malformed secret gets a fixed message, never its contents.
json_field() {
  node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{let v;try{v=JSON.parse(s)[process.argv[1]]}catch{}if(typeof v!=="string"||!v){console.error("the master-password secret is not the JSON RDS writes ({\"username\",\"password\"})");process.exit(1)}process.stdout.write(v)})' "$1"
}
read_master_secret() {
  local secret_arn
  secret_arn="$(aws_out ssm get-parameter --region "$region" --name "$param_root/infra/db_master_secret_arn" \
    --query Parameter.Value --output text)"
  aws_out secretsmanager get-secret-value --region "$region" --secret-id "$secret_arn" \
    --query SecretString --output text
}
# migrator and master-iam sign in with IAM tokens (a token file, re-minted while the migration runs); master with
# the password.
token_file="$work/token/token"
uses_token=false
if [[ "$mode" == "migrator" ]]; then
  db_user=migrator
  uses_token=true
elif [[ "$mode" == "master-iam" ]]; then
  db_user="$(read_master_secret | json_field username)"
  uses_token=true
fi
if [[ "$uses_token" == true ]]; then
  db_password="$(mint_token "$db_user")"
else
  secret="$(read_master_secret)"
  db_user="$(printf '%s' "$secret" | json_field username)"
  db_password="$(printf '%s' "$secret" | json_field password)"
  unset secret
fi
if [[ -z "$db_password" ]]; then
  echo "no password or token to sign in with" >&2
  exit 1
fi

base_node_env
node_env+=(MIGRATION_DB_AUTH=password MIGRATION_DB_USER="$db_user")
if [[ "$uses_token" == true ]]; then
  write_token "$token_file" "$db_password"
  node_env+=("MIGRATION_DB_PASSWORD_FILE=$(native_path "$token_file")")
  # Re-mint before the 15-minute expiry, for connections a long migration opens later.
  start_token_refresher "${TOKEN_REFRESH_SECONDS:-600}" "$db_user" "$token_file"
else
  # The master password reaches node's environment only (never a command line).
  node_secret_env+=("MIGRATION_DB_PASSWORD=$db_password")
fi

status=0
run_node dist/migrate.js || status=$?
unset db_password
node_secret_env=()
if ((status != 0)); then
  echo "migrate.js failed (exit $status)" >&2
  echo "If its log above shows 28P01 or 28000, the database rejected the sign-in: see the hint migrate.js logged" >&2
  echo "(IAM auth applied, the role exists, rds-db:connect for $db_user, the token's host and port)." >&2
  exit 1
fi
echo "Migrations done for $env_name (release ${revision:-unknown}, as $mode)"
