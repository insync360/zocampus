// Integration-test database helpers. Each test file gets its own throwaway schemas in the Docker test database
// (TEST_DATABASE_URL), runs the real migrations into them, and drops them at the end, so files can run in parallel
// and leave nothing behind.
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { loadConfig } from '../../config'
import { readMigrationFiles } from '../../db/migration-files'
import { migrate, parseMigrations } from '../../db/migrator'
import { installJobs } from '../../db/jobs-schema'
import { credentialFromUrl, setLocalRolePasswords, type RoleCredential } from '../../db/roles'
import { createRuntime, type Runtime } from '../../runtime'
import { fixedClock, type FixedClock } from '../../lib/clock'
import { createLogger } from '../../lib/logger'
import { captureLogs, recordingReporter, TEST_NOW } from '../helpers'

/** The migration connection (a superuser locally and in CI). */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://school_os:school_os_dev@localhost:5432/school_os_test'

/** The roles the app really runs as. Their local passwords are set from these URLs by createTestSchema. */
export const TEST_APP_DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? withRole(TEST_DATABASE_URL, 'app_user')
export const TEST_PLATFORM_DATABASE_URL =
  process.env.TEST_PLATFORM_DATABASE_URL ?? withRole(TEST_DATABASE_URL, 'platform_app')

/** The test database URL with another user, whose local password is "<user>_dev". */
function withRole(url: string, role: string): string {
  const parsed = new URL(url)
  parsed.username = role
  parsed.password = `${role}_dev`
  return parsed.toString()
}

export interface TestDatabase {
  schema: string
  jobsSchema: string
  /** A superuser pool whose search_path is the test schema (fixtures, assertions that must bypass RLS). */
  pool: pg.Pool
  /** app_user and platform_app pools on the test schema (only when migrated). */
  appPool: pg.Pool
  platformPool: pg.Pool
  drop(): Promise<void>
}

export async function createTestSchema({ migrated = true } = {}): Promise<TestDatabase> {
  const schema = `t_${randomBytes(6).toString('hex')}`
  const jobsSchema = `${schema}_jobs`
  const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 4, options: `-c search_path=${schema}` })
  if (migrated) {
    try {
      await migrate(pool, parseMigrations(readMigrationFiles()), () => {})
      const credentials = [TEST_APP_DATABASE_URL, TEST_PLATFORM_DATABASE_URL]
        .map(credentialFromUrl)
        .filter((c): c is RoleCredential => c !== undefined)
      await setLocalRolePasswords(admin, credentials, 'test')
      await installJobs({ admin, connectionString: TEST_DATABASE_URL, schema: jobsSchema })
    } catch (error) {
      // Leave nothing behind when setup fails (afterAll never sees this schema).
      await pool.end()
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await admin.query(`DROP SCHEMA IF EXISTS ${jobsSchema} CASCADE`)
      await admin.end()
      throw error
    }
  }
  const searchPath = { options: `-c search_path=${schema}` }
  const appPool = new pg.Pool({ connectionString: TEST_APP_DATABASE_URL, max: 4, ...searchPath })
  const platformPool = new pg.Pool({ connectionString: TEST_PLATFORM_DATABASE_URL, max: 2, ...searchPath })
  return {
    schema,
    jobsSchema,
    pool,
    appPool,
    platformPool,
    async drop() {
      await appPool.end()
      await platformPool.end()
      await pool.end()
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await admin.query(`DROP SCHEMA IF EXISTS ${jobsSchema} CASCADE`)
      await admin.end()
    },
  }
}

export interface TestRuntime extends Runtime {
  clock: FixedClock
  logs: Record<string, unknown>[]
  captured: ReturnType<typeof recordingReporter>['captured']
}

export interface TestRuntimeOptions {
  auth?: Parameters<typeof createRuntime>[0]['auth']
  /** More environment (e.g. VAPID keys; push still only reaches the log transport in tests). */
  env?: Record<string, string>
  /** Prompt 15: where the absent-alert job finds a register's absences. */
  absenceSource?: Parameters<typeof createRuntime>[0]['absenceSource']
}

export function createTestRuntime(db: TestDatabase, options: TestRuntimeOptions = {}): TestRuntime {
  const config = loadConfig({
    DATABASE_URL: TEST_APP_DATABASE_URL,
    PLATFORM_DATABASE_URL: TEST_PLATFORM_DATABASE_URL,
    NODE_ENV: 'test',
    RELEASE_SHA: 'test-sha',
    ...options.env,
  })
  const clock = fixedClock(TEST_NOW)
  const logs = captureLogs()
  const log = createLogger({ level: 'debug', release: config.releaseSha, destination: logs.destination })
  const { captured, reporter } = recordingReporter()
  const runtime = createRuntime({
    config,
    clock,
    log,
    reporter,
    searchPath: db.schema,
    jobsSchema: db.jobsSchema,
    // Fast password hashing by default: the production parameters cost ~100 ms a hash.
    auth: options.auth ?? { hasher: { params: { ln: 10, r: 8, p: 1 } } },
    absenceSource: options.absenceSource,
  })
  return { ...runtime, clock, logs: logs.lines, captured }
}
