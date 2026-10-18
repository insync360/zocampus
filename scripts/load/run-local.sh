#!/usr/bin/env bash
# Runs one k6 scenario on this machine against a PRODUCTION BUILD of the API (server/dist, NODE_ENV=production) and a
# local load database, with the app servers' settings mirrored as far as one machine can:
#   - INSTANCES API containers (default 2, as production), each limited to 2 CPUs and 2 GiB like a t4g.small, with the
#     names /school-os/<env>/app sets (infra/modules/params): TRUSTED_PROXY_HOPS=2, TRUST_FORWARDED_HOST=true,
#     subdomain school addresses, secure cookies, the API's own pool sizes;
#   - the API, k6 and the database all on the local Postgres container's Docker network, so a query costs what it
#     costs inside a VPC (about 0.2 ms) and not what Docker Desktop's port forwarding costs (about 13 ms on Windows,
#     measured: it alone capped a host-run API at about 55 requests a second);
#   - k6 in the official grafana/k6 image, with the load spread over the instances as the load balancer would.
# What it does not mirror: the database. It is the shared development container (12 CPUs, not a db.t4g.small's 2
# burstable vCPUs and 2 GiB), so these numbers find slow queries, locking and pool limits; they do not prove what
# the AWS stack can carry (docs/runbooks/load-test.md).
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
#                   (required) app_user and platform_app URLs of the local load database, as this machine reaches it
#                   (localhost). Anything not on localhost, or not naming a database ending in _load, is refused.
#   DB_CONTAINER    the Postgres container (default zocampus-db-1); the API reaches it on its Docker network
#   INSTANCES       API containers (default 2, as production; staging runs 1)
#   API_CPUS, API_MEMORY  each API container's limits (default 2 and 2g: a t4g.small)
#   OUT_DIR         where the API logs and the k6 summary go (default: a new temporary directory)
#   API_DIST_DIR    run this build instead of server/dist (a before/after comparison of two builds)
#   K6_IMAGE        default grafana/k6:1.3.0 · NODE_IMAGE default node:22.19.0-bookworm-slim (this machine's own
#                   architecture: an emulated arm64 image runs several times slower)
#   WINDOW, VISITS, THINK_SCALE, RATES, STEP, RATE, DURATION, SHARED_IP are passed to k6 (see each script's header)
#
# Exit codes: k6's (0 passed, 99 a threshold failed), 2 bad usage or a refused target, 1 the API did not start.
set -euo pipefail
export MSYS_NO_PATHCONV=1

here="$(cd "$(dirname "${BASH_SOURCE[0]//\\//}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"

scenario="${1:-}"
case "$scenario" in
  morning-peak | read-mix | signin-burst) shift ;;
  *)
    sed -n '2,36p' "$0" >&2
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
command -v docker >/dev/null || fail "docker is needed (the API and k6 run in containers)"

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

[[ -f "$repo/server/dist/index.js" ]] || fail "server/dist/index.js is missing: run npm run server:build first"

db_container="${DB_CONTAINER:-zocampus-db-1}"
network="$(docker inspect "$db_container" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' 2>/dev/null |
  awk '{print $1}')" || true
[[ -n "$network" ]] || fail "cannot find the Docker network of $db_container (is the local database up? npm run db:up)"

# The same URLs as seen from inside the network: the container's name and Postgres' own port, nothing else changed.
in_network() { printf '%s' "$1" | sed -E "s#@(localhost|127\.0\.0\.1)(:[0-9]+)?/#@$db_container:5432/#"; }
app_url="$(in_network "$LOAD_DATABASE_URL")"
platform_url="$(in_network "$LOAD_PLATFORM_DATABASE_URL")"

instances="${INSTANCES:-2}"
[[ "$instances" =~ ^[1-4]$ ]] || fail "INSTANCES must be 1 to 4"
out_dir="${OUT_DIR:-$(mktemp -d)}"
mkdir -p "$out_dir"
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

dist_mount=()
if [[ -n "${API_DIST_DIR:-}" ]]; then
  [[ -f "$API_DIST_DIR/index.js" ]] || fail "API_DIST_DIR has no index.js"
  dist_mount=(-v "$(native "$API_DIST_DIR"):/repo/server/dist:ro")
fi

names=()
# shellcheck disable=SC2329 # run by the EXIT trap
stop_api() {
  local name
  for name in ${names[@]+"${names[@]}"}; do
    docker logs "$name" >"$out_dir/$name.log" 2>&1 || true
    docker rm -f "$name" >/dev/null 2>&1 || true
  done
  names=()
}
trap stop_api EXIT

# Per-run secrets: nothing of a real environment's is used or needed.
secret() { node -e 'process.stdout.write(require("crypto").randomBytes(36).toString("base64url"))'; }
ip_secret="$(secret)"
auth_secret="$(secret)"
release="$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo local)"

urls=()
for ((i = 1; i <= instances; i++)); do
  name="school-os-load-api-$i"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --network "$network" --cpus "${API_CPUS:-2}" --memory "${API_MEMORY:-2g}" \
    -v "$(native "$repo"):/repo:ro" ${dist_mount[@]+"${dist_mount[@]}"} -w /repo/server \
    -e NODE_ENV=production -e APP_ENV=staging -e PORT=3000 -e LOG_LEVEL="${LOG_LEVEL:-warn}" -e RELEASE_SHA="$release" \
    -e DATABASE_URL="$app_url" -e PLATFORM_DATABASE_URL="$platform_url" \
    -e TRUSTED_PROXY_HOPS=2 -e TRUST_FORWARDED_HOST=true -e SCHOOL_RESOLUTION=subdomain \
    -e SCHOOL_BASE_DOMAIN=load.test -e APP_BASE_URL=https://load.test -e "APP_ORIGINS=https://load.test,https://*.load.test" \
    -e IP_HASH_SECRET="$ip_secret" -e AUTH_SECRET="$auth_secret" \
    "${NODE_IMAGE:-node:22.19.0-bookworm-slim}" node --enable-source-maps dist/index.js >/dev/null
  names+=("$name")
  urls+=("http://$name:3000")
done

ready_check='fetch("http://127.0.0.1:3000/api/health/ready").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'
for name in "${names[@]}"; do
  ready=false
  for _ in $(seq 1 90); do
    if docker exec "$name" node -e "$ready_check" 2>/dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  if [[ "$ready" != true ]]; then
    echo "the API in $name did not become ready; its log:" >&2
    docker logs --tail 30 "$name" >&2 || true
    exit 1
  fi
done
echo "API ready: ${urls[*]} (release $release); logs and summary in $out_dir"

# k6 sees the scripts, the manifest and the output folder, each mounted on its own (read-only but the output).
manifest_dir="$(cd "$(dirname "$MANIFEST")" && pwd)"
status=0
docker run --rm --network "$network" \
  -v "$(native "$here"):/scripts:ro" -v "$(native "$manifest_dir"):/manifest:ro" -v "$(native "$out_dir"):/out" \
  -e LOAD_TARGET=local -e LOAD_DOCKER_NETWORK=1 -e "BASE_URLS=$(
    IFS=,
    echo "${urls[*]}"
  )" -e BASE_DOMAIN=load.test -e "MANIFEST=/manifest/$(basename "$MANIFEST")" \
  -e "SUMMARY_FILE=/out/$scenario-summary.json" \
  ${WINDOW:+-e WINDOW="$WINDOW"} ${VISITS:+-e VISITS="$VISITS"} ${THINK_SCALE:+-e THINK_SCALE="$THINK_SCALE"} \
  ${RATES:+-e RATES="$RATES"} ${STEP:+-e STEP="$STEP"} ${RATE:+-e RATE="$RATE"} ${DURATION:+-e DURATION="$DURATION"} \
  ${SHARED_IP:+-e SHARED_IP="$SHARED_IP"} \
  "${K6_IMAGE:-grafana/k6:1.3.0}" run "$@" "/scripts/$scenario.js" || status=$?
exit "$status"
