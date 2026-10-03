// `npm run db:migrate` (dev database) and `npm run db:migrate:test` (test database).
// In a release archive the same code runs as `node dist/migrate.js`, with the migrations embedded in the bundle.
//
// Run it as the migration user (src/db/migration-settings.ts): a superuser locally (MIGRATION_DATABASE_URL); on AWS
// the RDS master user the first time (it creates the roles) and migrator with an IAM token afterwards, both through
// scripts/deploy/migrate-remote.sh, which hands this process a ready-made password or token and no AWS credentials. It applies the SQL migrations, then creates or upgrades pg-boss's schema, queues
// and schedules as migrator (src/db/jobs-schema.ts), and, with NODE_ENV=development or test only, gives the local
// roles their passwords from the connection URLs (on RDS they use IAM auth instead).
import { dbConnection, describeDb, isAuthFailureInChain, type DbConnection } from './connection'
import { createPool, MIGRATE_CONNECT_TIMEOUT_MS } from './pool'
import { installJobs } from './jobs-schema'
import { readMigrationFiles } from './migration-files'
import { migrate, parseMigrations } from './migrator'
import { migrationSettings, type MigrationSettings } from './migration-settings'
import { credentialFromUrl, setLocalRolePasswords, type RoleCredential } from './roles'
import { createLogger } from '../lib/logger'
import { JOB_SCHEDULES, ON_DEMAND_QUEUES } from '../jobs'

async function main() {
  const useTest = process.argv.includes('--test')
  const log = createLogger({ level: 'info', release: process.env.RELEASE_SHA || 'dev' })
  const env = (name: string) => process.env[name] || undefined

  let resolved: MigrationSettings
  let connection: DbConnection
  try {
    resolved = migrationSettings(process.env, useTest)
    // Reads the CA bundle (and sets up IAM tokens) now, so a bad path fails here with a clear message.
    connection = dbConnection(resolved.settings)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
  if (resolved.warning) log.warn(resolved.warning)
  log.info({ database: describeDb(resolved.settings), source: resolved.source }, 'migrating')
  const pool = createPool({
    connection,
    log,
    max: 1,
    applicationName: 'school-os-migrate',
    statementTimeoutMs: 0,
    // Through an SSM tunnel from outside AWS, with TLS and sign-in: allow more than the API's 2 s.
    connectionTimeoutMs: MIGRATE_CONNECT_TIMEOUT_MS,
  })
  try {
    const migrations = parseMigrations(readMigrationFiles())
    const result = await migrate(pool, migrations, (message) => log.info(message))
    log.info(
      { source: resolved.source, applied: result.applied, known: migrations.length },
      result.applied.length ? `applied ${result.applied.length} migration(s)` : 'database is up to date',
    )

    // pg-boss's schema, queues and schedules, as migrator, so the app's database user needs no DDL rights.
    // On the migrate pool's own connection (one sign-in for the whole step).
    await installJobs({ admin: pool })
    log.info(
      { queues: [...Object.values(JOB_SCHEDULES).map((j) => j.name), ...ON_DEMAND_QUEUES] },
      'job queue schema and queues are up to date',
    )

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
    if (isAuthFailureInChain(error)) {
      log.error(
        { user: describeDb(resolved.settings).user },
        'the database rejected the sign-in (28P01/28000). Check: IAM database authentication is on and applied ' +
          '(no pending modification); the role exists and is a member of rds_iam (the first migration, --as master, ' +
          'creates it); the caller may rds-db:connect as this user on this instance (DbiResourceId); the token was ' +
          'minted for DB_HOST and DB_PORT exactly, less than 15 minutes ago, with the right region.',
      )
    }
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

void main()
