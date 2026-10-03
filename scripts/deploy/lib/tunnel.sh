# shellcheck shell=bash disable=SC2154 # region, asg, document, param_root, wait_seconds, run_as: set by the caller
# Shared by scripts/deploy/migrate-remote.sh and scripts/ops/seed-remote.sh (sourced, never run): reach an
# environment's private RDS database from outside the VPC through an SSM port-forwarding session on one of its app
# servers, sign in with RDS IAM tokens minted by the caller's AWS credentials, and run a node entry point from a release
# archive with an allowlisted environment that holds no AWS credentials. See migrate-remote.sh's header for the model.
#
# The caller sets, before tunnel_init:
#   region      the AWS region
#   asg         the Auto Scaling group of app servers to tunnel through
#   document    the SSM Session document whose destination is fixed to the database (school-os-<env>-db-tunnel)
#   param_root  /school-os/<env>
#   wait_seconds  how long to wait for the tunnel to open
#   run_as      "" or a user to run node as through passwordless sudo (the deploy workflow)
# and afterwards uses: work (a temporary directory, removed on exit), db_host, db_port, db_name, instance, port,
# node_env (an array of NAME=value: the allowlisted environment) and node_secret_env (NAME=value pairs exported to
# node in its subshell only, so a secret is never on a command line).

# Git Bash (MSYS) rewrites arguments that look like POSIX paths, such as /school-os/staging/app/DB_HOST, into
# C:/Program Files/Git/school-os/... before handing them to aws.exe. Turn that off for everything the caller runs.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

# Paths handed to node: on Windows (Git Bash) node needs C:/... rather than /tmp/...
native_path() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

# A warning, in GitHub's annotation format when running there.
warn() { if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then echo "::warning::$*"; else echo "warning: $*" >&2; fi; }

# The Windows AWS CLI (aws.exe under Git Bash) ends every line of text output with CRLF, and $(...) keeps the
# carriage returns inside multi-line output: a host name, a token or a password would carry one. Every captured value
# goes through aws_out, which drops them and keeps the CLI's exit status.
aws_out() {
  local out
  out="$(
    set -o pipefail
    aws "$@" | tr -d '\015'
  )" || return $?
  printf '%s' "$out"
}

# aws, node 22, tar and the Session Manager plugin, or exit 1.
require_tools() {
  local tool node_major
  for tool in aws node tar session-manager-plugin; do
    if ! command -v "$tool" >/dev/null; then
      echo "$tool is not installed (needed to reach the private database through SSM)" >&2
      exit 1
    fi
  done
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  if ((node_major < 22)); then
    echo "node 22 or later is needed to run the release's dist/ (found $(node --version))" >&2
    exit 1
  fi
}

# Checks run_as (if set): a plain user name and passwordless sudo.
check_run_as() {
  if [[ -z "$run_as" ]]; then return 0; fi
  if [[ ! "$run_as" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
    echo "MIGRATE_RUN_AS must be a plain user name" >&2
    exit 2
  fi
  if ! command -v sudo >/dev/null || ! sudo -n -- true 2>/dev/null; then
    echo "MIGRATE_RUN_AS needs passwordless sudo (the GitHub-hosted runner has it)" >&2
    exit 1
  fi
}

tunnel_pid=""
session_id=""
refresher_pid=""
work=""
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
tunnel_cleanup() {
  if [[ -n "$refresher_pid" ]]; then
    if command -v pkill >/dev/null; then pkill -TERM -P "$refresher_pid" 2>/dev/null || true; fi
    kill "$refresher_pid" 2>/dev/null || true
    wait "$refresher_pid" 2>/dev/null || true
  fi
  stop_tunnel
  if [[ -n "$work" ]]; then rm -rf "$work"; fi
}

# The work directory (release/, home/, token/), removed with the tunnel on exit.
tunnel_init() {
  work="$(mktemp -d)"
  trap tunnel_cleanup EXIT
  mkdir -p "$work/release" "$work/home" "$work/token"
}

# extract_release <archive> <file>...: the archive into $work/release; each named file must be in it.
extract_release() {
  local archive="$1" f
  shift
  tar -xzf "$archive" -C "$work/release"
  for f in "$@"; do
    if [[ ! -f "$work/release/$f" ]]; then
      echo "the archive has no $f" >&2
      exit 1
    fi
  done
  revision="$(tr -d '[:space:]' <"$work/release/REVISION" 2>/dev/null || true)"
}

# Where the database is (non-secret settings the app servers use too): db_host, db_port, db_name.
read_db_params() {
  local params name value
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
    echo "missing DB_HOST, DB_PORT or DB_NAME under $param_root/app/ (apply infra/envs/<env> first)" >&2
    exit 1
  fi
}

# A running app server to tunnel through (instance), or exit 3. InService is enough: the tunnel needs the SSM agent,
# not the API's health (an instance whose API can't reach the database yet is exactly when a migration may be needed).
find_instance() {
  instance="$(aws_out autoscaling describe-auto-scaling-groups --region "$region" --auto-scaling-group-names "$asg" \
    --query "AutoScalingGroups[0].Instances[?LifecycleState=='InService'] | [0].InstanceId" --output text)"
  if [[ ! "$instance" =~ ^i-[0-9a-f]+$ ]]; then
    echo "no running app server in $asg to reach the database through (staging is off 21:00-09:00 IST, and so is its" >&2
    echo "database): run this again while the environment is up" >&2
    exit 3
  fi
}

port_free() { node -e 'const s=require("net").createServer().once("error",()=>process.exit(1)).listen(+process.argv[1],"127.0.0.1",()=>s.close(()=>process.exit(0)))' "$1"; }
port_open() { node -e 'const c=require("net").connect(+process.argv[1],"127.0.0.1").once("connect",()=>{c.destroy();process.exit(0)}).once("error",()=>process.exit(1))' "$1"; }

# The local port for the tunnel (port): LOCAL_PORT if it is free, else the first free one from 15432.
pick_port() {
  local candidate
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
}

# The tunnel: 127.0.0.1:<port> -> (SSM, through the instance) -> the database's endpoint.
open_tunnel() {
  pick_port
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
  # Something else may have taken the port between pick_port and the plugin binding it; then the session has ended
  # and whatever answers on the port is not our tunnel.
  if ! kill -0 "$tunnel_pid" 2>/dev/null; then
    echo "the SSM session ended as the tunnel opened (was 127.0.0.1:$port taken meanwhile?):" >&2
    cat "$work/tunnel.log" >&2
    exit 1
  fi
}

# mint_token <database user>: an RDS IAM token for that user, signed locally with the caller's credentials.
mint_token() {
  aws_out rds generate-db-auth-token --region "$region" --hostname "$db_host" --port "$db_port" --username "$1"
}

# write_token <file> <token>: atomically (write, then rename), readable only by whoever runs node.
write_token() {
  local file="$1" next
  next="$(dirname "$file")/.next-$(basename "$file")"
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then echo "::add-mask::$2"; fi
  (
    umask 077
    printf '%s' "$2" >"$next"
  )
  if [[ -n "$run_as" ]]; then
    chmod 400 "$next"
    sudo -n -- chown "$run_as" "$next"
  fi
  mv -f "$next" "$file"
}

# start_token_refresher <seconds> <user> <file> [<user> <file>...]: re-mints each user's token into its file every
# <seconds> (before the 15-minute expiry), for connections a long run opens later. Stopped by tunnel_cleanup.
start_token_refresher() {
  local seconds="$1"
  shift
  local pairs=("$@")
  (
    # Stop promptly on cleanup's TERM: sleep runs in the background (detached from stdout and stderr, so an orphan
    # could never hold the job's output open) and `wait` returns as soon as the trap fires.
    sleep_pid=""
    trap 'if [[ -n "$sleep_pid" ]]; then kill "$sleep_pid" 2>/dev/null; fi; exit 0' TERM
    while true; do
      sleep "$seconds" >/dev/null 2>&1 &
      sleep_pid=$!
      wait "$sleep_pid" || true
      for ((i = 0; i + 1 < ${#pairs[@]}; i += 2)); do
        if fresh="$(mint_token "${pairs[i]}")" && [[ -n "$fresh" ]]; then
          write_token "${pairs[i + 1]}" "$fresh"
        else
          warn "could not re-mint the ${pairs[i]} token; connections opened from now on may fail once it expires"
        fi
      done
    done
  ) &
  refresher_pid=$!
}

# The allowlisted environment's common part: node_env. The caller appends its own settings.
base_node_env() {
  local name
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
  )
  # SYSTEMROOT/WINDIR/TEMP/TMP keep node working on Windows.
  for name in SYSTEMROOT SystemRoot WINDIR TEMP TMP TMPDIR LANG; do
    if [[ -n "${!name:-}" ]]; then node_env+=("$name=${!name}"); fi
  done
  node_secret_env=()
}

# run_node <script> [args...]: runs `node <script> args` in $work/release with an empty environment plus node_env and
# node_secret_env: no AWS_* variables, no ACTIONS_ID_TOKEN_REQUEST_* (GitHub's OIDC request credentials), no credential
# or config file paths, and a throwaway HOME (so ~/.aws isn't found either). With run_as, as that user through sudo,
# which passes on exactly the allowlisted names. Returns node's exit status.
run_node() {
  local node_bin preserve assignment
  node_bin="$(command -v node)"
  if [[ -n "$run_as" ]]; then
    # The other user must reach the release (read-only) and its own HOME, and nothing else of this job's.
    # (Called as `run_node ... || status=$?`, where errexit is off: each step stops the script itself.)
    chmod 711 "$work" "$work/token" 2>/dev/null || chmod 711 "$work" || exit 1
    chmod -R a+rX "$work/release" || exit 1
    sudo -n -- chown "$run_as" "$work/home" || exit 1
    if [[ -n "${GITHUB_ENV:-}" ]] && sudo -n -u "$run_as" -- test -r "$GITHUB_ENV"; then
      echo "MIGRATE_RUN_AS user $run_as can read \$GITHUB_ENV (which holds this job's AWS credentials): refusing" >&2
      return 1
    fi
  fi
  preserve=""
  for assignment in "${node_env[@]}" ${node_secret_env[@]+"${node_secret_env[@]}"}; do preserve+="${assignment%%=*},"; done
  preserve="${preserve%,}"
  # In a subshell: drop every exported variable, export only the allowlist, and run node. Secrets are exported there
  # too, so they reach node's environment without ever being on a command line (as env -i VAR=... would put them).
  # Limitation: `unset` can't remove readonly variables; bash exports none by default, and none carry credentials.
  (
    cd "$work/release" || exit 1
    while IFS= read -r name; do unset "$name" 2>/dev/null || true; done < <(compgen -e)
    # shellcheck disable=SC2163 # exports NAME=value assignments, on purpose
    for assignment in "${node_env[@]}" ${node_secret_env[@]+"${node_secret_env[@]}"}; do export "$assignment"; done
    if [[ -n "$run_as" ]]; then
      exec sudo -n --preserve-env="$preserve" -u "$run_as" -- "$node_bin" "$@"
    fi
    exec "$node_bin" "$@"
  )
}
