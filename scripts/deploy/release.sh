#!/usr/bin/env bash
# Release bookkeeping in the deploy bucket (the artifact contract in docs/backend/deploy.md):
#   server/server-<sha>.tgz   the API build          app/app-<sha>.tgz   the React build (for rollbacks)
#   server/current            the sha instances boot  server/history      one line per deploy, newest last:
#                             <UTC time>\t<sha>\t<deploy|rollback|revert>\t<actor>\t<run url>
#   server/verified           the last sha that passed its post-deploy smoke test (promotion reads staging's)
#   server/verified.sha256    "<sha> <sha256 of server-<sha>.tgz> <sha256 of app-<sha>.tgz>" for that build; written
#                             before server/verified, compared by production when it copies the archives
#
# Usage: bash scripts/deploy/release.sh <command> <deploy bucket> [args]
#   current   <bucket>                 print the sha in server/current (empty when there is none)
#   previous  <bucket>                 print the release to roll back to (below the current one on the release stack)
#   verified  <bucket>                 print the sha in server/verified (the last build that passed its smoke test)
#   verify    <bucket> <sha> [server sha256] [app sha256]
#                                      write the checksums (when given) to server/verified.sha256, then <sha> to
#                                      server/verified
#   verified-sums <bucket>             print server/verified.sha256 (empty when there is none)
#   check     <bucket> <sha>           fail unless both artifacts for <sha> exist
#   compatible <bucket> <sha>          fail unless <sha> can still sign in to the database: its archive ships the RDS CA
#                                      bundle (certs/rds-global-bundle.pem), i.e. it is the IAM sign-in build or later
#   record    <bucket> <sha> <kind>    point server/current at <sha> and append a line to server/history
#   prune     <bucket> [keep]          delete artifacts except those of the newest <keep> (default 10) distinct shas
#                                      in the history, plus the current and verified shas (fails safe: see below)
set -euo pipefail
lib_dir="${BASH_SOURCE[0]//\\//}"
lib_dir="$(dirname "$lib_dir")/lib"
# shellcheck source-path=SCRIPTDIR source=lib/aws.sh
source "$lib_dir/aws.sh"

cmd="${1:-}"
bucket="${2:-}"
if [[ -z "$cmd" || -z "$bucket" ]]; then
  sed -n '10,23p' "$0" >&2
  exit 2
fi

is_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }

# Prints an object's contents, or nothing when it does not exist. Any other error (access denied, a missing bucket)
# fails.
read_object() {
  local key="$1" err
  err="$(mktemp)"
  if aws s3 cp "s3://$bucket/$key" - 2>"$err"; then
    rm -f "$err"
    return 0
  fi
  if ! grep -qE 'NoSuchBucket|specified bucket does not exist' "$err" &&
    grep -qE '404|Not Found|NoSuchKey|does not exist' "$err"; then
    rm -f "$err"
    return 0
  fi
  cat "$err" >&2
  rm -f "$err"
  return 1
}

current_sha() { read_object server/current | tr -d '[:space:]'; }
verified_sha() { read_object server/verified | tr -d '[:space:]'; }
# Without carriage returns: a history edited or uploaded from Windows must still give bare shas.
history_lines() { read_object server/history | tr -d '\015'; }

case "$cmd" in
  current)
    current_sha
    echo
    ;;

  previous)
    # Replays the history as a stack: a deploy, rollback or revert of X pops everything above X when X is already on
    # the stack (those releases were abandoned), and pushes X otherwise. The answer is the entry below the top, so
    # repeated rollbacks keep going back, never return to a release that was moved away from, and never return the
    # current sha. Empty when there is nothing below.
    history_lines | awk -F '\t' '
      NF < 3 { next }
      {
        found = 0
        for (i = n; i >= 1; i--) if (stack[i] == $2) { found = i; break }
        if (found) n = found; else stack[++n] = $2
      }
      END { if (n >= 2) print stack[n - 1] }'
    ;;

  verified)
    verified_sha
    echo
    ;;

  verified-sums)
    read_object server/verified.sha256
    ;;

  verify)
    sha="${3:-}"
    server_sum="${4:-}"
    app_sum="${5:-}"
    is_sha "$sha" || { echo "::error::not a full git sha: '$sha'" >&2; exit 2; }
    if [[ -n "$server_sum$app_sum" ]]; then
      [[ "$server_sum" =~ ^[0-9a-f]{64}$ && "$app_sum" =~ ^[0-9a-f]{64}$ ]] ||
        { echo "::error::checksums must be two sha256 hex digests" >&2; exit 2; }
      printf '%s %s %s\n' "$sha" "$server_sum" "$app_sum" |
        aws s3 cp - "s3://$bucket/server/verified.sha256" --content-type text/plain --no-progress
    fi
    printf '%s\n' "$sha" | aws s3 cp - "s3://$bucket/server/verified" --content-type text/plain --no-progress
    echo "server/verified -> $sha"
    ;;

  check)
    sha="${3:-}"
    is_sha "$sha" || { echo "::error::not a full git sha: '$sha'" >&2; exit 2; }
    for key in "server/server-$sha.tgz" "app/app-$sha.tgz"; do
      if ! aws s3api head-object --bucket "$bucket" --key "$key" >/dev/null 2>&1; then
        echo "::error::s3://$bucket/$key is missing (only the last 10 releases are kept)" >&2
        exit 1
      fi
    done
    echo "Artifacts for $sha are present"
    ;;

  compatible)
    # Releases from before RDS IAM sign-in authenticate with DATABASE_URL, which no longer works (the roles sign in
    # with IAM tokens only), so they must never be rolled back to. They are recognised by the missing CA bundle.
    sha="${3:-}"
    is_sha "$sha" || { echo "::error::not a full git sha: '$sha'" >&2; exit 2; }
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    if ! aws s3 cp "s3://$bucket/server/server-$sha.tgz" "$tmp/server.tgz" --no-progress >/dev/null; then
      echo "::error::s3://$bucket/server/server-$sha.tgz is missing" >&2
      exit 1
    fi
    # The listing goes to a file: grep -q on a pipe would stop tar early (SIGPIPE) and fail under pipefail.
    tar -tzf "$tmp/server.tgz" >"$tmp/list"
    if ! grep -qE '^(\./)?certs/rds-global-bundle\.pem$' "$tmp/list"; then
      echo "::error::release $sha predates RDS IAM sign-in (no certs/rds-global-bundle.pem in its archive): it can't sign in to the database, so it is not a rollback target. Roll back to a later release, or forward." >&2
      exit 1
    fi
    echo "Release $sha signs in to the database with IAM tokens (it ships the RDS CA bundle)"
    ;;

  record)
    sha="${3:-}"
    kind="${4:-}"
    is_sha "$sha" || { echo "::error::not a full git sha: '$sha'" >&2; exit 2; }
    [[ "$kind" =~ ^(deploy|rollback|revert)$ ]] || { echo "::error::kind must be deploy, rollback or revert" >&2; exit 2; }
    run_url="${GITHUB_SERVER_URL:-}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"
    tmp="$(mktemp)"
    history_lines >"$tmp"
    printf '%s\t%s\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$sha" "$kind" "${GITHUB_ACTOR:-unknown}" \
      "$run_url" >>"$tmp"
    tail -n 500 "$tmp" >"$tmp.trimmed"
    printf '%s\n' "$sha" | aws s3 cp - "s3://$bucket/server/current" --content-type text/plain --no-progress
    aws s3 cp "$tmp.trimmed" "s3://$bucket/server/history" --content-type text/plain --no-progress
    rm -f "$tmp" "$tmp.trimmed"
    echo "server/current -> $sha ($kind)"
    ;;

  prune)
    # Fails safe. The keys come from aws_out (no carriage returns: under Git Bash aws.exe ends every line with CRLF,
    # and a key ending in \r matched nothing in the keep-list, so the old loop "deleted" the live releases). It only
    # ever deletes server/server-<sha>.tgz and app/app-<sha>.tgz for a full sha that is not kept; it never deletes the
    # current or verified release; it refuses keys holding a control character; it stops before deleting anything when
    # a pointer isn't a sha, the history can't be read or parsed, or the history lacks the current sha; and it prunes
    # nothing under a prefix whose listing lacks the current release's own archive (a listing it can't match is not
    # one to delete from).
    keep="${3:-10}"
    [[ "$keep" =~ ^[1-9][0-9]*$ ]] || { echo "::error::keep must be a positive number: '$keep'" >&2; exit 2; }
    current="$(current_sha)"
    verified="$(verified_sha)"
    for pointer in "current:$current" "verified:$verified"; do
      value="${pointer#*:}"
      if [[ -n "$value" ]] && ! is_sha "$value"; then
        echo "::error::server/${pointer%%:*} holds '$value', not a full git sha: nothing pruned" >&2
        exit 1
      fi
    done
    # Read on its own so that a failed read (access denied) stops the prune instead of shrinking the keep-list.
    history="$(history_lines)"
    # The history's shas, oldest first. A line that doesn't parse stops the prune: dropping it would drop its sha from
    # the keep-list and delete a release that should stay (a history re-saved as UTF-16, or a corrupted field).
    history_shas=()
    fields="$(awk -F '\t' '/[^[:space:]]/ { f = $2; gsub(/[[:space:]]/, "", f); print NR ":" f }' <<<"$history")"
    while IFS= read -r entry; do
      [[ -z "$entry" ]] && continue
      field="${entry#*:}"
      if ! is_sha "$field"; then
        echo "::error::server/history line ${entry%%:*} has no full git sha in its second field: nothing pruned" >&2
        exit 1
      fi
      history_shas+=("$field")
    done <<<"$fields"
    if ((${#history_shas[@]} == 0)); then
      if [[ -n "$current" ]]; then
        echo "::error::server/history is empty or missing but server/current is set: nothing pruned" >&2
        exit 1
      fi
      echo "No deploy history yet: nothing pruned"
      exit 0
    fi
    # Every deploy, rollback and revert appends the sha it points server/current at, so the current sha must be in it.
    if [[ -n "$current" ]] && ! printf '%s\n' "${history_shas[@]}" | grep -qxF -e "$current"; then
      echo "::error::server/history does not contain the current release $current: nothing pruned" >&2
      exit 1
    fi
    # Newest-first distinct shas from the history, capped at <keep>, plus the current and verified shas.
    keep_shas="$(
      {
        printf '%s\n' "${history_shas[@]}" | tac | awk '!seen[$0]++' | head -n "$keep"
        if [[ -n "$current" ]]; then echo "$current"; fi
        if [[ -n "$verified" ]]; then echo "$verified"; fi
      } | sort -u
    )"
    refused=0
    for prefix in server/server- app/app-; do
      keys="$(aws_out s3api list-objects-v2 --bucket "$bucket" --prefix "$prefix" \
        --query 'Contents[].[Key]' --output text)"
      if [[ -n "$current" ]] && ! grep -qxF "$prefix$current.tgz" <<<"$keys"; then
        echo "::error::the listing of s3://$bucket/$prefix* lacks the current release ($prefix$current.tgz): nothing pruned under it" >&2
        refused=1
        continue
      fi
      while IFS= read -r key; do
        [[ -z "$key" || "$key" == "None" ]] && continue
        if has_control_char "$key"; then
          echo "::error::refusing to delete a key with a control character: $(printf '%q' "$key")" >&2
          refused=1
          continue
        fi
        sha="${key#"$prefix"}"
        sha="${sha%.tgz}"
        if [[ "$key" != "$prefix$sha.tgz" ]] || ! is_sha "$sha"; then
          echo "Skipped $key (not a release archive)"
          continue
        fi
        if [[ "$sha" == "$current" || "$sha" == "$verified" ]] || grep -qxF "$sha" <<<"$keep_shas"; then
          continue
        fi
        aws s3 rm "s3://$bucket/$key" --only-show-errors
        echo "Pruned $key"
      done <<<"$keys"
    done
    exit "$refused"
    ;;

  *)
    sed -n '10,23p' "$0" >&2
    exit 2
    ;;
esac
