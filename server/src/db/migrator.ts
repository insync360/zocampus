// Forward-only SQL migrations. Files in server/db/migrations are named NNNN_name.sql and applied in order, each in
// its own transaction, and recorded in schema_migrations with a checksum. An applied migration whose file has since
// changed stops the run: merged migrations are never edited (add a new one instead).
//
// A Postgres advisory lock makes concurrent runs (two deploys, or a deploy and a developer) wait for each other. The
// lock is per schema, (LOCK_CLASS, hashtext(current_schema())): the deployed database has one schema, so every run
// still queues behind the others, while the integration tests, which migrate a throwaway schema per file, no longer
// wait for each other (they did, and under load a test waiting its turn ran past Vitest's timeout).
// Note for later prompts: statements that can't run inside a transaction (CREATE INDEX CONCURRENTLY) need their own
// handling here before they are used.
import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import type { MigrationFile } from './migration-files'

export interface Migration {
  name: string
  sql: string
  checksum: string
}

export interface AppliedMigration {
  name: string
  checksum: string
}

// A statement that starts or ends a transaction, at the start of a line.
const TRANSACTION_CONTROL = /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\s*;/im
const FILENAME = /^(\d{4})_[a-z0-9_]+\.sql$/
// An arbitrary constant shared by every migration run ("school-os migrations"); the second key is the schema.
const LOCK_CLASS = 734_029_110
const LOCK_SQL = (fn: string) => `SELECT ${fn}($1, hashtext(current_schema()))`

export function parseMigrations(files: MigrationFile[]): Migration[] {
  const seen = new Map<string, string>()
  return [...files]
    .sort((a, b) => a.filename.localeCompare(b.filename))
    .map(({ filename, sql }) => {
      const match = FILENAME.exec(filename)
      if (!match) throw new Error(`Migration file "${filename}" must be named NNNN_name.sql (lowercase)`)
      const number = match[1]!
      const clash = seen.get(number)
      if (clash) throw new Error(`Migrations "${clash}" and "${filename}" share the number ${number}`)
      seen.set(number, filename)
      const normalised = sql.replace(/\r\n/g, '\n')
      if (TRANSACTION_CONTROL.test(normalised)) {
        throw new Error(
          `Migration "${filename}" must not contain BEGIN/COMMIT/ROLLBACK: each file runs in a transaction`,
        )
      }
      return {
        name: filename.slice(0, -'.sql'.length),
        sql: normalised,
        checksum: createHash('sha256').update(normalised).digest('hex'),
      }
    })
}

export interface MigrationStatus {
  /** In this build, not yet applied. */
  pending: string[]
  /** Applied, but the file now differs from what was applied. */
  changed: string[]
  /** Applied, but not in this build (the database is ahead, e.g. after a rollback). Expand-only makes this safe. */
  unknown: string[]
}

export function compareMigrations(known: Migration[], applied: AppliedMigration[]): MigrationStatus {
  const appliedByName = new Map(applied.map((m) => [m.name, m.checksum]))
  const knownNames = new Set(known.map((m) => m.name))
  return {
    pending: known.filter((m) => !appliedByName.has(m.name)).map((m) => m.name),
    changed: known
      .filter((m) => appliedByName.has(m.name) && appliedByName.get(m.name) !== m.checksum)
      .map((m) => m.name),
    unknown: applied.filter((m) => !knownNames.has(m.name)).map((m) => m.name),
  }
}

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`

/** The migrations recorded in the database; empty if schema_migrations doesn't exist yet. */
export async function appliedMigrations(pool: Pool): Promise<AppliedMigration[]> {
  const { rows } = await pool.query<{ exists: boolean }>(
    `SELECT to_regclass('schema_migrations') IS NOT NULL AS exists`,
  )
  if (!rows[0]?.exists) return []
  const result = await pool.query<AppliedMigration>('SELECT name, checksum FROM schema_migrations ORDER BY name')
  return result.rows
}

export interface MigrateResult {
  applied: string[]
  unknown: string[]
}

export async function migrate(
  pool: Pool,
  migrations: Migration[],
  log: (message: string) => void,
): Promise<MigrateResult> {
  const client = await pool.connect()
  let failure: unknown
  try {
    // Wait at most 2 minutes for another run to finish, instead of hanging a deploy forever.
    await client.query(`SET lock_timeout = '2min'`)
    await client.query(LOCK_SQL('pg_advisory_lock'), [LOCK_CLASS])
    // That wait could be long; each migration's own statements must not queue behind traffic for minutes.
    await client.query(`SET lock_timeout = '5s'`)
    try {
      await client.query(CREATE_TABLE)
      const { rows } = await client.query<AppliedMigration>('SELECT name, checksum FROM schema_migrations')
      const status = compareMigrations(migrations, rows)
      if (status.changed.length) {
        throw new Error(
          `Applied migrations were edited afterwards: ${status.changed.join(', ')}. ` +
            'Never edit a merged migration; restore the file and add a new migration instead.',
        )
      }
      if (status.unknown.length) {
        log(`The database has migrations this build doesn't know: ${status.unknown.join(', ')} (left as they are)`)
      }
      const pending = new Set(status.pending)
      const applied: string[] = []
      for (const migration of migrations.filter((m) => pending.has(m.name))) {
        await client.query('BEGIN')
        try {
          await client.query(migration.sql)
          await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
            migration.name,
            migration.checksum,
          ])
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {}) // the connection may be gone; the error below matters
          throw new Error(`Migration ${migration.name} failed and was rolled back: ${(error as Error).message}`, {
            cause: error,
          })
        }
        log(`applied ${migration.name}`)
        applied.push(migration.name)
      }
      return { applied, unknown: status.unknown }
    } finally {
      // If the connection died, the lock went with it; don't hide the real error behind this one.
      await client.query(LOCK_SQL('pg_advisory_unlock'), [LOCK_CLASS]).catch(() => {})
    }
  } catch (error) {
    failure = error
    throw error
  } finally {
    // A client that failed mid-migration is destroyed rather than returned to the pool.
    client.release(failure instanceof Error ? failure : undefined)
  }
}
