# A bad migration

Migrations are SQL files in `server/db/migrations` (`NNNN_name.sql`), applied in order by the deploy's **Migrate**
step (`scripts/deploy/migrate-remote.sh` → the release's `dist/migrate.js`), each in its own transaction, before the
servers switch to the new build. They are forward-only and expand-only: the build already running must keep working
on the new schema (`docs/backend/deploy.md`, "Migrations").

## The Migrate step failed

**What it means.** The deploy stopped at Migrate. A migration that fails rolls back its own transaction, so the
database is as it was before that file; earlier files of the same run may have committed. Nothing switched: the old
build is still serving.

**How to check.** The run's Migrate log names the file and the Postgres error. The common ones:

| Error | Meaning |
| --- | --- |
| `no running app server in ... to reach the database through` | staging is off (09:00 to 21:00 only). Re-run it while staging is up. |
| `28P01` / `28000` (the database rejected the sign-in) | IAM sign-in: see the hints the script prints. Not the migration's fault. |
| `lock timeout` / `canceling statement due to lock timeout` | the migration waited too long for a table the app was using. Re-run outside the morning. |
| a constraint or syntax error | the migration itself is wrong. |

**What to do.**
- A lock timeout or the environment being off: run the deploy again (GitHub → Actions → re-run the failed job).
- The migration is wrong: **never edit a merged migration file**. Fix it forward: a new migration with the next
  number that does what the broken one meant, through a normal pull request. Until then the old build keeps running.
- See which migrations a database has **[not run]** (through the tunnel `migrate-remote.sh` opens, as migrator):
  `SELECT name, applied_at FROM schema_migrations ORDER BY name DESC LIMIT 5;`

## The migration applied, and now something is broken

**What it means.** The new schema broke the running build (it was not really expand-only), or the new build is
wrong.

**What to do.**
1. Roll back the **release** ([Deploy and rollback](deploy-and-rollback.md)). Migrations are not undone by a
   rollback, so this only helps if the old build works with the new schema. `/api/health/ready` stays ok after the
   rollback: it checks only that every migration the running build knows is applied and unchanged, and a newer one
   it does not know is not counted.
2. If the old build fails too: fix forward with a new migration (a developer, through a pull request and staging),
   or, if data was damaged, restore to a new instance from **before** the migration ([Restore](restore.md)) and
   copy back what is needed. Never restore over the live database.

**Escalate** to the developer who wrote the migration and the owner before anything touches production data.

## Prevention

- Every migration runs first on staging (and in CI on an empty database, and in every integration test).
- A migration that rewrites a big table, or adds an index on one, takes locks: schedule its deploy after 4:30 pm.
- `CREATE INDEX CONCURRENTLY` cannot run inside the migration's transaction; ask before relying on it.
