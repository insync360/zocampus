// `npm run db:migrate` (dev database) and `npm run db:migrate:test` (test database).
// In a release archive the same code runs as `node dist/migrate.js`, with the migrations embedded in the bundle.
//
// Run it as the migration user (MIGRATION_DATABASE_URL; TEST_DATABASE_URL with --test): a superuser locally, the RDS
// master user or migrator on AWS. It applies the SQL migrations, then creates or upgrades pg-boss's schema, queues
// and schedules as migrator (src/db/jobs-schema.ts), and, with NODE_ENV=development or test only, gives the local
// roles their passwords from the connection URLs (on RDS they use IAM auth instead).
// Until the infrastructure follow-up sets MIGRATION_DATABASE_URL on AWS it falls back to DATABASE_URL, with a warning.
import { createPool } from './pool'
import { installJobs } from './jobs-schema'
import { readMigrationFiles } from './migration-files'
import { migrate, parseMigrations } from './migrator'
import { credentialFromUrl, setLocalRolePasswords, type RoleCredential } from './roles'
import { createLogger } from '../lib/logger'
import { JOB_SCHEDULES } from '../jobs'

async function main() {
  const useTest = process.argv.includes('--test')
  const log = createLogger({ level: 'info', release: process.env.RELEASE_SHA || 'dev' })
  const env = (name: string) => process.env[name] || undefined

  let variable = useTest ? 'TEST_DATABASE_URL' : 'MIGRATION_DATABASE_URL'
  let connectionString = env(variable)
  if (!connectionString && !useTest && env('DATABASE_URL')) {
    log.warn('MIGRATION_DATABASE_URL is not set; migrating with DATABASE_URL')
    variable = 'DATABASE_URL'
    connectionString = env('DATABASE_URL')
  }
  if (!connectionString) {
    console.error(`${variable} is not set (copy .env.example to .env for local development).`)
    process.exit(1)
  }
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

    // pg-boss's schema, queues and schedules, as migrator, so the app's database user needs no DDL rights.
    await installJobs({ admin: pool, connectionString })
    log.info({ queues: Object.values(JOB_SCHEDULES).map((j) => j.name) }, 'job queue schema and queues are up to date')

    // Only when NODE_ENV says development or test explicitly (the local .env and CI do); never by default.
    const nodeEnv = env('NODE_ENV')
    if (nodeEnv === 'development' || nodeEnv === 'test') {
      const urls = useTest
        ? [env('TEST_APP_DATABASE_URL'), env('TEST_PLATFORM_DATABASE_URL')]
        : [env('DATABASE_URL'), env('PLATFORM_DATABASE_URL')]
      const credentials = urls
        .map((url) => (url ? credentialFromUrl(url) : undefined))
        .filter((c): c is RoleCredential => c !== undefined)
      const roles = await setLocalRolePasswords(pool, credentials, nodeEnv)
      if (roles.length) log.info({ roles }, 'local role passwords set from the connection URLs')
    }
  } catch (error) {
    log.error({ err: error }, 'migration failed')
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

void main()
