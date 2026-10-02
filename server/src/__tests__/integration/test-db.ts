// Integration-test database helpers. Each test file gets its own throwaway schemas in the Docker test database
// (TEST_DATABASE_URL), runs the real migrations into them, and drops them at the end, so files can run in parallel
// and leave nothing behind.
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { loadConfig } from '../../config'
import { readMigrationFiles } from '../../db/migration-files'
import { migrate, parseMigrations } from '../../db/migrator'
import { JOB_SCHEDULES, migrateJobs } from '../../jobs'
import { createRuntime, type Runtime } from '../../runtime'
import { fixedClock, type FixedClock } from '../../lib/clock'
import { createLogger } from '../../lib/logger'
import { captureLogs, recordingReporter, TEST_NOW } from '../helpers'

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://school_os:school_os_dev@localhost:5432/school_os_test'

export interface TestDatabase {
  schema: string
  jobsSchema: string
  /** A pool whose search_path is the test schema. */
  pool: pg.Pool
  drop(): Promise<void>
}

export async function createTestSchema({ migrated = true } = {}): Promise<TestDatabase> {
  const schema = `t_${randomBytes(6).toString('hex')}`
  const jobsSchema = `${schema}_jobs`
  const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 4, options: `-c search_path=${schema}` })
  if (migrated) {
    await migrate(pool, parseMigrations(readMigrationFiles()), () => {})
    await migrateJobs({ connectionString: TEST_DATABASE_URL, jobs: Object.values(JOB_SCHEDULES), schema: jobsSchema })
  }
  return {
    schema,
    jobsSchema,
    pool,
    async drop() {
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

export function createTestRuntime(db: TestDatabase): TestRuntime {
  const config = loadConfig({ DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'test', RELEASE_SHA: 'test-sha' })
  const clock = fixedClock(TEST_NOW)
  const logs = captureLogs()
  const log = createLogger({ level: 'debug', release: config.releaseSha, destination: logs.destination })
  const { captured, reporter } = recordingReporter()
  const runtime = createRuntime({ config, clock, log, reporter, searchPath: db.schema, jobsSchema: db.jobsSchema })
  return { ...runtime, clock, logs: logs.lines, captured }
}
