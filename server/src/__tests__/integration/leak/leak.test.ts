// THE LEAK SUITE. Two synthetic schools are loaded through the real seed path (withPlatform, then withSchool as
// app_user). As school A, the suite tries to read and write school B's rows in every table that has a school_id
// column, found from information_schema, so tables added later are covered automatically.
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from '../../../db/pool'
import { createPlatformDatabase, withPlatform, withSchool } from '../../../db/school-scope'
import { loadSchool } from '../../../db/seed/load'
import { syntheticSchool } from '../../../db/seed/synthetic'
import { createTestSchema, TEST_APP_DATABASE_URL, type TestDatabase } from '../test-db'
import {
  crossSchoolLeaks,
  jobCodeTableWrites,
  noSchoolLeaks,
  pgCode,
  policyGaps,
  NOT_SCHOOL_TABLES,
  rlsBypasses,
  schoolTables,
  type LeakContext,
} from './leak-checks'

// Every school table this build creates. The suite discovers tables by itself; this list only makes sure discovery
// works (a broken query that found nothing would otherwise pass everything).
const KNOWN_SCHOOL_TABLES = [
  'academic_years',
  'audit_log',
  'bell_periods',
  'classes',
  'enrolments',
  'guardians',
  'sections',
  'staff',
  'staff_documents',
  'student_guardians',
  'students',
  'subjects',
]

let db: TestDatabase
let ctx: LeakContext

beforeAll(async () => {
  db = await createTestSchema()
  const app = createDatabase(db.appPool)
  const platform = createPlatformDatabase(db.platformPool)
  const a = await loadSchool(app, platform, syntheticSchool({ key: 'leak-a', name: 'Leak School A', students: 6 }))
  const b = await loadSchool(app, platform, syntheticSchool({ key: 'leak-b', name: 'Leak School B', students: 6 }))
  ctx = { admin: db.pool, app: db.appPool, schema: db.schema, schoolA: a.schoolId, schoolB: b.schoolId }
}, 60_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

// Each check makes a few hundred database round trips (every table, every command, in savepoints): about 0.3 s on an
// idle machine, but several times that when other test files (or another suite) load the same database. A budget
// for a busy CI runner, not a retry.
describe('the leak suite', { timeout: 30_000 }, () => {
  it('discovers every school table from information_schema', async () => {
    const tables = await schoolTables(db.pool, db.schema)
    console.info(`leak suite: ${tables.length} school tables: ${tables.join(', ')}`)
    expect(tables).toEqual(expect.arrayContaining(KNOWN_SCHOOL_TABLES))
  })

  it('treats only the reviewed tables as having a school_id but no school data', () => {
    expect(Object.keys(NOT_SCHOOL_TABLES)).toEqual(['idempotency_keys'])
  })

  it('every school table has RLS enabled and forced, a school policy per command, and a school_id index', async () => {
    expect(await policyGaps(db.pool, db.schema)).toEqual([])
  })

  it("app_user can't write any jobs-schema table pg-boss's migrate step reads as code", async () => {
    expect(await jobCodeTableWrites(db.pool, db.jobsSchema)).toEqual([])
  })

  it('nothing the app roles can reach bypasses RLS (views, materialized views, SECURITY DEFINER), jobs schema included', async () => {
    expect(await rlsBypasses(db.pool, [db.schema, db.jobsSchema])).toEqual([])
  })

  it('school A cannot select, insert, update or delete school B rows in any table', async () => {
    expect(await crossSchoolLeaks(ctx)).toEqual([])
  })

  it('school B cannot reach school A either', async () => {
    expect(await crossSchoolLeaks({ ...ctx, schoolA: ctx.schoolB, schoolB: ctx.schoolA })).toEqual([])
  })

  it('with no app.school_id in the session, every table shows nothing and rejects every write', async () => {
    // A brand-new pool, so the variable has never been set on these connections.
    const fresh = new pg.Pool({
      connectionString: TEST_APP_DATABASE_URL,
      max: 1,
      options: `-c search_path=${db.schema}`,
    })
    try {
      expect(await noSchoolLeaks({ ...ctx, app: fresh })).toEqual([])
    } finally {
      await fresh.end()
    }
  })

  it.each(['', 'not-a-uuid', "' OR true --", '00000000-0000-0000-0000-000000000000'])(
    'with app.school_id = %j, every table shows nothing and rejects every write',
    async (setting) => {
      expect(await noSchoolLeaks(ctx, setting)).toEqual([])
    },
  )

  it('a pooled connection does not carry a school into the next transaction', async () => {
    const one = new pg.Pool({ connectionString: TEST_APP_DATABASE_URL, max: 1, options: `-c search_path=${db.schema}` })
    try {
      const appDb = createDatabase(one)
      const inside = await withSchool(appDb, ctx.schoolA, async ({ tx }) => {
        const r = await tx.execute(sql`SELECT count(*)::int AS n FROM students`)
        return r.rows[0]!.n
      })
      expect(inside).toBeGreaterThan(0)
      // Same single connection, outside withSchool: the setting ended with the transaction.
      const after = await one.query('SELECT count(*)::int AS n FROM students')
      expect(after.rows[0].n).toBe(0)
      expect(await noSchoolLeaks({ ...ctx, app: one })).toEqual([])
    } finally {
      await one.end()
    }
  })

  describe('schools (the tenant table)', () => {
    it("a school sees and edits only its own row, and can't create schools or change its lifecycle", async () => {
      const appDb = createDatabase(db.appPool)
      await withSchool(appDb, ctx.schoolA, async ({ tx }) => {
        const seen = await tx.execute(sql`SELECT id::text FROM schools`)
        expect(seen.rows.map((r) => r.id)).toEqual([ctx.schoolA])
        const other = await tx.execute(sql`UPDATE schools SET name = 'Hacked' WHERE id = ${ctx.schoolB}`)
        expect(other.rowCount).toBe(0)
        const own = await tx.execute(sql`UPDATE schools SET city = 'Mysuru' WHERE id = ${ctx.schoolA}`)
        expect(own.rowCount).toBe(1)
      })
      for (const statement of [
        sql`UPDATE schools SET lifecycle_state = 'live' WHERE id = ${ctx.schoolA}`,
        sql`UPDATE schools SET subdomain = 'stolen' WHERE id = ${ctx.schoolA}`,
        sql`INSERT INTO schools (id, name, subdomain) VALUES (gen_random_uuid(), 'X', 'x-school')`,
        sql`DELETE FROM schools WHERE id = ${ctx.schoolA}`,
      ]) {
        const error = await withSchool(appDb, ctx.schoolA, ({ tx }) => tx.execute(statement)).catch((e: unknown) => e)
        expect(pgCode(error)).toBe('42501')
      }
      const { rows } = await db.pool.query('SELECT name FROM schools WHERE id = $1', [ctx.schoolB])
      expect(rows[0].name).toBe('Leak School B')
    })
  })

  describe('platform_app', () => {
    it('reads across schools (the only role that can) but cannot write school data', async () => {
      const platform = createPlatformDatabase(db.platformPool)
      const tables = await schoolTables(db.pool, db.schema)
      await withPlatform(platform, async (tx) => {
        for (const table of tables) {
          const r = await tx.execute(
            sql`SELECT count(DISTINCT school_id)::int AS n FROM ${sql.identifier(table)} WHERE school_id IN (${ctx.schoolA}, ${ctx.schoolB})`,
          )
          expect(r.rows[0]!.n, table).toBe(2)
        }
      })
      for (const statement of [
        sql`UPDATE students SET first_name = 'X'`,
        sql`DELETE FROM guardians`,
        sql`INSERT INTO audit_log (id, school_id, actor_type, action, entity_type) VALUES (gen_random_uuid(), ${ctx.schoolA}, 'system', 'x', 'x')`,
      ]) {
        const error = await withPlatform(platform, (tx) => tx.execute(statement)).catch((e: unknown) => e)
        expect(pgCode(error)).toBe('42501')
      }
    })
  })
})
