// pg-boss under the role model: installed by the migrate step as migrator (installJobs), worked by the app as
// app_user with DML only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installJobs } from '../../db/jobs-schema'
import { createJobs, type RecurringJob } from '../../jobs'
import { createLogger } from '../../lib/logger'
import { captureLogs } from '../helpers'
import { pgCode } from './leak/leak-checks'
import { createTestSchema, TEST_APP_DATABASE_URL, TEST_DATABASE_URL, type TestDatabase } from './test-db'

let db: TestDatabase
beforeAll(async () => {
  db = await createTestSchema() // migrations, role passwords and installJobs for the default schedules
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

  it('starts pg-boss, enqueues and works a job, including on a queue added by a later migrate', async () => {
    // A queue added later: the migrate step creates it (and pg-boss may add tables or partitions); the default
    // privileges must cover whatever it creates.
    const extra = { name: 'roles-probe', cron: '0 0 * * *' }
    await installJobs({ admin: db.pool, connectionString: TEST_DATABASE_URL, schema: db.jobsSchema, jobs: [extra] })

    const done: unknown[] = []
    let resolveDone: () => void = () => {}
    const worked = new Promise<void>((resolve) => (resolveDone = resolve))
    const jobs: RecurringJob[] = [
      {
        ...extra,
        run: async () => {
          done.push('ran')
          resolveDone()
          return { ok: true }
        },
      },
    ]
    const app = createJobs({ connectionString: TEST_APP_DATABASE_URL, log, jobs, schema: db.jobsSchema })
    try {
      await app.start()
      expect(app.isRunning()).toBe(true)
      const who = await app.boss()!.getDb().executeSql('SELECT current_user AS who')
      expect(who.rows[0].who).toBe('app_user')
      const id = await app.boss()!.send(extra.name, { hello: 'world' })
      expect(id).toBeTruthy()
      await Promise.race([
        worked,
        new Promise((_, reject) => setTimeout(() => reject(new Error('job not worked')), 15_000)),
      ])
      expect(done).toEqual(['ran'])
    } finally {
      await app.stop()
    }
  }, 30_000)

  it('app_user cannot run DDL in the jobs schema', async () => {
    const s = db.jobsSchema
    expect(await asApp(`CREATE TABLE ${s}.sneaky (id int)`)).toBe('42501')
    expect(await asApp(`ALTER TABLE ${s}.job ADD COLUMN sneaky int`)).toBe('42501')
    expect(await asApp(`DROP TABLE ${s}.version`)).toBe('42501')
    expect(await asApp(`CREATE FUNCTION ${s}.sneaky() RETURNS int LANGUAGE sql AS 'SELECT 1'`)).toBe('42501')
    expect(await asApp(`SELECT count(*) FROM ${s}.job`)).toBe('ok')
  })
})
