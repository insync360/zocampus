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
# Git Bash (MSYS) rewrites arguments that look like POSIX paths, such as /school-os/staging/app/DB_HOST, into
# C:/Program Files/Git/school-os/... before handing them to aws.exe. Turn that off for everything this script runs.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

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

# A warning, in GitHub's annotation format when running there.
warn() { if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then echo "::warning::$*"; else echo "warning: $*" >&2; fi; }

run_as="${MIGRATE_RUN_AS:-}"
if [[ -n "$run_as" ]]; then
  if [[ ! "$run_as" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
    echo "MIGRATE_RUN_AS must be a plain user name" >&2
    exit 2
  fi
  if ! command -v sudo >/dev/null || ! sudo -n -- true 2>/dev/null; then
    echo "MIGRATE_RUN_AS needs passwordless sudo (the GitHub-hosted runner has it)" >&2
    exit 1
  fi
fi

work="$(mktemp -d)"
tunnel_pid=""
session_id=""
refresher_pid=""
stop_tunnel() {
  if [[ -n "$tunnel_pid" ]] && kill -0 "$tunnel_pid" 2>/dev/null; then
    # Only the processes this script started: the AWS CLI and the session-manager-plugin it runs as a child.
    if [[ -r "/proc/$tunnel_pid/winpid" ]] && command -v taskkill >/dev/null; then
      # Git Bash: kill the native process tree (aws.exe and its plugin) by its Windows PID. Path conversion is off,
      # so the switches are written /F, not //F.
      local winpid code=0
      winpid="$(cat "/proc/$tunnel_pid/winpid")"
      taskkill /F /T /PID "$winpid" >/dev/null 2>&1 || code=$?
      if ((code != 0)); then
        warn "taskkill /F /T /PID $winpid failed (exit $code): the session-manager-plugin may still be running"
      fi
    elif command -v pkill >/dev/null; then
      pkill -TERM -P "$tunnel_pid" 2>/dev/null || true
    fi
    kill "$tunnel_pid" 2>/dev/null || true
    wait "$tunnel_pid" 2>/dev/null || true
  fi
  tunnel_pid=""
  # Close the session on the SSM side too (it also ends when the plugin goes, or times out when idle).
  if [[ -n "$session_id" ]]; then
    if ! aws ssm terminate-session --region "$region" --session-id "$session_id" >/dev/null 2>&1; then
      warn "could not terminate SSM session $session_id (it ends by itself once idle)"
    fi
    session_id=""
  fi
}
cleanup() {
  if [[ -n "$refresher_pid" ]]; then
    if command -v pkill >/dev/null; then pkill -TERM -P "$refresher_pid" 2>/dev/null || true; fi
    kill "$refresher_pid" 2>/dev/null || true
    wait "$refresher_pid" 2>/dev/null || true
  fi
  stop_tunnel
  rm -rf "$work"
}
trap cleanup EXIT

# --- The release to migrate with: its own migrate.js, migrations (embedded) and CA bundle.
mkdir -p "$work/release" "$work/home"
tar -xzf "$archive" -C "$work/release"
for f in dist/migrate.js certs/rds-global-bundle.pem package.json; do
  if [[ ! -f "$work/release/$f" ]]; then
    echo "the archive has no $f" >&2
    exit 1
  fi
done
revision="$(tr -d '[:space:]' <"$work/release/REVISION" 2>/dev/null || true)"
echo "Migrating $env_name with release ${revision:-unknown} as $mode"

# The Windows AWS CLI (aws.exe under Git Bash) ends every line of text output with CRLF, and $(...) keeps the
# carriage returns inside multi-line output: a host name or a token would carry one. Every captured value goes
# through aws_out, which drops them and keeps the CLI's exit status.
aws_out() {
  local out
  out="$(
    set -o pipefail
    aws "$@" | tr -d '\015'
  )" || return $?
  printf '%s' "$out"
}

# --- Where the database is (non-secret settings the app servers use too).
params="$(aws_out ssm get-parameters --region "$region" \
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
if [[ -z "$db_host" || ! "$db_port" =~ ^[0-9]+$ || -z "$db_name" ]]; then
  echo "missing DB_HOST, DB_PORT or DB_NAME under $param_root/app/ (apply infra/envs/$env_name first)" >&2
  exit 1
fi

# --- A running app server to tunnel through. InService is enough: the tunnel needs the SSM agent, not the API's
# health (an instance whose API can't reach the database yet is exactly when a migration may be needed).
instance="$(aws_out autoscaling describe-auto-scaling-groups --region "$region" --auto-scaling-group-names "$asg" \
  --query "AutoScalingGroups[0].Instances[?LifecycleState=='InService'] | [0].InstanceId" --output text)"
if [[ ! "$instance" =~ ^i-[0-9a-f]+$ ]]; then
  echo "no running app server in $asg to reach the database through (staging is off 21:00-09:00 IST, and so is its" >&2
  echo "database): run this again while the environment is up" >&2
  exit 3
fi

# --- The tunnel: 127.0.0.1:<port> -> (SSM, through the instance) -> the database's endpoint.
port_free() { node -e 'const s=require("net").createServer().once("error",()=>process.exit(1)).listen(+process.argv[1],"127.0.0.1",()=>s.close(()=>process.exit(0)))' "$1"; }
port_open() { node -e 'const c=require("net").connect(+process.argv[1],"127.0.0.1").once("connect",()=>{c.destroy();process.exit(0)}).once("error",()=>process.exit(1))' "$1"; }
port="${LOCAL_PORT:-}"
if [[ -n "$port" ]]; then
  # Never connect to something else already listening there: the tunnel must be the only thing on the port.
  if [[ ! "$port" =~ ^[0-9]+$ ]] || ! port_free "$port"; then
    echo "LOCAL_PORT $port is not a free local port" >&2
    exit 1
  fi
else
  for candidate in $(seq 15432 15532); do
    if port_free "$candidate"; then
      port="$candidate"
      break
    fi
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
# (The Windows CLI writes CRLF lines; the id must not carry the \r.)
session_id="$(tr -d '\015' <"$work/tunnel.log" | sed -n 's/.*SessionId: \([A-Za-z0-9._:-]*\).*/\1/p' | head -n 1)"
if ! port_open "$port"; then
  echo "the tunnel did not open within ${wait_seconds}s:" >&2
  cat "$work/tunnel.log" >&2
  exit 1
fi

# --- Who signs in: a password string handed to node, never AWS credentials. Nothing secret is printed.
# Reads one field of the JSON on stdin; a malformed secret gets a fixed message, never its contents.
json_field() {
  node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{let v;try{v=JSON.parse(s)[process.argv[1]]}catch{}if(typeof v!=="string"||!v){console.error("the master-password secret is not the JSON RDS writes ({\"username\",\"password\"})");process.exit(1)}process.stdout.write(v)})' "$1"
}
token_dir="$work/token"
mint_token() {
  aws_out rds generate-db-auth-token --region "$region" --hostname "$db_host" --port "$db_port" --username "$db_user"
}
# Puts a token in $token_dir/token atomically (write, then rename), readable only by whoever runs node.
write_token() {
  local next="$token_dir/.next"
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then echo "::add-mask::$1"; fi
  (
    umask 077
    printf '%s' "$1" >"$next"
  )
  if [[ -n "$run_as" ]]; then
    chmod 400 "$next"
    sudo -n -- chown "$run_as" "$next"
  fi
  mv -f "$next" "$token_dir/token"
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
uses_token=false
if [[ "$mode" == "migrator" ]]; then
  db_user=migrator
  uses_token=true
elif [[ "$mode" == "master-iam" ]]; then
  db_user="$(read_master_secret | json_field username)"
  uses_token=true
fi
if [[ "$uses_token" == true ]]; then
  mkdir -p "$token_dir"
  db_password="$(mint_token)"
else
  secret_arn="$(aws_out ssm get-parameter --region "$region" --name "$param_root/infra/db_master_secret_arn" \
    --query Parameter.Value --output text)"
  secret="$(aws_out secretsmanager get-secret-value --region "$region" --secret-id "$secret_arn" \
    --query SecretString --output text)"
  db_user="$(printf '%s' "$secret" | json_field username)"
  db_password="$(printf '%s' "$secret" | json_field password)"
  unset secret
fi
if [[ -z "$db_password" ]]; then
  echo "no password or token to sign in with" >&2
  exit 1
fi

# node gets an empty environment plus this allowlist: no AWS_* variables, no ACTIONS_ID_TOKEN_REQUEST_* (GitHub's
# OIDC request credentials), no credential or config file paths, and a throwaway HOME (so ~/.aws isn't found
# either). SYSTEMROOT/WINDIR/TEMP/TMP keep node working on Windows.
if [[ "$uses_token" == true ]]; then
  write_token "$db_password"
  password_var="MIGRATION_DB_PASSWORD_FILE=$(native_path "$token_dir/token")"
  # Re-mint before the 15-minute expiry, for connections a long migration opens later.
  refresh_seconds="${TOKEN_REFRESH_SECONDS:-600}"
  (
    # Stop promptly on cleanup's TERM: sleep runs in the background (detached from stdout and stderr, so an orphan
    # could never hold the job's output open) and `wait` returns as soon as the trap fires.
    sleep_pid=""
    trap 'if [[ -n "$sleep_pid" ]]; then kill "$sleep_pid" 2>/dev/null; fi; exit 0' TERM
    while true; do
      sleep "$refresh_seconds" >/dev/null 2>&1 &
      sleep_pid=$!
      wait "$sleep_pid" || true
      if fresh="$(mint_token)" && [[ -n "$fresh" ]]; then
        write_token "$fresh"
      else
        warn "could not re-mint the $db_user token; connections opened from now on may fail once it expires"
      fi
    done
  ) &
  refresher_pid=$!
else
  password_var=""
fi
node_bin="$(command -v node)"
if [[ -n "$run_as" ]]; then
  # The other user must reach the release (read-only) and its own HOME, and nothing else of this job's.
  chmod 711 "$work" "$token_dir" 2>/dev/null || chmod 711 "$work"
  chmod -R a+rX "$work/release"
  sudo -n -- chown "$run_as" "$work/home"
  if [[ -n "${GITHUB_ENV:-}" ]] && sudo -n -u "$run_as" -- test -r "$GITHUB_ENV"; then
    echo "MIGRATE_RUN_AS user $run_as can read \$GITHUB_ENV (which holds this job's AWS credentials): refusing" >&2
    exit 1
  fi
fi
node_env=(
  "PATH=$PATH"
  "HOME=$(native_path "$work/home")"
  NODE_ENV=production
  RELEASE_SHA="${revision:-unknown}"
  DB_HOST="$db_host"
  DB_PORT="$db_port"
  DB_NAME="$db_name"
  DB_SSL_CA="$(native_path "$work/release/certs/rds-global-bundle.pem")"
  DB_TUNNEL_HOST=127.0.0.1
  DB_TUNNEL_PORT="$port"
  MIGRATION_DB_AUTH=password
  MIGRATION_DB_USER="$db_user"
)
for name in SYSTEMROOT SystemRoot WINDIR TEMP TMP TMPDIR LANG; do
  if [[ -n "${!name:-}" ]]; then node_env+=("$name=${!name}"); fi
done
if [[ -n "$password_var" ]]; then node_env+=("$password_var"); fi
preserve="$(for assignment in "${node_env[@]}"; do printf '%s,' "${assignment%%=*}"; done)"
preserve="${preserve%,}"

status=0
# In a subshell: drop every exported variable, export only the allowlist, and run node (as MIGRATE_RUN_AS through
# sudo, which passes on exactly the allowlisted names). The master password is exported there too, so it reaches
# node's environment without ever being on a command line (as env -i VAR=... would put it).
# Limitation: `unset` can't remove readonly variables; bash exports none by default, and none carry credentials.
(
  cd "$work/release"
  while IFS= read -r name; do unset "$name" 2>/dev/null || true; done < <(compgen -e)
  # shellcheck disable=SC2163 # exports NAME=value assignments, on purpose
  for assignment in "${node_env[@]}"; do export "$assignment"; done
  if [[ -z "$password_var" ]]; then
    export MIGRATION_DB_PASSWORD="$db_password"
    preserve="$preserve,MIGRATION_DB_PASSWORD"
  fi
  if [[ -n "$run_as" ]]; then
    exec sudo -n --preserve-env="$preserve" -u "$run_as" -- "$node_bin" dist/migrate.js
  fi
  exec "$node_bin" dist/migrate.js
) || status=$?
unset db_password
if ((status != 0)); then
  echo "migrate.js failed (exit $status)" >&2
  echo "If its log above shows 28P01 or 28000, the database rejected the sign-in: see the hint migrate.js logged" >&2
  echo "(IAM auth applied, the role exists, rds-db:connect for $db_user, the token's host and port)." >&2
  exit 1
fi
echo "Migrations done for $env_name (release ${revision:-unknown}, as $mode)"
