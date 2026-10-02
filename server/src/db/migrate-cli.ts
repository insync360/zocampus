// `npm run db:migrate` (dev database, DATABASE_URL) and `npm run db:migrate:test` (TEST_DATABASE_URL).
// In a release archive the same code runs as `node dist/migrate.js`, with the migrations embedded in the bundle.
// Run it as the migration role: it applies the SQL migrations, then creates or upgrades pg-boss's schema and queues.
import { createPool } from './pool'
import { readMigrationFiles } from './migration-files'
import { migrate, parseMigrations } from './migrator'
import { createLogger } from '../lib/logger'
import { JOB_SCHEDULES, migrateJobs } from '../jobs'

async function main() {
  const useTest = process.argv.includes('--test')
  const variable = useTest ? 'TEST_DATABASE_URL' : 'DATABASE_URL'
  const connectionString = process.env[variable]
  if (!connectionString) {
    console.error(`${variable} is not set (copy .env.example to .env for local development).`)
    process.exit(1)
  }
  const log = createLogger({ level: 'info', release: process.env.RELEASE_SHA || 'dev' })
  const pool = createPool({
    connectionString,
    log,
    max: 1,
    applicationName: 'school-os-migrate',
    statementTimeoutMs: 0,
  })
  try {
    const migrations = parseMigrations(readMigrationFiles())
    const result = await migrate(pool, migrations, (message) => log.info(message))
    log.info(
      { database: variable, applied: result.applied, known: migrations.length },
      result.applied.length ? `applied ${result.applied.length} migration(s)` : 'database is up to date',
    )
    // pg-boss's schema, queues and schedules, so the app's database user needs no DDL rights.
    await migrateJobs({ connectionString, jobs: Object.values(JOB_SCHEDULES) })
    log.info({ queues: Object.values(JOB_SCHEDULES).map((j) => j.name) }, 'job queue schema and queues are up to date')
  } catch (error) {
    log.error({ err: error }, 'migration failed')
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

void main()
