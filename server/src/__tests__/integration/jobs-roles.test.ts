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

      // Queue management is the migrate step's: app_user can't delete a queue or create one with its own table.
      await expect(boss.deleteQueue(probe.name)).rejects.toThrow(/permission denied/)
      // A partitioned queue needs CREATE TABLE, which app_user doesn't have.
      await expect(boss.createQueue('sneaky-queue', { partition: true })).rejects.toThrow(/permission denied/)
    } finally {
      await app.stop()
    }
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
