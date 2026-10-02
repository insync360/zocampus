// THE MUTATION CHECK: proves the leak suite would catch a broken policy. In its own throwaway schema it breaks one
// table's isolation in three ways, shows the leak suite's checks report it, restores it, and shows they pass again.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from '../../../db/pool'
import { createPlatformDatabase } from '../../../db/school-scope'
import { loadSchool } from '../../../db/seed/load'
import { syntheticSchool } from '../../../db/seed/synthetic'
import { createTestSchema, type TestDatabase } from '../test-db'
import { crossSchoolLeaks, noSchoolLeaks, policyGaps, type LeakContext } from './leak-checks'

let db: TestDatabase
let ctx: LeakContext

beforeAll(async () => {
  db = await createTestSchema()
  const app = createDatabase(db.appPool)
  const platform = createPlatformDatabase(db.platformPool)
  const a = await loadSchool(app, platform, syntheticSchool({ key: 'mut-a', name: 'Mutation School A', students: 4 }))
  const b = await loadSchool(app, platform, syntheticSchool({ key: 'mut-b', name: 'Mutation School B', students: 4 }))
  ctx = { admin: db.pool, app: db.appPool, schema: db.schema, schoolA: a.schoolId, schoolB: b.schoolId }
}, 60_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

/** Breaks isolation with `mutate`, returns what the suite reports, and restores it with `restore`. */
async function reportsWhileBroken(mutate: string, restore: string) {
  await db.pool.query(mutate)
  try {
    return { behaviour: await crossSchoolLeaks(ctx), shape: await policyGaps(db.pool, db.schema) }
  } finally {
    await db.pool.query(restore)
  }
}

describe('mutation check', () => {
  it('starts clean', async () => {
    expect(await crossSchoolLeaks(ctx)).toEqual([])
    expect(await policyGaps(db.pool, db.schema)).toEqual([])
  })

  it('catches row-level security switched off on one table', async () => {
    const { behaviour, shape } = await reportsWhileBroken(
      'ALTER TABLE students DISABLE ROW LEVEL SECURITY',
      'ALTER TABLE students ENABLE ROW LEVEL SECURITY',
    )
    console.info(`mutation (RLS disabled on students):\n  ${[...behaviour, ...shape].join('\n  ')}`)
    expect(behaviour).toContain(`students: SELECT shows 4 of B's rows`)
    expect(behaviour.some((p) => p.startsWith('students: INSERT of a row for B was not rejected'))).toBe(true)
    expect(shape).toContain('students: row-level security is not enabled')
    expect(behaviour.every((p) => p.startsWith('students:'))).toBe(true) // only the broken table is reported
  })

  it("catches one table's policy being dropped", async () => {
    const { behaviour, shape } = await reportsWhileBroken(
      'DROP POLICY guardians_school_select ON guardians',
      `CREATE POLICY guardians_school_select ON guardians FOR SELECT TO app_user
         USING (school_id = (SELECT app_school_id()))`,
    )
    console.info(`mutation (guardians_school_select dropped):\n  ${[...behaviour, ...shape].join('\n  ')}`)
    // A dropped policy denies rather than leaks, so the positive control and the shape check are what catch it.
    expect(behaviour.some((p) => p.startsWith("guardians: SELECT shows 0 of A's"))).toBe(true)
    expect(shape).toContain('guardians: app_user may SELECT but has no school policy for it')
  })

  it('catches a permissive policy that lets every school through', async () => {
    const { behaviour, shape } = await reportsWhileBroken(
      'CREATE POLICY enrolments_oops ON enrolments FOR SELECT TO app_user USING (true)',
      'DROP POLICY enrolments_oops ON enrolments',
    )
    console.info(`mutation (USING (true) on enrolments):\n  ${[...behaviour, ...shape].join('\n  ')}`)
    expect(behaviour.some((p) => p.startsWith('enrolments: SELECT shows') && p.includes("of B's rows"))).toBe(true)
    expect(shape).toContain('enrolments: policy enrolments_oops is not keyed on app_school_id()')
  })

  it('covers a table added later without any change to the suite', async () => {
    // A careless new school table: no RLS, owned by whoever ran the DDL, but granted to app_user.
    await db.pool.query(`CREATE TABLE homework_drafts (
      id uuid PRIMARY KEY, school_id uuid NOT NULL REFERENCES schools (id), body text NOT NULL)`)
    await db.pool.query('GRANT SELECT, INSERT, UPDATE, DELETE ON homework_drafts TO app_user')
    try {
      const shape = await policyGaps(db.pool, db.schema)
      expect(shape).toEqual(
        expect.arrayContaining([
          'homework_drafts: row-level security is not enabled',
          'homework_drafts: owned by school_os, not migrator',
          'homework_drafts: app_user may SELECT but has no school policy for it',
          'homework_drafts: no index starts with school_id',
        ]),
      )
      // Discovered, but with no rows the suite refuses to call it safe.
      expect(await crossSchoolLeaks(ctx)).toContain(
        'homework_drafts: the leak fixture needs rows for both schools (A 0, B 0)',
      )
      await db.pool.query(
        `INSERT INTO homework_drafts VALUES (gen_random_uuid(), $1, 'a'), (gen_random_uuid(), $2, 'b')`,
        [ctx.schoolA, ctx.schoolB],
      )
      const behaviour = await crossSchoolLeaks(ctx)
      console.info(`mutation (new table without RLS):\n  ${[...behaviour, ...shape].join('\n  ')}`)
      expect(behaviour).toContain("homework_drafts: SELECT shows 1 of B's rows")
    } finally {
      await db.pool.query('DROP TABLE homework_drafts')
    }
  })

  it('catches app_school_id() falling back to a school when the setting is missing', async () => {
    const { rows } = await db.pool.query(`SELECT pg_get_functiondef('app_school_id()'::regprocedure) AS def`)
    const original: string = rows[0].def
    await db.pool.query(`CREATE OR REPLACE FUNCTION app_school_id() RETURNS uuid
      LANGUAGE sql STABLE AS $$
        SELECT COALESCE(nullif(current_setting('app.school_id', true), '')::uuid, '${ctx.schoolA}'::uuid)
      $$`)
    try {
      const missing = await noSchoolLeaks(ctx)
      const empty = await noSchoolLeaks(ctx, '')
      console.info(`mutation (app_school_id() defaults to school A):\n  ${[...missing, ...empty].join('\n  ')}`)
      expect(missing.some((p) => p.startsWith('students (no app.school_id): SELECT'))).toBe(true)
      expect(empty.some((p) => p.includes("(app.school_id = ''): INSERT not rejected"))).toBe(true)
    } finally {
      await db.pool.query(original)
    }
    expect(await noSchoolLeaks(ctx)).toEqual([])
  })

  it('catches a write policy for platform_app and a grant to PUBLIC', async () => {
    const { shape } = await reportsWhileBroken(
      `CREATE POLICY students_platform_oops ON students FOR UPDATE TO platform_app USING (true);
       GRANT SELECT ON guardians TO PUBLIC`,
      `DROP POLICY students_platform_oops ON students; REVOKE SELECT ON guardians FROM PUBLIC`,
    )
    expect(shape).toEqual(
      expect.arrayContaining([
        'students: platform_app policy students_platform_oops (UPDATE) is not an expected one',
        'guardians: PUBLIC has privileges on it',
      ]),
    )
  })

  it('is clean again after every mutation was restored', async () => {
    expect(await crossSchoolLeaks(ctx)).toEqual([])
    expect(await policyGaps(db.pool, db.schema)).toEqual([])
  })
})
