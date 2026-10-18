#!/usr/bin/env bash
# The restore drill on AWS (Prompt 37; docs/runbooks/restore.md): a point-in-time restore of an environment's RDS
# database to a NEW, temporary instance, timed, checked with the release's dist/restore-verify.js, and torn down.
# The real database is never modified: the restore reads its automated backups, and the checks only read it.
#
# DRY RUN BY DEFAULT: without --confirm it reads the source instance's settings (describe calls only), prints the
# plan and the exact commands, and creates nothing. Creating the instance costs money (a db.t4g.small for an hour is
# a few rupees) and is an infrastructure action: run it with --confirm only when the owner has agreed.
#
# Usage:
#   bash scripts/ops/restore-drill.sh <environment> [--restore-time <ISO-8601 UTC> | --latest]
#        [--verify <server-<sha>.tgz>] [--teardown-after] [--confirm] [--production-drill]
#   bash scripts/ops/restore-drill.sh <environment> --teardown <drill id> [--confirm]
#
#   <environment>       staging or production (the instance is school-os-<environment>)
#   --restore-time T    restore to T (default --latest: the latest restorable time, usually within 5 minutes)
#   --verify <archive>  after the restore, run that release's checks against the copy (needs the Session Manager plugin)
#   --teardown-after    delete the drill instance as soon as the drill has finished (otherwise the command is printed)
#   --confirm           actually do it
#   --production-drill  required, with --confirm, to restore from production
#   --teardown <id>     delete a drill instance: only one whose name is school-os-<environment>-drill-<stamp> AND whose
#                       tags say Purpose=restore-drill and DrillId=<id>. Nothing else can be deleted by this script.
#
# Every temporary resource is tagged Purpose=restore-drill, DrillId, Environment, CreatedBy=restore-drill.sh and
# DeleteAfter (the next day), and the teardown command is printed at the start, on every failure and at the end.
#
# Environment (all optional): AWS_REGION (ap-south-1), WAIT_MINUTES (90), LOCAL_PORT, TUNNEL_WAIT_SECONDS (60).
# Needs: bash, the AWS CLI v2, node 22 (timings); with --verify also tar and session-manager-plugin.
# Exit codes: 0 done (dry run printed, or restored and verified), 1 a step failed, 2 bad usage or refused,
#             3 no running app server to tunnel through (staging is off 21:00-09:00 IST), 4 the copy failed
#             verification. Whenever the copy was created and not torn down, the teardown command is printed.
set -euo pipefail
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/../deploy/lib"
# shellcheck source-path=SCRIPTDIR source=../deploy/lib/tunnel.sh
source "$lib_dir/tunnel.sh"

usage() {
  sed -n '10,31p' "$0" >&2
  exit 2
}

env_name="${1:-}"
[[ "$env_name" =~ ^[a-z][a-z0-9-]{0,30}$ ]] || usage
shift
restore_time=""
latest=true
latest_given=false
verify_archive=""
teardown_after=false
confirm=false
production_drill=false
teardown_id=""
while (($#)); do
  case "$1" in
    --restore-time)
      (($# >= 2)) && [[ "$2" != --* ]] || usage
      restore_time="$2"
      latest=false
      shift
      ;;
    --latest) latest_given=true ;;
    --verify)
      (($# >= 2)) && [[ "$2" != --* ]] || usage
      verify_archive="$2"
      shift
      ;;
    --teardown-after) teardown_after=true ;;
    --confirm) confirm=true ;;
    --production-drill) production_drill=true ;;
    --teardown)
      (($# >= 2)) && [[ "$2" != --* ]] || usage
      teardown_id="$2"
      shift
      ;;
    *) usage ;;
  esac
  shift
done

if [[ "$latest_given" == true && -n "$restore_time" ]]; then
  echo "--latest and --restore-time can't both be given" >&2
  exit 2
fi
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  echo "restore-drill.sh is an operator's tool, run with the operator's own AWS credentials, never from CI." >&2
  exit 2
fi
case "$env_name" in
  staging) ;;
  production)
    if [[ "$confirm" == true && "$production_drill" != true && -z "$teardown_id" ]]; then
      echo "refusing: a drill from production needs --production-drill as well as --confirm" >&2
      exit 2
    fi
    ;;
  *)
    echo "refusing: the environment must be staging or production, not $env_name" >&2
    exit 2
    ;;
esac
for override in ASG_NAME DB_TUNNEL_DOCUMENT PARAM_ROOT SOURCE_DB_INSTANCE; do
  if [[ -n "${!override:-}" ]]; then
    echo "$override is not supported by restore-drill.sh (it would bypass the environment guards): unset it" >&2
    exit 2
  fi
done
if [[ -n "$restore_time" && ! "$restore_time" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$ ]]; then
  echo "--restore-time must be UTC, like 2026-10-18T03:00:00Z" >&2
  exit 2
fi

region="${AWS_REGION:-ap-south-1}"
# Everything is derived from the environment name, which the guards above judged.
source_id="school-os-$env_name"
asg="school-os-$env_name-app"
document="school-os-$env_name-db-tunnel"
param_root="/school-os/$env_name"
wait_seconds="${TUNNEL_WAIT_SECONDS:-60}"
run_as=""
drill_pattern="^school-os-$env_name-drill-[0-9]{8}t[0-9]{6}z$"
mode="DRY RUN (nothing is created; add --confirm to run it)"
if [[ "$confirm" == true ]]; then mode="CONFIRMED"; fi

now_ms() { node -e 'process.stdout.write(String(Date.now()))'; }
minutes_since() { node -e "process.stdout.write(((Date.now() - $1) / 60000).toFixed(1))"; }

# --- Teardown: the only delete this script can make, and only of a tagged drill instance.
teardown() {
  local id="$1" tags purpose drill_tag
  if [[ ! "$id" =~ $drill_pattern ]]; then
    echo "refusing: $id is not a drill instance of $env_name (school-os-$env_name-drill-<yyyymmdd>t<hhmmss>z)" >&2
    return 2
  fi
  # shellcheck disable=SC2016 # JMESPath backticks, not shell
  if ! tags="$(aws_out rds list-tags-for-resource --region "$region" \
    --resource-name "$(aws_out rds describe-db-instances --region "$region" --db-instance-identifier "$id" \
      --query 'DBInstances[0].DBInstanceArn' --output text)" \
    --query 'TagList[?Key==`Purpose` || Key==`DrillId`].[Key,Value]' --output text)"; then
    echo "could not read $id's tags: nothing deleted" >&2
    return 1
  fi
  purpose="$(awk '$1=="Purpose"{print $2}' <<<"$tags")"
  drill_tag="$(awk '$1=="DrillId"{print $2}' <<<"$tags")"
  if [[ "$purpose" != "restore-drill" || "$drill_tag" != "$id" ]]; then
    echo "refusing: $id is not tagged Purpose=restore-drill and DrillId=$id: nothing deleted" >&2
    return 2
  fi
  if [[ "$confirm" != true ]]; then
    echo "DRY RUN: would delete $id (aws rds delete-db-instance --skip-final-snapshot --delete-automated-backups)."
    echo "Run again with --confirm to delete it."
    return 0
  fi
  if ! aws rds delete-db-instance --region "$region" --db-instance-identifier "$id" \
    --skip-final-snapshot --delete-automated-backups >/dev/null; then
    echo "the delete of $id failed: it still exists (and costs money); try the teardown again" >&2
    return 1
  fi
  echo "Deleting $id (it disappears from the console within about 10 minutes)."
}

if [[ -n "$teardown_id" ]]; then
  status=0
  teardown "$teardown_id" || status=$?
  exit "$status"
fi

# --- The plan (read-only calls).
stamp="$(date -u +%Y%m%dt%H%M%Sz)"
drill_id="school-os-$env_name-drill-$stamp"
delete_after="$(date -u -d '+1 day' +%Y-%m-%d 2>/dev/null || node -e 'process.stdout.write(new Date(Date.now()+864e5).toISOString().slice(0,10))')"
teardown_cmd="bash scripts/ops/restore-drill.sh $env_name --teardown $drill_id --confirm"

# shellcheck disable=SC2016 # JMESPath backticks, not shell
source_info="$(aws_out rds describe-db-instances --region "$region" --db-instance-identifier "$source_id" \
  --query 'DBInstances[0].[DBInstanceClass,DBSubnetGroup.DBSubnetGroupName,join(`,`,VpcSecurityGroups[].VpcSecurityGroupId),DBParameterGroups[0].DBParameterGroupName,LatestRestorableTime,Endpoint.Address]' \
  --output text)" || {
  echo "could not describe $source_id (credentials? region? is the instance running?)" >&2
  exit 1
}
read -r instance_class subnet_group security_groups parameter_group latest_restorable _ <<<"$source_info"
if [[ -z "$instance_class" || "$instance_class" == "None" || -z "$subnet_group" ]]; then
  echo "unexpected answer describing $source_id: $source_info" >&2
  exit 1
fi
point="${restore_time:-$latest_restorable (latest restorable)}"
IFS=, read -r -a security_group_list <<<"$security_groups"

restore_args=(rds restore-db-instance-to-point-in-time --region "$region"
  --source-db-instance-identifier "$source_id" --target-db-instance-identifier "$drill_id"
  --db-instance-class "$instance_class" --db-subnet-group-name "$subnet_group"
  --vpc-security-group-ids "${security_group_list[@]}" --db-parameter-group-name "$parameter_group"
  --no-multi-az --no-publicly-accessible --no-deletion-protection --enable-iam-database-authentication
  --no-copy-tags-to-snapshot
  --tags "Key=Purpose,Value=restore-drill" "Key=DrillId,Value=$drill_id" "Key=Environment,Value=$env_name"
  "Key=CreatedBy,Value=restore-drill.sh" "Key=DeleteAfter,Value=$delete_after")
if [[ "$latest" == true ]]; then restore_args+=(--use-latest-restorable-time); else restore_args+=(--restore-time "$restore_time"); fi

cat <<PLAN
Restore drill for $env_name: $mode
  source           $source_id ($instance_class), never modified
  restore point    $point
  new instance     $drill_id (same class, subnet group, security group and parameter group; single-AZ, not
                   public, no deletion protection; its automated backups go with it at teardown)
  tags             Purpose=restore-drill DrillId=$drill_id Environment=$env_name CreatedBy=restore-drill.sh
                   DeleteAfter=$delete_after
  verify           ${verify_archive:-not asked for (--verify <server-sha.tgz>)}
  teardown         $teardown_cmd
PLAN
# shellcheck disable=SC2145 # printed for the operator, one line
echo "  restore command  aws ${restore_args[@]}"
# What --verify needs, checked before anything is created: the restore takes long and costs money.
if [[ -n "$verify_archive" ]]; then
  if [[ ! -f "$verify_archive" ]]; then
    echo "no such archive: $verify_archive" >&2
    exit 2
  fi
  require_tools
  find_instance # exit 3 when the environment is off: start it, or run the drill while it is up
  echo "  verify through   $instance (InService), with $verify_archive"
fi
if [[ -n "$restore_time" ]] && node -e 'process.exit(new Date(process.argv[1]) > new Date(process.argv[2]) ? 0 : 1)'   "$restore_time" "$latest_restorable"; then
  echo "--restore-time $restore_time is after the latest restorable time ($latest_restorable): RDS would refuse it" >&2
  exit 2
fi
if [[ "$confirm" != true ]]; then
  echo "DRY RUN: nothing was created."
  exit 0
fi

# --- From here on an instance may exist: whatever happens (an error, an exit inside tunnel.sh, Ctrl-C), the exit
# handler stops this script's tunnels and token refresher and, unless the copy was torn down, prints the teardown.
created=false
torn_down=false
drill_tunnel_pid=""
drill_log=""
drill_refresher_pid=""
stop_drill_tunnel() {
  if [[ -n "$drill_tunnel_pid" ]] && kill -0 "$drill_tunnel_pid" 2>/dev/null; then
    # As tunnel.sh's stop_tunnel: under Git Bash, kill the native aws.exe and its plugin by their Windows PID.
    if [[ -r "/proc/$drill_tunnel_pid/winpid" ]] && command -v taskkill >/dev/null; then
      taskkill /F /T /PID "$(cat "/proc/$drill_tunnel_pid/winpid")" >/dev/null 2>&1 || true
    elif command -v pkill >/dev/null; then
      pkill -TERM -P "$drill_tunnel_pid" 2>/dev/null || true
    fi
    kill "$drill_tunnel_pid" 2>/dev/null || true
    wait "$drill_tunnel_pid" 2>/dev/null || true
  fi
  drill_tunnel_pid=""
  local session
  if [[ -n "$drill_log" && -f "$drill_log" ]]; then
    session="$(tr -d '\015' <"$drill_log" | sed -n 's/.*SessionId: \([A-Za-z0-9._:-]*\).*/\1/p' | head -n 1)"
    if [[ -n "$session" ]]; then
      aws ssm terminate-session --region "$region" --session-id "$session" >/dev/null 2>&1 || true
    fi
  fi
}
# shellcheck disable=SC2329 # run by the EXIT trap
drill_exit() {
  local code=$?
  if [[ -n "$drill_refresher_pid" ]]; then kill "$drill_refresher_pid" 2>/dev/null || true; fi
  stop_drill_tunnel
  if [[ -n "${work:-}" ]]; then tunnel_cleanup; fi
  if [[ "$created" == true && "$torn_down" != true ]]; then
    echo "The drill copy $drill_id may still be running (it costs money). Tear it down with:" >&2
    echo "  $teardown_cmd" >&2
  fi
  exit "$code"
}
trap drill_exit EXIT

# --- 1. Restore. T, the point the checks compare up to: the time asked for, or the latest restorable time read just
# before the restore (the copy holds at least everything up to it).
if [[ "$latest" == true ]]; then restore_point="$latest_restorable"; else restore_point="$restore_time"; fi
started="$(now_ms)"
echo "Restoring (started $(date -u +%H:%M:%SZ))..."
created=true
aws "${restore_args[@]}" >/dev/null
deadline=$(($(date +%s) + ${WAIT_MINUTES:-90} * 60))
state=""
unknown=0
while :; do
  state="$(aws_out rds describe-db-instances --region "$region" --db-instance-identifier "$drill_id" \
    --query 'DBInstances[0].DBInstanceStatus' --output text 2>/dev/null || echo unknown)"
  [[ "$state" == "available" ]] && break
  if [[ "$state" == unknown ]]; then unknown=$((unknown + 1)); else unknown=0; fi
  if ((unknown >= 10)); then
    echo "the copy $drill_id could not be described 10 times in a row: did the restore start?" >&2
    exit 1
  fi
  case "$state" in
    failed | restore-error | incompatible-* | storage-full | inaccessible-encryption-credentials* | deleting | stopped | stopping)
      echo "the restore ended in state $state: the copy will not become available" >&2
      exit 1
      ;;
  esac
  if (($(date +%s) > deadline)); then
    echo "the copy was not available after ${WAIT_MINUTES:-90} minutes (last state: $state)" >&2
    exit 1
  fi
  sleep "${POLL_SECONDS:-30}"
done
available_minutes="$(minutes_since "$started")"
drill_host="$(aws_out rds describe-db-instances --region "$region" --db-instance-identifier "$drill_id" \
  --query 'DBInstances[0].Endpoint.Address' --output text)"
echo "Available after $available_minutes min at $drill_host"

# --- 2. Verify (optional): the release's checks through two tunnels, with IAM tokens minted for each database.
verify_status=0
verify_minutes="-"
if [[ -n "$verify_archive" ]]; then
  tunnel_init
  trap drill_exit EXIT # tunnel_init set its own; ours calls it
  extract_release "$verify_archive" dist/restore-verify.js certs/rds-global-bundle.pem package.json
  read_db_params
  find_instance
  # The source, through the environment's own database-only tunnel (tunnel.sh): read-only checks as migrator.
  open_tunnel
  source_port="$port"
  # The copy has its own endpoint, which that tunnel cannot reach (its destination is fixed): an operator-only
  # session through the same app server to the copy's endpoint (AWS-StartPortForwardingSessionToRemoteHost, which
  # only an operator's role may start: docs/runbooks/restore.md). The app servers' security group reaches the copy
  # because the copy has the database's security group.
  drill_log="$work/drill-tunnel.log"
  drill_port="$((source_port + 1))"
  while ! port_free "$drill_port"; do drill_port=$((drill_port + 1)); done
  aws ssm start-session --region "$region" --target "$instance" \
    --document-name AWS-StartPortForwardingSessionToRemoteHost \
    --parameters "host=$drill_host,portNumber=$db_port,localPortNumber=$drill_port" >"$drill_log" 2>&1 &
  drill_tunnel_pid=$!
  for _ in $(seq 1 "$wait_seconds"); do
    if port_open "$drill_port"; then break; fi
    sleep 1
  done
  port_open "$drill_port" || {
    echo "the tunnel to the copy did not open:" >&2
    cat "$drill_log" >&2
    exit 1
  }
  mint_for() { aws_out rds generate-db-auth-token --region "$region" --hostname "$1" --port "$db_port" --username "$2"; }
  mint_all() {
    local pair role host user token
    for pair in "owner:$drill_host:migrator" "app:$drill_host:app_user" "source:$db_host:migrator"; do
      IFS=: read -r role host user <<<"$pair"
      token="$(mint_for "$host" "$user")" || return 1
      write_token "$work/token/$role" "$token"
    done
  }
  mint_all || {
    echo "could not mint the IAM tokens (migrator and app_user on the copy, migrator on the source)" >&2
    exit 1
  }
  # Tokens last 15 minutes and the checks open new connections as they go: re-mint every 10.
  # Its output goes to a file, not to this script's: an orphaned sleep must never hold the caller's pipe open.
  (
    while sleep "${TOKEN_REFRESH_SECONDS:-600}"; do mint_all || echo "warning: could not re-mint the tokens" >&2; done
  ) >/dev/null 2>>"$work/token-refresh.log" &
  drill_refresher_pid=$!
  base_node_env
  node_env+=(
    VERIFY_DB_AUTH=password
    DB_HOST="$drill_host"
    DB_TUNNEL_PORT="$drill_port"
    VERIFY_OWNER_DB_USER=migrator "VERIFY_OWNER_DB_PASSWORD_FILE=$(native_path "$work/token/owner")"
    VERIFY_APP_DB_USER=app_user "VERIFY_APP_DB_PASSWORD_FILE=$(native_path "$work/token/app")"
    VERIFY_SOURCE_DB_HOST="$db_host" VERIFY_SOURCE_TUNNEL_PORT="$source_port"
    VERIFY_SOURCE_DB_USER=migrator "VERIFY_SOURCE_DB_PASSWORD_FILE=$(native_path "$work/token/source")"
    "VERIFY_RESTORE_POINT=$restore_point"
    "VERIFY_REPORT_FILE=$(native_path "$work/verify.json")"
  )
  run_node dist/restore-verify.js || verify_status=$?
  verify_minutes="$(minutes_since "$started")"
fi

echo
echo "Drill $drill_id: restored to $restore_point; available after $available_minutes min, verified after" \
  "$verify_minutes min (PRD target: about 60)."
if [[ "$teardown_after" == true ]]; then
  if teardown "$drill_id"; then
    torn_down=true
  else
    exit 1
  fi
else
  echo "Tear the copy down when you are done (it costs money while it runs):"
  echo "  $teardown_cmd"
  torn_down=true # printed just now: the exit handler needn't say it again
fi
if ((verify_status != 0)); then
  echo "The copy FAILED verification: do not use it; see the checks above." >&2
  exit 4
fi
