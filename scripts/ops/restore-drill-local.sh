#!/usr/bin/env bash
# The restore drill, rehearsed on this machine (Prompt 37; docs/runbooks/restore.md): dump a local database, restore
# it into a FRESH, separate Postgres container (sized like a db.t4g.small: 2 CPUs, 2 GiB), run the same checks the
# AWS drill runs (dist/restore-verify.js), and time every step. With --corrupt it then damages a copy of the restored
# database four ways and shows that the checks catch each one. The drill container is always removed at the end.
#
# Usage: bash scripts/ops/restore-drill-local.sh <database> [--corrupt] [--keep]
#   <database>  a database in the local Postgres container (e.g. school_os_p37, school_os_p37_load). It is only read.
#   --corrupt   also run the damage demonstration
#   --keep      leave the drill container running (its teardown command is printed either way)
#
# Environment: DB_CONTAINER (default zocampus-db-1), PG_IMAGE (default postgres:16-bookworm),
#              NODE_IMAGE (default node:22.19.0-bookworm-slim), OUT_DIR (default: a new temporary directory),
#              RESTORED_DB (the copy's name, default restored), PUBLISH_PORT (also publish the copy on
#              127.0.0.1:<port>; with --keep this makes a db.t4g.small-sized database for the load test:
#              docs/runbooks/load-test.md). With --keep, OUT_DIR/connection.env holds the copy's URLs (local only).
# Needs: docker, and `npm run server:build` (for dist/restore-verify.js).
# Exit codes: 0 restored and verified (and every damage caught), 1 a step or a check failed, 2 bad usage.
set -euo pipefail
export MSYS_NO_PATHCONV=1

here="$(cd "$(dirname "${BASH_SOURCE[0]//\\//}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
source_db="${1:-}"
shift || true
corrupt=false
keep=false
for arg in "$@"; do
  case "$arg" in
    --corrupt) corrupt=true ;;
    --keep) keep=true ;;
    *)
      sed -n '7,16p' "$0" >&2
      exit 2
      ;;
  esac
done
if [[ ! "$source_db" =~ ^[a-z_][a-z0-9_]{0,62}$ ]]; then
  sed -n '7,16p' "$0" >&2
  exit 2
fi
[[ -f "$repo/server/dist/restore-verify.js" ]] || {
  echo "server/dist/restore-verify.js is missing: run npm run server:build" >&2
  exit 2
}

db_container="${DB_CONTAINER:-zocampus-db-1}"
pg_image="${PG_IMAGE:-postgres:16-bookworm}"
node_image="${NODE_IMAGE:-node:22.19.0-bookworm-slim}"
out_dir="${OUT_DIR:-$(mktemp -d)}"
mkdir -p "$out_dir"
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
network="$(docker inspect "$db_container" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | awk '{print $1}')"
[[ -n "$network" ]] || {
  echo "cannot find $db_container's network (is the local database up?)" >&2
  exit 1
}
# The source's superuser, from the container's own environment (never printed).
src_user="$(docker exec "$db_container" printenv POSTGRES_USER)"
src_password="$(docker exec "$db_container" printenv POSTGRES_PASSWORD)"
docker exec "$db_container" psql -U "$src_user" -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$source_db'" |
  grep -qx 1 || {
  echo "no database $source_db in $db_container" >&2
  exit 2
}

drill="school-os-restore-drill-$(date +%Y%m%d%H%M%S)"
restored_db="${RESTORED_DB:-restored}"
[[ "$restored_db" =~ ^[a-z_][a-z0-9_]{0,62}$ && "$restored_db" != damaged ]] || {
  echo "RESTORED_DB must be a plain database name" >&2
  exit 2
}
publish=()
if [[ -n "${PUBLISH_PORT:-}" ]]; then
  [[ "$PUBLISH_PORT" =~ ^[0-9]{4,5}$ ]] || {
    echo "PUBLISH_PORT must be a port number" >&2
    exit 2
  }
  publish=(-p "127.0.0.1:$PUBLISH_PORT:5432")
fi
platform_password="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
drill_password="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
app_password="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
teardown="docker rm -f $drill"
cleanup() {
  if [[ "$keep" == true ]]; then
    echo "Kept the drill container. Tear it down with: $teardown"
  else
    docker rm -f "$drill" >/dev/null 2>&1 || true
    echo "Torn down: $drill (the command was: $teardown)"
  fi
}
trap cleanup EXIT

now() { node -e 'process.stdout.write(String(Date.now()))'; }
step_start=0
step() {
  step_start="$(now)"
  printf '%-58s' "$1"
}
done_step() { printf '%6.1f s\n' "$(node -e "console.log(($(now) - $step_start) / 1000)")"; }
drill_start="$(now)"

echo "Restore drill: $source_db from $db_container into a new container $drill"
echo "Teardown, if this script is interrupted: $teardown"

step "1. new Postgres 16 (2 CPUs, 2 GiB, RDS-like settings)"
docker run -d --name "$drill" --network "$network" --cpus 2 --memory 2g ${publish[@]+"${publish[@]}"} \
  --label school-os.purpose=restore-drill --label "school-os.source=$source_db" \
  -e POSTGRES_USER=drill -e POSTGRES_PASSWORD="$drill_password" -e POSTGRES_DB=postgres \
  "$pg_image" postgres -c shared_buffers=512MB -c max_connections=225 -c effective_cache_size=1536MB \
  -c maintenance_work_mem=128MB >/dev/null
for _ in $(seq 1 60); do
  # Over TCP: the image's first-start initialisation listens on the socket only.
  if docker exec "$drill" pg_isready -h 127.0.0.1 -U drill -d postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$drill" pg_isready -h 127.0.0.1 -U drill -d postgres >/dev/null
done_step

# Everything below runs inside the drill container, reaching the source over the Docker network.
in_drill() { docker exec -e PGPASSWORD="$drill_password" "$drill" "$@"; }
# The same with this script's stdin passed through (a heredoc of SQL).
in_drill_stdin() { docker exec -i -e PGPASSWORD="$drill_password" "$drill" "$@"; }
from_source() { docker exec -e PGPASSWORD="$src_password" "$drill" "$@"; }

step "2. dump $source_db (pg_dump, custom format)"
from_source pg_dump -h "$db_container" -U "$src_user" -d "$source_db" -Fc -f /tmp/drill.dump
dump_bytes="$(in_drill stat -c %s /tmp/drill.dump)"
done_step

step "3. roles (no passwords copied), then passwords for this copy"
# The roles exist cluster-wide on the source; the dump names them as owners and in grants.
from_source pg_dumpall -h "$db_container" -U "$src_user" --roles-only --no-role-passwords -f /tmp/roles.sql
in_drill psql -q -U drill -d postgres -f /tmp/roles.sql >/dev/null 2>"$out_dir/roles.log" || true
in_drill psql -q -U drill -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER ROLE app_user PASSWORD '$app_password'" -c "ALTER ROLE platform_app PASSWORD '$platform_password'"   -c "CREATE DATABASE $restored_db" >/dev/null
done_step

step "4. restore (pg_restore -j 4)"
in_drill pg_restore -U drill -d "$restored_db" -j 4 --exit-on-error /tmp/drill.dump
in_drill rm -f /tmp/drill.dump /tmp/roles.sql
done_step
restored_at="$(now)"

verify() {
  local database="$1" report="$2"
  docker run --rm --network "$network" -v "$(native "$repo"):/repo:ro" -v "$(native "$out_dir"):/out" -w /repo/server \
    -e VERIFY_OWNER_URL="postgres://drill:$drill_password@$drill:5432/$database" \
    -e VERIFY_APP_URL="postgres://app_user:$app_password@$drill:5432/$database" \
    -e VERIFY_SOURCE_URL="postgres://$src_user:$src_password@$db_container:5432/$source_db" \
    -e VERIFY_EXACT_COUNTS=true -e VERIFY_REPORT_FILE="/out/$report" \
    "$node_image" node dist/restore-verify.js
}

step "5. verify the restored copy"
echo
status=0
verify "$restored_db" verify-restored.json | sed 's/^/     /' || status=$?
printf '%-58s' ''
done_step
verified_at="$(now)"

summary() {
  # shellcheck disable=SC2016 # JavaScript template literals, not shell
  node -e '
    const [start, restored, verified, bytes] = process.argv.slice(1).map(Number)
    console.log(`Dump size ${(bytes / 1048576).toFixed(1)} MiB · restored after ${((restored - start) / 1000).toFixed(1)} s · ` +
      `verified after ${((verified - start) / 1000).toFixed(1)} s (this machine; see docs/runbooks/restore.md for RDS)`)
  ' "$drill_start" "$restored_at" "$verified_at" "$dump_bytes"
}
summary | tee "$out_dir/timings.txt"
if ((status != 0)); then
  echo "The restored copy FAILED verification (report: $out_dir/verify-restored.json)" >&2
  exit 1
fi

if [[ "$corrupt" == true ]]; then
  echo
  echo "Damage demonstration: a copy of the restored database, damaged four ways, must fail verification."
  in_drill psql -q -U drill -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE damaged TEMPLATE $restored_db" >/dev/null
  in_drill_stdin psql -q -U drill -d damaged -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
-- 1. Ledger rows lost from the middle of the append-only ledger (its delete guard switched off to do it).
ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_no_delete;
DELETE FROM ledger_entries WHERE id IN (SELECT id FROM ledger_entries ORDER BY entry_no LIMIT 3);
ALTER TABLE ledger_entries ENABLE ALWAYS TRIGGER ledger_entries_no_delete;
-- 2. Row-level security off on the students table.
ALTER TABLE students NO FORCE ROW LEVEL SECURITY;
ALTER TABLE students DISABLE ROW LEVEL SECURITY;
-- 3. The newest migration's record gone.
DELETE FROM schema_migrations WHERE name = (SELECT max(name) FROM schema_migrations);
-- 4. A table that did not come back.
TRUNCATE attendance_marks;
SQL
  damaged_status=0
  verify damaged verify-damaged.json | sed 's/^/     /' || damaged_status=$?
  if ((damaged_status == 0)); then
    echo "The damaged copy PASSED verification: the checks missed the damage" >&2
    exit 1
  fi
  # Each damage must be caught by its own check, not just "something failed".
  node -e '
    const report = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
    const failed = new Set(report.checks.filter((c) => !c.ok).map((c) => c.name))
    const expected = ["ledger up to T", "row-level security", "isolation probe", "migrations", "row counts"]
    const missed = expected.filter((name) => !failed.has(name))
    if (missed.length) { console.error("not caught: " + missed.join(", ")); process.exit(1) }
    console.log("Caught by: " + expected.join(", "))
  ' "$(native "$out_dir/verify-damaged.json")"
  echo "The damaged copy failed verification, as it must (report: $out_dir/verify-damaged.json)."
fi
if [[ "$keep" == true && -n "${PUBLISH_PORT:-}" ]]; then
  # Local throwaway credentials of the kept copy (never a real environment's), for the load test's run-local.sh.
  (
    umask 077
    printf 'LOAD_DATABASE_URL=postgres://app_user:%s@localhost:%s/%s
' "$app_password" "$PUBLISH_PORT" "$restored_db"
    printf 'LOAD_PLATFORM_DATABASE_URL=postgres://platform_app:%s@localhost:%s/%s
' "$platform_password" "$PUBLISH_PORT" "$restored_db"
    printf 'MIGRATION_DATABASE_URL=postgres://drill:%s@localhost:%s/%s
' "$drill_password" "$PUBLISH_PORT" "$restored_db"
    printf 'DB_CONTAINER=%s
' "$drill"
  ) >"$out_dir/connection.env"
  echo "The kept copy's URLs: $out_dir/connection.env"
fi
echo "Reports and timings: $out_dir"
