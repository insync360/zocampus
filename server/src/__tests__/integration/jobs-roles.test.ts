// pg-boss under the role model: installed by the migrate step as migrator (installJobs), worked by the app as
// app_user with DML only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { APP_JOB_FUNCTIONS, installJobs } from '../../db/jobs-schema'
import { createDatabase, type Database } from '../../db/pool'
import { createPlatformDatabase, withSchool } from '../../db/school-scope'
import { seedId } from '../../db/seed/ids'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { createJobs, type RecurringJob } from '../../jobs'
import { createEnqueue, idsOnly, schoolJob } from '../../jobs/enqueue'
import { createLogger } from '../../lib/logger'
import { captureLogs } from '../helpers'
import { pgCode } from './leak/leak-checks'
import { createTestSchema, TEST_APP_DATABASE_URL, TEST_DATABASE_URL, type TestDatabase } from './test-db'

let db: TestDatabase
let appDb: Database
let schoolA: string
beforeAll(async () => {
  db = await createTestSchema() // migrations, role passwords and installJobs for the default schedules
  appDb = createDatabase(db.appPool)
  const platform = createPlatformDatabase(db.platformPool)
  schoolA = (await loadSchool(appDb, platform, syntheticSchool({ key: 'jobs-a', name: 'Jobs A', students: 2 })))
    .schoolId
}, 60_000)
afterAll(async () => {
  await db?.drop()
}, 30_000)

const log = createLogger({ level: 'silent', release: 'test', destination: captureLogs().destination })

async function asApp(text: string): Promise<string> {
  try {
    await db.appPool.query(text)
    return 'ok'
  } catch (error) {
    return pgCode(error)
  }
}

describe('pg-boss as app_user', () => {
  it('migrator owns the jobs schema and everything in it', async () => {
    const { rows } = await db.pool.query(
      `SELECT DISTINCT owner FROM (
         SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1
         UNION ALL SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relnamespace = $1::regnamespace
         UNION ALL SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE pronamespace = $1::regnamespace) o`,
      [db.jobsSchema],
    )
    expect(rows).toEqual([{ owner: 'migrator' }])
  })

  it('starts pg-boss as app_user and works a school job enqueued through enqueue(), on a queue added later', async () => {
    // A queue added later: the migrate step creates it (pg-boss may add tables or partitions for it); the default
    // privileges must cover whatever it creates.
    const probe = { name: 'roles-probe', cron: '0 0 * * *' }
    await installJobs({ admin: db.pool, connectionString: TEST_DATABASE_URL, schema: db.jobsSchema, jobs: [probe] })
    const queues = { 'roles-probe': idsOnly({ studentId: z.uuid() }) }
    const payload = schoolJob(queues['roles-probe'])

    const worked: unknown[] = []
    let resolveWorked: () => void = () => {}
    const done = new Promise<void>((resolve) => (resolveWorked = resolve))
    // No recurring jobs: this test works the probe queue itself, to see the job's data.
    const jobs: RecurringJob[] = []
    const app = createJobs({ connectionString: TEST_APP_DATABASE_URL, log, jobs, schema: db.jobsSchema })
    try {
      await app.start()
      const boss = app.boss()!
      const who = await boss.getDb().executeSql('SELECT current_user AS who')
      expect(who.rows[0].who).toBe('app_user')
      await boss.work(probe.name, async ([job]) => {
        worked.push(payload.parse(job!.data))
        resolveWorked()
      })
      const enqueue = createEnqueue(queues, () => app.boss())
      const studentId = seedId('jobs-a', 'student:stu-1')

      // The school comes from the scope; the job row is written in the scope's transaction, as app_user.
      await withSchool(appDb, schoolA, (scope) => enqueue(scope, 'roles-probe', { studentId }))
      await Promise.race([
        done,
        new Promise((_, reject) => setTimeout(() => reject(new Error('job not worked')), 15_000)),
      ])
      expect(worked).toEqual([{ studentId, schoolId: schoolA }])

      // Rolled back with the write that enqueued it.
      const rollback = new Error('rollback')
      await withSchool(appDb, schoolA, async (scope) => {
        await enqueue(scope, 'roles-probe', { studentId })
        throw rollback
      }).catch((error: unknown) => expect(error).toBe(rollback))
      const { rows } = await db.pool.query(`SELECT count(*)::int AS n FROM ${db.jobsSchema}.job WHERE name = $1`, [
        probe.name,
      ])
      expect(rows[0].n).toBe(1)

      // Ids only: anything else is refused before it reaches the queue.
      await expect(
        withSchool(appDb, schoolA, (scope) =>
          enqueue(scope, 'roles-probe', { studentId, name: 'Rahul Sharma' } as unknown as { studentId: string }),
        ),
      ).rejects.toThrow(/Unrecognized key/)
      await expect(
        withSchool(appDb, schoolA, (scope) => enqueue(scope, 'roles-probe', { studentId: 'not-an-id' })),
      ).rejects.toThrow()

      // Send options are an allowlist; a singleton key must be an id.
      await expect(
        withSchool(appDb, schoolA, (scope) =>
          enqueue(scope, 'roles-probe', { studentId }, { singletonKey: 'Rahul Sharma' }),
        ),
      ).rejects.toThrow()
      await expect(
        withSchool(appDb, schoolA, (scope) =>
          enqueue(scope, 'roles-probe', { studentId }, { priority: 9 } as unknown as { retryLimit: number }),
        ),
      ).rejects.toThrow(/Unrecognized key/)

      // Queue management is the migrate step's: app_user can't delete a queue or create one with its own table.
      await expect(boss.deleteQueue(probe.name)).rejects.toThrow(/permission denied/)
      // A partitioned queue needs CREATE TABLE, which app_user doesn't have.
      await expect(boss.createQueue('sneaky-queue', { partition: true })).rejects.toThrow(/permission denied/)
    } finally {
      await app.stop()
    }
  }, 30_000)

  it("app_user can't write what pg-boss runs as migrator (bam commands, the version, queue structure)", async () => {
    const s = db.jobsSchema
    expect(
      await asApp(
        `INSERT INTO ${s}.bam (name, version, table_name, command) VALUES ('x', 1, 'job_common', 'SELECT 1')`,
      ),
    ).toBe('42501')
    expect(await asApp(`UPDATE ${s}.bam SET command = 'SELECT 1'`)).toBe('42501')
    expect(await asApp(`DELETE FROM ${s}.bam`)).toBe('42501')
    expect(await asApp(`UPDATE ${s}.version SET version = 1`)).toBe('42501')
    expect(await asApp(`DELETE FROM ${s}.version`)).toBe('42501')
    expect(await asApp(`INSERT INTO ${s}.version (version) VALUES (1)`)).toBe('42501')
    expect(await asApp(`UPDATE ${s}.queue SET table_name = 'job_common'`)).toBe('42501')
    expect(await asApp(`DELETE FROM ${s}.queue`)).toBe('42501')
    // What the running app does need still works.
    expect(await asApp(`SELECT count(*) FROM ${s}.bam`)).toBe('ok')
    expect(await asApp(`UPDATE ${s}.version SET cron_on = cron_on`)).toBe('ok')
    expect(await asApp(`UPDATE ${s}.queue SET monitor_on = monitor_on`)).toBe('ok')
  })

  it('refuses to run pg-boss as migrator when a background migration was planted, without running it', async () => {
    const s = db.jobsSchema
    // Planted by someone who could once write bam (an earlier build gave app_user that).
    await db.pool.query(
      `INSERT INTO ${s}.bam (name, version, table_name, command)
       VALUES ('planted', 1, 'job_common', 'ALTER TABLE ${db.schema}.students NO FORCE ROW LEVEL SECURITY')`,
    )
    try {
      await expect(
        installJobs({ admin: db.pool, connectionString: TEST_DATABASE_URL, schema: s, jobs: [] }),
      ).rejects.toThrow(/unfinished pg-boss background migration/)
      const { rows } = await db.pool.query(
        `SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = $1::text::regclass`,
        [`${db.schema}.students`],
      )
      expect(rows[0].forced).toBe(true)
      const { rows: bam } = await db.pool.query(`SELECT status FROM ${s}.bam WHERE name = 'planted'`)
      expect(bam).toEqual([{ status: 'pending' }])
    } finally {
      await db.pool.query(`DELETE FROM ${s}.bam WHERE name = 'planted'`)
    }
  }, 30_000)

  it('refuses a queue whose table name pg-boss would not generate', async () => {
    const s = db.jobsSchema
    await db.pool.query(
      `INSERT INTO ${s}.queue (name, policy, retry_limit, retry_delay, retry_backoff, expire_seconds, retention_seconds,
         deletion_seconds, partition, table_name, created_on, updated_on)
       SELECT 'odd-queue', policy, retry_limit, retry_delay, retry_backoff, expire_seconds, retention_seconds,
         deletion_seconds, false, 'job_common_i1; DROP TABLE x', now(), now()
       FROM ${s}.queue LIMIT 1`,
    )
    try {
      await expect(
        installJobs({ admin: db.pool, connectionString: TEST_DATABASE_URL, schema: s, jobs: [] }),
      ).rejects.toThrow(/table_name pg-boss doesn't generate.*odd-queue/)
    } finally {
      await db.pool.query(`DELETE FROM ${s}.queue WHERE name = 'odd-queue'`)
    }
  }, 30_000)

  it('a failed migrate still leaves new pg-boss functions closed to PUBLIC and app_user', async () => {
    const s = db.jobsSchema
    // As a pg-boss upgrade would: a new function, executable by PUBLIC by default.
    await db.pool.query(
      `SET ROLE migrator; CREATE FUNCTION ${s}.new_ddl_helper() RETURNS int LANGUAGE sql AS 'SELECT 1'; RESET ROLE`,
    )
    const failing = async () => {
      throw new Error('migrate blew up')
    }
    await expect(
      installJobs({ admin: db.pool, connectionString: TEST_DATABASE_URL, schema: s, jobs: [], migrate: failing }),
    ).rejects.toThrow('migrate blew up')
    const { rows } = await db.pool.query(
      `SELECT has_function_privilege('app_user', $1, 'EXECUTE') AS app,
              has_function_privilege('public', $1, 'EXECUTE') AS public`,
      [`${s}.new_ddl_helper()`],
    )
    expect(rows[0]).toEqual({ app: false, public: false })
  }, 30_000)

  it('app_user may execute only the pg-boss functions the app calls', async () => {
    const { rows } = await db.pool.query(
      `SELECT p.proname, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app
         FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace ORDER BY 1`,
      [db.jobsSchema],
    )
    const callable = rows.filter((r) => r.app).map((r) => r.proname)
    expect(callable).toEqual([...APP_JOB_FUNCTIONS])
    expect(rows.map((r) => r.proname)).toEqual(expect.arrayContaining(['create_queue', 'delete_queue']))
    expect(await asApp(`SELECT ${db.jobsSchema}.delete_queue('roles-probe')`)).toBe('42501')
  })

  it('app_user cannot run DDL in the jobs schema', async () => {
    const s = db.jobsSchema
    expect(await asApp(`CREATE TABLE ${s}.sneaky (id int)`)).toBe('42501')
    expect(await asApp(`ALTER TABLE ${s}.job ADD COLUMN sneaky int`)).toBe('42501')
    expect(await asApp(`DROP TABLE ${s}.version`)).toBe('42501')
    expect(await asApp(`CREATE FUNCTION ${s}.sneaky() RETURNS int LANGUAGE sql AS 'SELECT 1'`)).toBe('42501')
    expect(await asApp(`SELECT count(*) FROM ${s}.job`)).toBe('ok')
  })
})
