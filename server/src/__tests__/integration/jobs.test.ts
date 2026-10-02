// pg-boss wiring: the migrate step owns pg-boss's schema and queues; the app only works them.
import { createServer, type AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createJobs, JOB_SCHEDULES, migrateJobs, type RecurringJob } from '../../jobs'
import { createLogger } from '../../lib/logger'
import { captureLogs } from '../helpers'
import { createTestSchema, TEST_DATABASE_URL, type TestDatabase } from './test-db'

let db: TestDatabase
beforeAll(async () => {
  db = await createTestSchema({ migrated: false })
})
afterAll(async () => {
  await db?.drop()
})

const log = createLogger({ level: 'silent', release: 'test', destination: captureLogs().destination })
const jobs: RecurringJob[] = [{ ...JOB_SCHEDULES.idempotencyCleanup, run: async () => ({ ok: true }) }]

describe('pg-boss in the app', () => {
  it('does not create its own schema: start fails until the migrate step has run, then works', async () => {
    const app = createJobs({ connectionString: TEST_DATABASE_URL, log, jobs, schema: db.jobsSchema })
    await expect(app.start()).rejects.toThrow()
    expect(app.isRunning()).toBe(false)
    const { rows } = await db.pool.query(`SELECT 1 FROM pg_namespace WHERE nspname = $1`, [db.jobsSchema])
    expect(rows).toHaveLength(0)

    await migrateJobs({ connectionString: TEST_DATABASE_URL, jobs, schema: db.jobsSchema })
    await migrateJobs({ connectionString: TEST_DATABASE_URL, jobs, schema: db.jobsSchema }) // re-runnable
    await app.start()
    expect(app.isRunning()).toBe(true)
    const schedules = await app.boss()!.getSchedules()
    expect(schedules.map((s) => [s.name, s.cron, s.timezone])).toEqual([
      ['idempotency-cleanup', '0 * * * *', 'Asia/Kolkata'],
    ])
    await app.stop()
    expect(app.isRunning()).toBe(false)

    // A build with a job whose queue the migrate step hasn't created yet doesn't start (and so reports not ready).
    const newer = createJobs({
      connectionString: TEST_DATABASE_URL,
      log,
      jobs: [...jobs, { name: 'not-migrated-yet', cron: '0 0 * * *', run: async () => {} }],
      schema: db.jobsSchema,
    })
    await expect(newer.start()).rejects.toThrow(/job queues missing \(run the migrate step\): not-migrated-yet/)
    expect(newer.isRunning()).toBe(false)
  }, 30_000)

  it('stop() does not wait on a start stuck on an unresponsive database', async () => {
    // A server that accepts connections and never answers: the start hangs until pg-boss's 2 s connection timeout.
    const silent = createServer(() => {})
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    const { port } = silent.address() as AddressInfo
    const app = createJobs({
      connectionString: `postgres://nobody@127.0.0.1:${port}/nothing`,
      log,
      jobs,
      schema: db.jobsSchema,
      startWaitMs: 200,
    })
    let settled = false
    const started = app.start().then(
      () => (settled = true),
      () => (settled = true),
    )
    const before = performance.now()
    await app.stop()
    expect(settled).toBe(false) // stop() returned while the start was still pending
    expect(performance.now() - before).toBeLessThan(1_500)
    await started
    expect(app.isRunning()).toBe(false)
    silent.close()
  }, 10_000)
})
