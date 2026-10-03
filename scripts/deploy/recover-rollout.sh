#!/usr/bin/env bash
# Recovers from a rollout that failed or was cancelled before its instance refresh succeeded. Called by deploy.yml on
# failure() || cancelled() whenever the "Point server/current" step started. In this order:
#   1. if a previous sha is given (a new release replacing an older one): point s3://<bucket>/server/current back at
#      it, so nothing launched from now on boots the bad build (a no-op when it already points there);
#   2. always: cancel any instance refresh still running and wait for it to stop, even when step 1 failed or there
#      is no previous sha (the very first deploy, or a rollback);
#   3. with auto-rollback (production) and a previous sha: start a new instance refresh, which replaces every instance
#      with one booting the previous build, and wait for it. Skipped if step 1 failed.
# A previous release that `release.sh compatible` refuses (a build from before RDS IAM sign-in, which can't sign in to
# the database any more) is never reverted to: then only step 2 runs, and the step fails so someone fixes forward.
# Exits non-zero if any step failed.
#
# Usage: bash scripts/deploy/recover-rollout.sh <asg> <deploy bucket> <previous sha or ""> <min healthy> <max healthy> <auto rollback: true|false>
set -euo pipefail

asg="${1:?usage: recover-rollout.sh <asg> <bucket> <previous sha or ''> <min> <max> <true|false>}"
bucket="${2:?missing deploy bucket}"
previous="${3:-}"
min_healthy="${4:?missing min healthy percentage}"
max_healthy="${5:?missing max healthy percentage}"
auto_rollback="${6:-false}"
here="$(dirname "${BASH_SOURCE[0]}")"
poll_seconds="${REFRESH_POLL_SECONDS:-15}"
cancel_deadline=$((SECONDS + ${CANCEL_TIMEOUT_SECONDS:-600}))
failed=0

if [[ -n "$previous" && ! "$previous" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::not a full git sha: '$previous'"
  exit 2
fi

# 0. Never back to a release that can't sign in to the database (from before IAM sign-in).
if [[ -n "$previous" ]] && ! bash "$here/release.sh" compatible "$bucket" "$previous"; then
  echo "::error::Not reverting to $previous: it can't sign in to the database (see above). server/current stays on the failed build; only the running refresh is cancelled. Fix forward."
  previous=""
  failed=1
fi

# 1. Pointer first (when there is something to go back to).
reverted=false
if [[ -n "$previous" ]]; then
  if current="$(bash "$here/release.sh" current "$bucket")"; then
    if [[ "$current" == "$previous" ]]; then
      reverted=true
    elif bash "$here/release.sh" record "$bucket" "$previous" revert; then
      reverted=true
    fi
  fi
  if [[ "$reverted" == true ]]; then
    echo "server/current is $previous"
  else
    echo "::error::Could not point server/current back at $previous; cancelling the refresh anyway"
    failed=1
  fi
else
  echo "No previous release to go back to: only stopping the refresh"
fi

# 2. Stop a refresh that may still be rolling the failed build out (e.g. the job was cancelled mid-wait).
status_of_latest() {
  aws autoscaling describe-instance-refreshes --auto-scaling-group-name "$asg" --max-records 1 \
    --query 'InstanceRefreshes[0].Status' --output text || echo Unknown
}
status="$(status_of_latest)"
if [[ "$status" =~ ^(Pending|InProgress|Baking|Unknown)$ ]]; then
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
if [[ "$auto_rollback" == "true" && -n "$previous" && "$reverted" == true ]]; then
  echo "Rolling $asg back onto $previous"
  bash "$here/instance-refresh.sh" "$asg" "$min_healthy" "$max_healthy"
  echo "::warning::Rollout failed: $asg was rolled back onto $previous automatically."
elif [[ -n "$previous" && "$reverted" == true ]]; then
  echo "::warning::Rollout failed: server/current is back on $previous. Instances replaced before the failure may still run the new build; run a deploy or rollback of $previous to replace them."
fi

exit "$failed"
