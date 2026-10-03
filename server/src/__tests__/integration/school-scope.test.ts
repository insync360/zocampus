// withSchool and withPlatform against the test database, as app_user and platform_app.
import { sql } from 'drizzle-orm'
import { uuidv7 } from '../../lib/uuid'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, type Database } from '../../db/pool'
import {
  createPlatformDatabase,
  SchoolScopeError,
  withPlatform,
  withSchool,
  type PlatformDatabase,
  type SchoolScope,
} from '../../db/school-scope'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { createTestSchema, type TestDatabase } from './test-db'
import { pgCode } from './leak/leak-checks'

let db: TestDatabase
let app: Database
let platform: PlatformDatabase
let schoolA: string
let schoolB: string

// A repository as later prompts will write them: it takes a SchoolScope, never a database.
async function countStudents({ tx }: SchoolScope): Promise<number> {
  const result = await tx.execute(sql`SELECT count(*)::int AS n FROM students`)
  return result.rows[0]!.n as number
}

beforeAll(async () => {
  db = await createTestSchema()
  app = createDatabase(db.appPool)
  platform = createPlatformDatabase(db.platformPool)
  schoolA = (await loadSchool(app, platform, syntheticSchool({ key: 'scope-a', name: 'Scope A', students: 3 })))
    .schoolId
  schoolB = (await loadSchool(app, platform, syntheticSchool({ key: 'scope-b', name: 'Scope B', students: 5 })))
    .schoolId
}, 60_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

describe('withSchool', () => {
  it('runs as app_user with app.school_id set for this transaction only', async () => {
    const seen = await withSchool(app, schoolA, async ({ tx, schoolId }) => {
      const r = await tx.execute(
        sql`SELECT current_user AS who, current_setting('app.school_id') AS school, app_school_id()::text AS fn`,
      )
      return { ...r.rows[0], schoolId }
    })
    expect(seen).toEqual({ who: 'app_user', school: schoolA, fn: schoolA, schoolId: schoolA })
  })

  it("hands repositories a scope that sees only that school's rows", async () => {
    expect(await withSchool(app, schoolA, countStudents)).toBe(3)
    expect(await withSchool(app, schoolB, countStudents)).toBe(5)
  })

  it('commits when the callback resolves and rolls back when it throws', async () => {
    const insert = (name: string) =>
      sql`INSERT INTO subjects (id, school_id, name, code) VALUES (gen_random_uuid(), ${schoolA}, ${name}, ${name.toUpperCase()})`
    await withSchool(app, schoolA, ({ tx }) => tx.execute(insert('Kept')))
    await expect(
      withSchool(app, schoolA, async ({ tx }) => {
        await tx.execute(insert('Gone'))
        throw new Error('changed my mind')
      }),
    ).rejects.toThrow('changed my mind')
    const { rows } = await db.pool.query(`SELECT code FROM subjects WHERE code IN ('KEPT', 'GONE')`)
    expect(rows).toEqual([{ code: 'KEPT' }])
  })

  it('refuses a school id that is not a UUID, before touching the database', async () => {
    await expect(withSchool(app, "x' OR '1'='1", countStudents)).rejects.toBeInstanceOf(SchoolScopeError)
    await expect(withSchool(app, '', countStudents)).rejects.toBeInstanceOf(SchoolScopeError)
  })

  it('refuses to run inside another transaction (it would be a savepoint sharing the outer one)', async () => {
    await expect(app.transaction((tx) => withSchool(tx, schoolA, countStudents))).rejects.toBeInstanceOf(
      SchoolScopeError,
    )
    await expect(
      withSchool(app, schoolA, ({ tx }) => withSchool(tx as unknown as Database, schoolB, countStudents)),
    ).rejects.toBeInstanceOf(SchoolScopeError)
    await expect(
      withPlatform(platform, (tx) => withPlatform(tx as unknown as PlatformDatabase, async () => 1)),
    ).rejects.toBeInstanceOf(SchoolScopeError)
  })

  it('an unknown school sees nothing', async () => {
    expect(await withSchool(app, '0192f3a4-5b6c-7d8e-9f01-23456789abcd', countStudents)).toBe(0)
  })

  it('cannot be bypassed by the types: a repository needs a SchoolScope', () => {
    // @ts-expect-error a plain database is not a SchoolScope
    const bypass = () => countStudents({ schoolId: schoolA, tx: app })
    // @ts-expect-error nor is an ordinary transaction
    const fromTx = () => app.transaction((tx) => countStudents({ schoolId: schoolA, tx }))
    // @ts-expect-error withPlatform only takes the platform_app database
    const wrongDb = () => withPlatform(app, async () => {})
    expect([bypass, fromTx, wrongDb].every((f) => typeof f === 'function')).toBe(true)
  })
})

describe('withPlatform', () => {
  it('runs as platform_app and reads every school', async () => {
    const result = await withPlatform(platform, async (tx) => {
      const who = await tx.execute(sql`SELECT current_user AS who`)
      const bySchool = await tx.execute(
        sql`SELECT school_id::text, count(*)::int AS n FROM students GROUP BY 1 ORDER BY 2`,
      )
      return { who: who.rows[0]!.who, bySchool: bySchool.rows }
    })
    expect(result.who).toBe('platform_app')
    expect(result.bySchool).toEqual([
      { school_id: schoolA, n: 3 },
      { school_id: schoolB, n: 5 },
    ])
  })

  it('moves a school through its lifecycle only through transition_school (migration 0006), never directly', async () => {
    const direct = await withPlatform(platform, (tx) =>
      tx.execute(sql`UPDATE schools SET lifecycle_state = 'uat' WHERE id = ${schoolA}`),
    ).catch((e: unknown) => e)
    expect(pgCode(direct)).toBe('42501')
    const owner = uuidv7()
    await db.pool.query(
      `INSERT INTO platform_users (id, email, name, role, password_hash, totp_secret)
       VALUES ($1, 'scope-owner@schoolos.test', 'Owner', 'owner', '$scrypt$test', 'v1:test')`,
      [owner],
    )
    const { rows: before } = await db.pool.query('SELECT lifecycle_state FROM schools WHERE id = $1', [schoolA])
    await withPlatform(platform, (tx) =>
      tx.execute(
        sql`SELECT * FROM transition_school(${schoolA}, ${before[0].lifecycle_state}, 'offboarded', ${owner}, 'Test', null, now())`,
      ),
    )
    const { rows } = await db.pool.query('SELECT lifecycle_state FROM schools WHERE id = $1', [schoolA])
    expect(rows[0].lifecycle_state).toBe('offboarded')
  })
})
