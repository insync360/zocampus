// Regression (staging bootstrap, 3 Oct 2026): the first migration ran as the RDS master user, the SQL migrations
// applied, then the pg-boss install failed with 28P01/28000. Migration 0002 makes the master a member of migrator,
// which is a member of rds_iam, and RDS honours nested rds_iam membership: once 0002 commits, the master can no longer
// sign in with its password. The migrate step's own connection stays signed in, but pg-boss opened a pool of its own
// and signed in again. Here the "credential" works for the first sign-in only, as on RDS: the whole migrate step
// (SQL migrations, then installJobs) must run on that one sign-in.
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DbConnection } from '../../db/connection'
import { installJobs } from '../../db/jobs-schema'
import type { JobSchedule } from '../../jobs'
import { createTestSchema, TEST_DATABASE_URL, type TestDatabase } from './test-db'

let db: TestDatabase
beforeAll(async () => {
  db = await createTestSchema() // the roles exist (migrator, app_user)
}, 30_000)
afterAll(() => db?.drop(), 30_000)

describe('installJobs signs in once', () => {
  it('installs pg-boss on the migrate connection when no further sign-in is possible', async () => {
    const url = new URL(TEST_DATABASE_URL)
    const real = decodeURIComponent(url.password)
    let signIns = 0
    // A password that is accepted once: every later sign-in is rejected (28P01), like the master after 0002 on RDS.
    const connection = {
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: decodeURIComponent(url.username),
      password: async () => (signIns++ === 0 ? real : 'no-longer-valid'),
    }
    const admin = new pg.Pool({ ...connection, max: 1, idleTimeoutMillis: 0 })
    const schema = `${db.jobsSchema}_once`
    const jobs: JobSchedule[] = [{ name: 'single-signin-probe', cron: '0 0 1 1 *' }]
    try {
      // `connection` is what the migrate CLI used to pass for pg-boss's own pool (now ignored).
      await installJobs({ admin, connection: connection as unknown as DbConnection, schema, jobs })
      expect(signIns).toBe(1)
      const { rows } = await db.pool.query<{ name: string; owner: string }>(
        `SELECT q.name, pg_get_userbyid(c.relowner) AS owner
           FROM ${schema}.queue q, pg_class c
          WHERE q.name = 'single-signin-probe' AND c.oid = '${schema}.job'::regclass`,
      )
      expect(rows).toEqual([{ name: 'single-signin-probe', owner: 'migrator' }])
    } finally {
      await admin.end()
      await db.pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    }
  }, 60_000)
})
