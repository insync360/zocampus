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
# Usage: bash scripts/deploy/migrate-remote.sh <server-<sha>.tgz> <environment> [--as migrator|master]
#
#   --as migrator (default)  sign in as the `migrator` role with an RDS IAM token signed by the caller's AWS
#                            credentials (the deploy role has rds-db:connect for migrator only).
#   --as master              the first migration only: sign in as the RDS master user with the password RDS keeps in
#                            Secrets Manager (read with the caller's credentials; the deploy role cannot). Migration
#                            0002 creates the roles, which needs CREATEROLE. See docs/backend/deploy.md.
#
# Environment (all optional): AWS_REGION (ap-south-1), ASG_NAME (school-os-<env>-app), DB_TUNNEL_DOCUMENT
# (school-os-<env>-db-tunnel), PARAM_ROOT (/school-os/<env>), LOCAL_PORT (a free port from 15432),
# TUNNEL_WAIT_SECONDS (60).
#
# Needs: bash, tar, node 22, the AWS CLI v2 and the Session Manager plugin (session-manager-plugin).
# Exit codes: 0 migrated (or already up to date), 1 failure, 2 bad usage, 3 no running app server to tunnel through.
set -euo pipefail

archive="${1:-}"
env_name="${2:-}"
mode=migrator
if [[ "${3:-}" == "--as" ]]; then mode="${4:-}"; elif [[ -n "${3:-}" ]]; then mode=invalid; fi
if [[ -z "$archive" || ! "$env_name" =~ ^[a-z][a-z0-9-]{0,30}$ || ! "$mode" =~ ^(migrator|master)$ ]]; then
  sed -n '12,25p' "$0" >&2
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

for tool in aws node tar session-manager-plugin; do
  if ! command -v "$tool" >/dev/null; then
    echo "$tool is not installed (needed to reach the private database through SSM)" >&2
    exit 1
  fi
done
node_major="$(node -p 'process.versions.node.split(".")[0]')"
if ((node_major < 22)); then
  echo "node 22 or later is needed to run dist/migrate.js (found $(node --version))" >&2
  exit 1
fi

# Paths handed to node: on Windows (Git Bash) node needs C:/... rather than /tmp/...
native_path() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

work="$(mktemp -d)"
tunnel_pid=""
cleanup() {
  if [[ -n "$tunnel_pid" ]] && kill -0 "$tunnel_pid" 2>/dev/null; then
    # The AWS CLI runs session-manager-plugin as a child: stop that too, so the session closes now.
    if command -v pkill >/dev/null; then pkill -TERM -P "$tunnel_pid" 2>/dev/null || true; fi
    kill "$tunnel_pid" 2>/dev/null || true
    wait "$tunnel_pid" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

# --- The release to migrate with: its own migrate.js, migrations (embedded) and CA bundle.
mkdir -p "$work/release"
tar -xzf "$archive" -C "$work/release"
for f in dist/migrate.js certs/rds-global-bundle.pem package.json; do
  if [[ ! -f "$work/release/$f" ]]; then
    echo "the archive has no $f" >&2
    exit 1
  fi
done
revision="$(tr -d '[:space:]' <"$work/release/REVISION" 2>/dev/null || true)"
echo "Migrating $env_name with release ${revision:-unknown} as $mode"

# --- Where the database is (non-secret settings the app servers use too).
params="$(aws ssm get-parameters --region "$region" \
  --names "$param_root/app/DB_HOST" "$param_root/app/DB_PORT" "$param_root/app/DB_NAME" \
  --query 'Parameters[].[Name,Value]' --output text)"
db_host="" db_port="" db_name=""
while IFS=$'\t' read -r name value; do
  case "${name##*/}" in
    DB_HOST) db_host="$value" ;;
    DB_PORT) db_port="$value" ;;
    DB_NAME) db_name="$value" ;;
  esac
done <<<"$params"
if [[ -z "$db_host" || -z "$db_port" || -z "$db_name" ]]; then
  echo "missing DB_HOST, DB_PORT or DB_NAME under $param_root/app/ (apply infra/envs/$env_name first)" >&2
  exit 1
fi

# --- A running, healthy app server to tunnel through.
instance="$(aws autoscaling describe-auto-scaling-groups --region "$region" --auto-scaling-group-names "$asg" \
  --query "AutoScalingGroups[0].Instances[?LifecycleState=='InService' && HealthStatus=='Healthy'] | [0].InstanceId" \
  --output text)"
if [[ ! "$instance" =~ ^i-[0-9a-f]+$ ]]; then
  echo "no running app server in $asg to reach the database through (staging is off 21:00-09:00 IST, and so is its" >&2
  echo "database): run this again while the environment is up" >&2
  exit 3
fi

# --- The tunnel: 127.0.0.1:<port> -> (SSM, through the instance) -> the database's endpoint, 5432.
port_free() { node -e 'const s=require("net").createServer().once("error",()=>process.exit(1)).listen(+process.argv[1],"127.0.0.1",()=>s.close(()=>process.exit(0)))' "$1"; }
port_open() { node -e 'const c=require("net").connect(+process.argv[1],"127.0.0.1").once("connect",()=>{c.destroy();process.exit(0)}).once("error",()=>process.exit(1))' "$1"; }
port="${LOCAL_PORT:-}"
if [[ -z "$port" ]]; then
  for candidate in $(seq 15432 15532); do
    if port_free "$candidate"; then port="$candidate"; break; fi
  done
fi
if [[ ! "$port" =~ ^[0-9]+$ ]]; then
  echo "no free local port for the tunnel" >&2
  exit 1
fi

echo "Opening a tunnel through $instance ($document) on 127.0.0.1:$port"
aws ssm start-session --region "$region" --target "$instance" --document-name "$document" \
  --parameters "localPortNumber=$port" >"$work/tunnel.log" 2>&1 &
tunnel_pid=$!
for _ in $(seq 1 "$wait_seconds"); do
  if ! kill -0 "$tunnel_pid" 2>/dev/null; then
    echo "the SSM session ended before the tunnel opened:" >&2
    cat "$work/tunnel.log" >&2
    exit 1
  fi
  if grep -q 'Waiting for connections' "$work/tunnel.log" && port_open "$port"; then break; fi
  sleep 1
done
if ! port_open "$port"; then
  echo "the tunnel did not open within ${wait_seconds}s:" >&2
  cat "$work/tunnel.log" >&2
  exit 1
fi

# --- Who signs in. Nothing secret is printed; the password (master only) reaches node through its environment.
migrate_env=(
  NODE_ENV=production
  RELEASE_SHA="${revision:-unknown}"
  AWS_REGION="$region"
  DB_HOST="$db_host"
  DB_PORT="$db_port"
  DB_NAME="$db_name"
  DB_SSL_CA="$(native_path "$work/release/certs/rds-global-bundle.pem")"
  DB_TUNNEL_HOST=127.0.0.1
  DB_TUNNEL_PORT="$port"
)
if [[ "$mode" == "migrator" ]]; then
  migrate_env+=(MIGRATION_DB_AUTH=iam MIGRATION_DB_USER=migrator)
  unset MIGRATION_DB_PASSWORD
else
  secret_arn="$(aws ssm get-parameter --region "$region" --name "$param_root/infra/db_master_secret_arn" \
    --query Parameter.Value --output text)"
  secret="$(aws secretsmanager get-secret-value --region "$region" --secret-id "$secret_arn" \
    --query SecretString --output text)"
  master_user="$(printf '%s' "$secret" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).username))')"
  MIGRATION_DB_PASSWORD="$(printf '%s' "$secret" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).password))')"
  unset secret
  export MIGRATION_DB_PASSWORD
  migrate_env+=(MIGRATION_DB_AUTH=password MIGRATION_DB_USER="$master_user")
fi

# The release's own migrate.js, from the release directory so its node_modules resolve. env -u keeps a developer's
# local URLs out of the way.
status=0
(cd "$work/release" && env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u PLATFORM_DATABASE_URL -u DB_AUTH \
  "${migrate_env[@]}" node dist/migrate.js) || status=$?
unset MIGRATION_DB_PASSWORD
if ((status != 0)); then
  echo "migrate.js failed (exit $status)" >&2
  exit 1
fi
echo "Migrations done for $env_name (release ${revision:-unknown}, as $mode)"
