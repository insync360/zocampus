#!/usr/bin/env bash
# Runs one k6 scenario on this machine against a PRODUCTION BUILD of the API (server/dist, NODE_ENV=production) and a
# local load database: the app servers' settings mirrored as far as a laptop can (two instances, the same pool sizes,
# the same proxy and cookie settings as /school-os/<env>/app). A laptop run finds slow queries, locking and pool
# problems; it does not prove what two t4g.small servers and a db.t4g.small can carry (docs/runbooks/load-test.md).
#
# Usage: bash scripts/load/run-local.sh <morning-peak|read-mix|signin-burst> [k6 options...]
#
# Before the first run (docs/runbooks/load-test.md has every step):
#   1. a local database whose name ends in _load, migrated;
#   2. npm run load:seed -- seed --manifest <file outside the repository>;
#   3. npm run server:build.
#
# Environment:
#   MANIFEST        (required) the manifest load:seed wrote
#   LOAD_DATABASE_URL, LOAD_PLATFORM_DATABASE_URL
#                   (required) app_user and platform_app URLs of the local load database. Both must be on localhost
#                   and name a database ending in _load: anything else is refused.
#   K6_BIN          the k6 binary (default: k6 on PATH)
#   INSTANCES       API processes to start (default 2, as production; staging runs 1)
#   PORT_BASE       first port (default 3037)
#   OUT_DIR         where the API logs and the k6 summary go (default: a new temporary directory)
#   DB_POOL_MAX     passed to the API if set (default: the API's own default)
#   WINDOW, VISITS, THINK_SCALE, RATE, DURATION, SHARED_IP ... are passed through to k6 (see each script's header)
#
# Exit codes: k6's (0 passed, 99 a threshold failed), 2 bad usage or a refused target, 1 the API did not start.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]//\\//}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"

scenario="${1:-}"
case "$scenario" in
  morning-peak | read-mix | signin-burst) shift ;;
  *)
    sed -n '2,25p' "$0" >&2
    exit 2
    ;;
esac

fail() {
  echo "$*" >&2
  exit 2
}

[[ -n "${MANIFEST:-}" && -f "$MANIFEST" ]] || fail "MANIFEST must name the file load:seed wrote"
[[ -n "${LOAD_DATABASE_URL:-}" && -n "${LOAD_PLATFORM_DATABASE_URL:-}" ]] ||
  fail "LOAD_DATABASE_URL and LOAD_PLATFORM_DATABASE_URL are required (the local load database)"

# --- The guard: only a database on this machine whose name says it is for load tests. Checked on the URL's own host
# and database (never a substring anywhere in it), for both URLs.
check_url() {
  local name="$1" url="$2" rest hostport host database
  [[ "$url" =~ ^postgres(ql)?:// ]] || fail "$name is not a postgres:// URL"
  rest="${url#*://}"
  rest="${rest%%\?*}"
  hostport="${rest%%/*}"
  hostport="${hostport##*@}"
  host="${hostport%%:*}"
  database="${rest#*/}"
  case "$host" in
    localhost | 127.0.0.1) ;;
    *) fail "refusing: $name points at $host; the local load test only uses a database on this machine" ;;
  esac
  [[ "$database" =~ ^school_os(_[a-z0-9]+)*_load$ ]] ||
    fail "refusing: $name names the database '$database'; a load database is named school_os_..._load"
  if [[ "$host$database" == *prod* ]]; then fail "refusing: $name looks like production"; fi
}
check_url LOAD_DATABASE_URL "$LOAD_DATABASE_URL"
check_url LOAD_PLATFORM_DATABASE_URL "$LOAD_PLATFORM_DATABASE_URL"

k6_bin="${K6_BIN:-k6}"
command -v "$k6_bin" >/dev/null || fail "k6 not found: install it (https://grafana.com/docs/k6/latest/set-up/install-k6/) or set K6_BIN"
[[ -f "$repo/server/dist/index.js" ]] || fail "server/dist/index.js is missing: run npm run server:build first"

instances="${INSTANCES:-2}"
port_base="${PORT_BASE:-3037}"
[[ "$instances" =~ ^[1-4]$ ]] || fail "INSTANCES must be 1 to 4"
out_dir="${OUT_DIR:-$(mktemp -d)}"
mkdir -p "$out_dir"
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

pids=()
stop_api() {
  local pid
  for pid in ${pids[@]+"${pids[@]}"}; do
    if [[ -r "/proc/$pid/winpid" ]] && command -v taskkill >/dev/null; then
      MSYS_NO_PATHCONV=1 taskkill /F /T /PID "$(cat "/proc/$pid/winpid")" >/dev/null 2>&1 || true
    fi
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  pids=()
}
trap stop_api EXIT

# Per-run secrets: nothing of a real environment's is used or needed.
secret() { node -e 'process.stdout.write(require("crypto").randomBytes(36).toString("base64url"))'; }
ip_secret="$(secret)"
auth_secret="$(secret)"
release="$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo local)"

urls=()
for ((i = 0; i < instances; i++)); do
  port=$((port_base + i))
  urls+=("http://127.0.0.1:$port")
  (
    cd "$repo/server"
    # The names /school-os/<env>/app holds (infra/modules/params), with password sign-in to the local database.
    env -i PATH="$PATH" SYSTEMROOT="${SYSTEMROOT:-}" TEMP="${TEMP:-}" TMP="${TMP:-}" HOME="${HOME:-}" \
      NODE_ENV=production APP_ENV=staging PORT="$port" LOG_LEVEL="${LOG_LEVEL:-warn}" RELEASE_SHA="$release" \
      DATABASE_URL="$LOAD_DATABASE_URL" PLATFORM_DATABASE_URL="$LOAD_PLATFORM_DATABASE_URL" \
      TRUSTED_PROXY_HOPS=2 TRUST_FORWARDED_HOST=true SCHOOL_RESOLUTION=subdomain SCHOOL_BASE_DOMAIN=load.test \
      APP_BASE_URL=https://load.test "APP_ORIGINS=https://load.test,https://*.load.test" \
      IP_HASH_SECRET="$ip_secret" AUTH_SECRET="$auth_secret" \
      ${DB_POOL_MAX:+DB_POOL_MAX="$DB_POOL_MAX"} \
      node --enable-source-maps dist/index.js >"$out_dir/api-$port.log" 2>&1
  ) &
  pids+=($!)
done

for url in "${urls[@]}"; do
  ready=false
  for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null "$url/api/health/ready" 2>/dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  if [[ "$ready" != true ]]; then
    echo "the API at $url did not become ready; its log:" >&2
    tail -n 30 "$out_dir/api-${url##*:}.log" >&2 || true
    exit 1
  fi
done
echo "API ready: ${urls[*]} (release $release); logs and summary in $out_dir"

status=0
LOAD_TARGET=local BASE_URLS="$(
  IFS=,
  echo "${urls[*]}"
)" BASE_DOMAIN=load.test MANIFEST="$(native "$MANIFEST")" \
  SUMMARY_FILE="$(native "$out_dir/$scenario-summary.json")" \
  "$k6_bin" run "$@" "$(native "$here/$scenario.js")" || status=$?
exit "$status"
