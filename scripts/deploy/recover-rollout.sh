#!/usr/bin/env bash
# Recovers from a new build's rollout that failed or was cancelled before its instance refresh succeeded. Called by
# deploy.yml on failure() || cancelled(). In this order:
#   1. point s3://<bucket>/server/current back at the previous sha (so nothing launched from now on boots the bad build);
#   2. cancel any instance refresh still running and wait for it to stop;
#   3. with auto-rollback (production): start a new instance refresh, which replaces every instance with one booting
#      the previous build, and wait for it. Without it (staging) only a warning is printed.
#
# Usage: bash scripts/deploy/recover-rollout.sh <asg> <deploy bucket> <previous sha> <min healthy> <max healthy> <auto rollback: true|false>
set -euo pipefail

asg="${1:?usage: recover-rollout.sh <asg> <bucket> <previous sha> <min> <max> <true|false>}"
bucket="${2:?missing deploy bucket}"
previous="${3:?missing previous sha}"
min_healthy="${4:?missing min healthy percentage}"
max_healthy="${5:?missing max healthy percentage}"
auto_rollback="${6:-false}"
here="$(dirname "${BASH_SOURCE[0]}")"
poll_seconds="${REFRESH_POLL_SECONDS:-15}"
cancel_deadline=$((SECONDS + ${CANCEL_TIMEOUT_SECONDS:-900}))

if [[ ! "$previous" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::not a full git sha: '$previous'"
  exit 2
fi

# 1. Pointer first.
current="$(bash "$here/release.sh" current "$bucket")"
if [[ "$current" != "$previous" ]]; then
  bash "$here/release.sh" record "$bucket" "$previous" revert
fi
echo "server/current is $previous"

# 2. Stop a refresh that may still be rolling the failed build out (e.g. the job was cancelled mid-wait).
status_of_latest() {
  aws autoscaling describe-instance-refreshes --auto-scaling-group-name "$asg" --max-records 1 \
    --query 'InstanceRefreshes[0].Status' --output text || echo Unknown
}
status="$(status_of_latest)"
if [[ "$status" =~ ^(Pending|InProgress|Baking)$ ]]; then
  echo "Cancelling instance refresh on $asg (status $status)"
  aws autoscaling cancel-instance-refresh --auto-scaling-group-name "$asg" >/dev/null || true
fi
while [[ "$(status_of_latest)" =~ ^(Pending|InProgress|Baking|Cancelling|RollbackInProgress|Unknown)$ ]]; do
  if ((SECONDS >= cancel_deadline)); then
    echo "::error::The instance refresh on $asg did not stop in time"
    exit 1
  fi
  sleep "$poll_seconds"
done

# 3. Roll every instance back onto the previous build.
if [[ "$auto_rollback" == "true" ]]; then
  echo "Rolling $asg back onto $previous"
  bash "$here/instance-refresh.sh" "$asg" "$min_healthy" "$max_healthy"
  echo "::warning::Rollout failed: $asg was rolled back onto $previous automatically."
else
  echo "::warning::Rollout failed: server/current is back on $previous. Instances replaced before the failure may still run the new build; run a deploy or rollback of $previous to replace them."
fi
