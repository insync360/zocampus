#!/usr/bin/env bash
# Rolls the API servers onto the build named in s3://<deploy bucket>/server/current by replacing every instance in
# the Auto Scaling group (instances fetch that build at boot), and waits for the refresh to finish.
#
# Usage: bash scripts/deploy/instance-refresh.sh <asg name> <min healthy percentage> [max healthy percentage]
#   production and staging: 100 200 (launch before terminate: replacements must pass health checks before the old
#   instances go, so capacity never drops; staging's max size is 2 and production's 4 to leave room for them)
# These must match refresh_{min,max}_healthy_percentage in infra/envs/<env>/terraform.tfvars. Max defaults to 100.
#
# Writes skipped=true|false to $GITHUB_OUTPUT when set: an empty group (staging is scaled to zero outside
# 09:00–21:00 IST) has nothing to refresh, and the next scale-out boots the new build anyway.
#
# One deadline (REFRESH_TIMEOUT_SECONDS, default 40 min) covers waiting for an earlier refresh and this one, so the
# script ends well inside the deploy job's timeout and credential lifetime. If this refresh is still running at the
# deadline it is cancelled, so a failed deploy never leaves AWS replacing instances in the background.
#
# When REVERT_BUCKET and REVERT_TO_SHA are set (a new build's rollout), a refresh that fails, is cancelled or times
# out first points s3://$REVERT_BUCKET/server/current back at REVERT_TO_SHA, and only then cancels: any instance the
# group launches from that moment on boots the previous build, never the failed one.
set -euo pipefail

asg="${1:?usage: instance-refresh.sh <asg name> <min healthy percentage> [max healthy percentage]}"
min_healthy="${2:?usage: instance-refresh.sh <asg name> <min healthy percentage> [max healthy percentage]}"
max_healthy="${3:-100}"
# AWS rules: MinHealthyPercentage 0-100, MaxHealthyPercentage 100-200, and at most 100 apart.
if [[ ! "$min_healthy" =~ ^[0-9]+$ || ! "$max_healthy" =~ ^[0-9]+$ ]] ||
  ((min_healthy > 100 || max_healthy < 100 || max_healthy > 200 || max_healthy - min_healthy > 100)); then
  echo "::error::invalid healthy percentages: min $min_healthy, max $max_healthy"
  exit 2
fi
poll_seconds="${REFRESH_POLL_SECONDS:-15}"
deadline=$((SECONDS + ${REFRESH_TIMEOUT_SECONDS:-2400}))
ACTIVE='^(Pending|InProgress|Cancelling|RollbackInProgress|Baking)$'

output() { if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "$1" >>"$GITHUB_OUTPUT"; fi; }

# Points server/current back at the previous build (no-op when not configured or already there). Returns non-zero
# if that fails; callers still cancel the refresh and then exit non-zero.
revert_pointer() {
  [[ -n "${REVERT_BUCKET:-}" && -n "${REVERT_TO_SHA:-}" ]] || return 0
  local release current
  release="$(dirname "${BASH_SOURCE[0]}")/release.sh"
  current="$(bash "$release" current "$REVERT_BUCKET")" || {
    echo "::error::Cannot read server/current to revert it"
    return 1
  }
  if [[ "$current" != "$REVERT_TO_SHA" ]]; then
    bash "$release" record "$REVERT_BUCKET" "$REVERT_TO_SHA" revert || {
      echo "::error::Could not point server/current back at $REVERT_TO_SHA"
      return 1
    }
    echo "::warning::server/current is back on $REVERT_TO_SHA"
  fi
}

# Status of the newest refresh ("None" when there has never been one). Retries transient API errors.
latest_status() {
  local attempt status
  for attempt in 1 2 3 4 5; do
    if status="$(aws autoscaling describe-instance-refreshes --auto-scaling-group-name "$asg" --max-records 1 \
      --query 'InstanceRefreshes[0].Status' --output text)"; then
      echo "$status"
      return 0
    fi
    echo "describe-instance-refreshes failed (attempt $attempt), retrying" >&2
    sleep $((attempt * 5))
  done
  return 1
}

cancel_refresh() {
  echo "Cancelling instance refresh on $asg"
  aws autoscaling cancel-instance-refresh --auto-scaling-group-name "$asg" >/dev/null || true
  while ((SECONDS < deadline + 600)) && [[ "$(latest_status || echo Unknown)" =~ ^(Cancelling|Pending|InProgress|Unknown)$ ]]; do
    sleep "$poll_seconds"
  done
}

desired="$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names "$asg" \
  --query 'AutoScalingGroups[0].DesiredCapacity' --output text)"
if [[ "$desired" == "None" ]]; then
  echo "::error::Auto Scaling group $asg not found"
  exit 1
fi
if [[ "$desired" == "0" ]]; then
  echo "::notice::$asg has no running instances (desired capacity 0): nothing to refresh. The next scale-out boots the new build."
  output "skipped=true"
  exit 0
fi

# Only one refresh can run at a time: wait for one left behind by an earlier, interrupted run.
while true; do
  status="$(latest_status)" || { echo "::error::Cannot read the instance refresh status of $asg"; exit 1; }
  [[ "$status" =~ $ACTIVE ]] || break
  if ((SECONDS >= deadline)); then
    echo "::error::An earlier instance refresh on $asg is still running; not starting another"
    exit 1
  fi
  echo "Waiting for an earlier instance refresh on $asg to finish..."
  sleep "$poll_seconds"
done

refresh_id="$(aws autoscaling start-instance-refresh --auto-scaling-group-name "$asg" \
  --strategy Rolling \
  --preferences "{\"MinHealthyPercentage\":${min_healthy},\"MaxHealthyPercentage\":${max_healthy},\"SkipMatching\":false}" \
  --query 'InstanceRefreshId' --output text)"
echo "Started instance refresh $refresh_id on $asg (MinHealthyPercentage $min_healthy, MaxHealthyPercentage $max_healthy, $desired instance(s))"
output "skipped=false"

while true; do
  if line="$(aws autoscaling describe-instance-refreshes --auto-scaling-group-name "$asg" \
    --instance-refresh-ids "$refresh_id" \
    --query 'InstanceRefreshes[0].[Status,PercentageComplete,StatusReason]' --output text)"; then
    IFS=$'\t' read -r status percent reason <<<"$line" || true
    echo "  $status ${percent:-0}% ${reason:-}"
    case "$status" in
      Successful)
        echo "Instance refresh $refresh_id finished"
        exit 0
        ;;
      Failed | Cancelled | RollbackSuccessful | RollbackFailed)
        echo "::error::Instance refresh $refresh_id ended as $status: ${reason:-no reason given}"
        revert_pointer || true
        exit 1
        ;;
    esac
  else
    echo "describe-instance-refreshes failed; retrying" >&2
  fi
  if ((SECONDS >= deadline)); then
    echo "::error::Instance refresh $refresh_id did not finish in time (last status ${status:-unknown})"
    revert_pointer || echo "::error::server/current was NOT reverted; cancelling the refresh anyway"
    cancel_refresh # after the revert: no instance may boot the failed build once it stops
    exit 1
  fi
  sleep "$poll_seconds"
done
