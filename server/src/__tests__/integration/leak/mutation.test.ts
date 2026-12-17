// THE MUTATION CHECK: proves the leak suite would catch a broken policy. In its own throwaway schema it breaks one
// table's isolation in three ways, shows the leak suite's checks report it, restores it, and shows they pass again.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from '../../../db/pool'
import { createPlatformDatabase } from '../../../db/school-scope'
import { loadSchool } from '../../../db/seed/load'
import { syntheticSchool } from '../../../db/seed/synthetic'
import { loadAdmissionsFixture } from './admissions-fixture'
import { loadAuthFixture } from './auth-fixture'
import { loadCircularsFixture } from './circulars-fixture'
import { loadThreadsFixture } from './threads-fixture'
import { loadFeesFixture } from './fees-fixture'
import { loadPaymentsFixture } from './payments-fixture'
import { loadImportFixture } from './import-fixture'
import { loadLearningFixture } from './learning-fixture'
import { loadExamsFixture } from './exams-fixture'
import { loadHrFixture } from './hr-fixture'
import { loadPayrollFixture } from './payroll-fixture'
import { loadPrivacyFixture } from './privacy-fixture'
import { loadLifecycleFixture } from './lifecycle-fixture'
import { loadSupportFixture, supportFixtureUser } from './support-fixture'
import { loadAttendanceFixture } from './attendance-fixture'
import { loadOnboardingFixture } from './onboarding-fixture'
import { loadMessagingFixture } from './messaging-fixture'
import { loadNotificationsFixture } from './notifications-fixture'
import { loadTimetableFixture } from './timetable-fixture'
import { loadHostelFixture } from './hostel-fixture'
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
  const authA = await loadAuthFixture(app, a.schoolId, 'mut-a')
  const authB = await loadAuthFixture(app, b.schoolId, 'mut-b')
  await loadImportFixture(app, a.schoolId, authA.userId)
  await loadImportFixture(app, b.schoolId, authB.userId)
  await loadAttendanceFixture(app, a.schoolId, authA.userId)
  await loadAttendanceFixture(app, b.schoolId, authB.userId)
  await loadOnboardingFixture(db.pool, a.schoolId)
  await loadOnboardingFixture(db.pool, b.schoolId)
  await loadNotificationsFixture(db.pool, a.schoolId, authA.userId)
  await loadNotificationsFixture(db.pool, b.schoolId, authB.userId)
  await loadTimetableFixture(app, a.schoolId)
  await loadTimetableFixture(app, b.schoolId)
  await loadFeesFixture(app, a.schoolId)
  await loadFeesFixture(app, b.schoolId)
  await loadPaymentsFixture(app, a.schoolId)
  await loadPaymentsFixture(app, b.schoolId)
  await loadMessagingFixture(db.pool, a.schoolId)
  await loadMessagingFixture(db.pool, b.schoolId)
  await loadCircularsFixture(db.pool, a.schoolId)
  await loadCircularsFixture(db.pool, b.schoolId)
  await loadLearningFixture(db.pool, a.schoolId)
  await loadLearningFixture(db.pool, b.schoolId)
  await loadExamsFixture(db.pool, a.schoolId)
  await loadExamsFixture(db.pool, b.schoolId)
  await loadThreadsFixture(db.pool, a.schoolId)
  await loadThreadsFixture(db.pool, b.schoolId)
  await loadHrFixture(db.pool, a.schoolId)
  await loadHrFixture(db.pool, b.schoolId)
  await loadPayrollFixture(db.pool, a.schoolId)
  await loadPayrollFixture(db.pool, b.schoolId)
  await loadPrivacyFixture(db.pool, a.schoolId)
  await loadPrivacyFixture(db.pool, b.schoolId)
  await loadLifecycleFixture(db.pool, a.schoolId)
  await loadLifecycleFixture(db.pool, b.schoolId)
  await loadAdmissionsFixture(db.pool, a.schoolId, authA.userId)
  await loadAdmissionsFixture(db.pool, b.schoolId, authB.userId)
  const supportUser = await supportFixtureUser(db.pool)
  await loadSupportFixture(db.pool, a.schoolId, supportUser, authA.userId)
  await loadSupportFixture(db.pool, b.schoolId, supportUser, authB.userId)
  // After the fees fixture: the hostel fixture's account note goes on a fee account.
  await loadHostelFixture(db.pool, a.schoolId)
  await loadHostelFixture(db.pool, b.schoolId)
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

// Each check makes a few hundred database round trips (every table, every command, in savepoints): about 0.3 s on an
// idle machine, but several times that when other test files (or another suite) load the same database. A budget
// for a busy CI runner, not a retry.
describe('mutation check', { timeout: 30_000 }, () => {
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

  it.each([
    [
      'a view without security_invoker',
      `CREATE VIEW all_students AS SELECT * FROM students; GRANT SELECT ON all_students TO app_user`,
      `DROP VIEW all_students`,
      /all_students: a view app_user can use without security_invoker = true/,
    ],
    [
      'a write-only view without security_invoker (writes go through as the owner)',
      `CREATE VIEW student_inbox AS SELECT * FROM students; GRANT INSERT, UPDATE ON student_inbox TO app_user`,
      `DROP VIEW student_inbox`,
      /student_inbox: a view app_user can use without security_invoker = true/,
    ],
    [
      'a materialized view',
      `CREATE MATERIALIZED VIEW student_counts AS SELECT school_id, count(*) FROM students GROUP BY 1;
       GRANT SELECT ON student_counts TO platform_app`,
      `DROP MATERIALIZED VIEW student_counts`,
      /student_counts: a materialized view platform_app can read/,
    ],
    [
      'a SECURITY DEFINER function',
      `CREATE FUNCTION count_all_students() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM students';
       GRANT EXECUTE ON FUNCTION count_all_students() TO app_user`,
      `DROP FUNCTION count_all_students()`,
      /count_all_students\(\): a SECURITY DEFINER function app_user can call/,
    ],
    [
      'a schools policy that is not limited to the own row',
      `CREATE POLICY schools_oops ON schools FOR SELECT TO app_user USING (true)`,
      `DROP POLICY schools_oops ON schools`,
      /schools: app_user policy schools_oops \(SELECT\) is not limited to its own row/,
    ],
    [
      'app_user allowed to insert schools',
      `GRANT INSERT ON schools TO app_user`,
      `REVOKE INSERT ON schools FROM app_user`,
      /schools: app_user may insert, select, update/,
    ],
  ])('catches %s', async (_label, mutate, restore, expected) => {
    // Created as migrator (the owner of everything), as a careless migration would.
    const { shape } = await reportsWhileBroken(`SET ROLE migrator; ${mutate}; RESET ROLE`, restore)
    console.info(`mutation (${_label}):\n  ${shape.join('\n  ')}`)
    expect(shape.some((p) => expected.test(p))).toBe(true)
  })

  it('a view WITH (security_invoker = on) is fine, and RLS still applies through it', async () => {
    await db.pool.query(
      `SET ROLE migrator;
       CREATE VIEW invoker_students WITH (security_invoker = on) AS SELECT * FROM students;
       GRANT SELECT ON invoker_students TO app_user;
       RESET ROLE`,
    )
    try {
      expect(await policyGaps(db.pool, db.schema)).toEqual([])
      const client = await db.appPool.connect()
      try {
        await client.query('BEGIN')
        await client.query(`SELECT set_config('app.school_id', $1, true)`, [ctx.schoolA])
        const { rows } = await client.query('SELECT DISTINCT school_id::text AS s FROM invoker_students')
        expect(rows).toEqual([{ s: ctx.schoolA }])
        await client.query('ROLLBACK')
      } finally {
        client.release()
      }
    } finally {
      await db.pool.query('DROP VIEW invoker_students')
    }
  })

  it('is clean again after every mutation was restored', async () => {
    expect(await crossSchoolLeaks(ctx)).toEqual([])
    expect(await policyGaps(db.pool, db.schema)).toEqual([])
  })
})
