// The demo-school seed: Aarambh from server/db/seed/aarambh.json plus Test School B, loaded through withPlatform and
// withSchool as the app's own roles. Counts, idempotency and reset.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from '../../db/pool'
import { createPlatformDatabase, withSchool } from '../../db/school-scope'
import { readAarambh, TEST_SCHOOL_B } from '../../db/seed/demo'
import { loadSchool, RESET_KEEPS, RESET_TABLES, resetSchool, schoolIdFor } from '../../db/seed/load'
import { schoolTables } from './leak/leak-checks'
import { loadOnboardingFixture } from './leak/onboarding-fixture'
import { loadImportFixture } from './leak/import-fixture'
import { seedId } from '../../db/seed/ids'
import { placeholderFilesDir, writePlaceholderFiles } from '../../db/seed/placeholder-files'
import { fixedClock } from '../../lib/clock'
import { isUuid } from '../../lib/uuid'
import { LocalFileStore } from '../../storage/local'
import { createTestSchema, type TestDatabase } from './test-db'

let db: TestDatabase
const app = () => createDatabase(db.appPool)
const platform = () => createPlatformDatabase(db.platformPool)
const aarambh = readAarambh()
const NOW = new Date('2026-10-03T04:30:00.000Z')

const AARAMBH_COUNTS = {
  academic_years: 3,
  classes: 4,
  subjects: 10,
  bell_periods: 8,
  staff: 36,
  sections: 4,
  students: 160,
  guardians: 299,
  student_guardians: 306, // every guardian link in the mock (most children have two; siblings share parents)
  enrolments: 160,
  // The student file (Prompt 9): the mock's office notes, a health record per student, four document rows each.
  student_notes: 179,
  student_health: 160,
  student_documents: 640,
}

async function tableCounts(schoolId: string) {
  const { rows } = await db.pool.query(
    `SELECT t, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I WHERE school_id = %L', t, $1::text), false, true, '')))[1]::text::int AS n
       FROM unnest(ARRAY['academic_years','classes','subjects','bell_periods','staff','staff_documents','sections','students','guardians','student_guardians','enrolments','student_notes','student_health','student_documents','audit_log']) AS t`,
    [schoolId],
  )
  return Object.fromEntries(rows.map((r) => [r.t, r.n]))
}

beforeAll(async () => {
  db = await createTestSchema()
}, 60_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

describe('seed ids', () => {
  it('are stable UUID v7s, distinct per school and record', () => {
    const a = seedId('aarambh', 'student:stu-rahul')
    expect(seedId('aarambh', 'student:stu-rahul')).toBe(a)
    expect(isUuid(a)).toBe(true)
    expect(a[14]).toBe('7')
    expect(seedId('test-school-b', 'student:stu-rahul')).not.toBe(a)
  })
})

describe('db:seed', () => {
  it('loads Aarambh with 160 students, 299 guardians and 36 staff, and Test School B', async () => {
    const result = await loadSchool(app(), platform(), aarambh, { now: NOW })
    expect(result.schoolId).toBe(schoolIdFor('aarambh'))
    expect(result.counts).toMatchObject({ ...AARAMBH_COUNTS, audit_log: 1 })
    const b = await loadSchool(app(), platform(), TEST_SCHOOL_B, { now: NOW })
    expect(b.counts).toMatchObject({ students: 20, guardians: 40, staff: 4, enrolments: 20, audit_log: 1 })

    // Ground truth, bypassing RLS: each school's rows are its own.
    const counts = await tableCounts(result.schoolId)
    expect(counts).toMatchObject(AARAMBH_COUNTS)
    expect(counts.staff_documents).toBe(aarambh.staffDocuments.length)
  })

  it('maps the mock faithfully (the Sharma family, Priya, money in paise, E.164 phones)', async () => {
    const schoolId = schoolIdFor('aarambh')
    await withSchool(app(), schoolId, async ({ tx }) => {
      const rahul = await tx.execute(sql`
        SELECT s.first_name, s.last_name, s.admission_no, e.roll_no, c.name AS class, sec.name AS section,
               array_agg(g.name ORDER BY g.name) AS guardians, array_agg(g.phone ORDER BY g.name) AS phones
          FROM students s
          JOIN enrolments e ON e.student_id = s.id AND e.status = 'active'
          JOIN sections sec ON sec.id = e.section_id JOIN classes c ON c.id = sec.class_id
          JOIN student_guardians sg ON sg.student_id = s.id JOIN guardians g ON g.id = sg.guardian_id
         WHERE s.admission_no = 'APS-2017-0412'
         GROUP BY 1, 2, 3, 4, 5, 6`)
      expect(rahul.rows[0]).toEqual({
        first_name: 'Rahul',
        last_name: 'Sharma',
        admission_no: 'APS-2017-0412',
        roll_no: 12,
        class: '10',
        section: 'A',
        guardians: ['Kavita Sharma', 'Suresh Sharma'],
        phones: ['+919845022188', '+919845022187'],
      })
      const priya = await tx.execute(
        sql`SELECT employee_id, basic_pay_paise::text, staff_type, phone FROM staff WHERE name = 'Priya Sharma'`,
      )
      expect(priya.rows[0]).toEqual({
        employee_id: 'APS-T-001',
        basic_pay_paise: '5200000',
        staff_type: 'teaching',
        phone: '+919845130742',
      })
      const tenA = await tx.execute(
        sql`SELECT st.name FROM sections s JOIN staff st ON st.id = s.class_teacher_id WHERE s.room = 'Room 204'`,
      )
      expect(tenA.rows[0]).toEqual({ name: 'Priya Sharma' })
      const noApaar = await tx.execute(sql`SELECT count(*)::int AS n FROM students WHERE apaar_id IS NULL`)
      expect(noApaar.rows[0]).toEqual({ n: 14 })
    })
  })

  it('is idempotent: a second run changes no counts and adds only its audit entry', async () => {
    const schoolId = schoolIdFor('aarambh')
    const before = await tableCounts(schoolId)
    const again = await loadSchool(app(), platform(), aarambh, { now: NOW })
    const after = await tableCounts(schoolId)
    expect(again.schoolId).toBe(schoolId)
    expect(after).toEqual({ ...before, audit_log: before.audit_log + 1 })
    const schools = await db.pool.query('SELECT subdomain FROM schools ORDER BY subdomain')
    expect(schools.rows.map((r) => r.subdomain)).toEqual(['aarambh', 'test-school-b'])
  })

  it('Aarambh is the live demo school with a go-live date; Test School B is a Draft on a ₹10,000 plan (paise)', async () => {
    const { rows } = await db.pool.query(
      `SELECT subdomain, lifecycle_state, is_demo, go_live_on::text AS go_live_on, plan, monthly_price_paise
         FROM schools ORDER BY subdomain`,
    )
    expect(rows).toEqual([
      {
        subdomain: 'aarambh',
        lifecycle_state: 'live',
        is_demo: true,
        go_live_on: '2026-04-01',
        plan: null,
        monthly_price_paise: null,
      },
      {
        subdomain: 'test-school-b',
        lifecycle_state: 'draft',
        is_demo: false,
        go_live_on: null,
        plan: 'monthly',
        monthly_price_paise: 1_000_000,
      },
    ])
  })

  it('a reset whose reload fails leaves the school exactly as it was', async () => {
    const schoolId = schoolIdFor('aarambh')
    const before = await tableCounts(schoolId)
    const broken = {
      ...aarambh,
      guardians: aarambh.guardians.map((g, i) => (i === 298 ? { ...g, phone: 'not a phone' } : g)),
    }
    await expect(loadSchool(app(), platform(), broken, { now: NOW, reset: true })).rejects.toThrow(/phone/)
    expect(await tableCounts(schoolId)).toEqual(before)
  })

  it('reset deletes only that school, keeps its audit log, and the seed restores it', async () => {
    const schoolId = schoolIdFor('aarambh')
    const bBefore = await tableCounts(schoolIdFor('test-school-b'))
    const deleted = await resetSchool(app(), schoolId)
    expect(deleted).toMatchObject({ students: 160, guardians: 299, staff: 36, enrolments: 160 })
    const emptied = await tableCounts(schoolId)
    expect(Object.entries(emptied).filter(([t, n]) => t !== 'audit_log' && n !== 0)).toEqual([])
    expect(emptied.audit_log).toBe(2)
    expect(await tableCounts(schoolIdFor('test-school-b'))).toEqual(bBefore)

    const reloaded = await loadSchool(app(), platform(), aarambh, { now: NOW })
    expect(reloaded.counts).toMatchObject({ ...AARAMBH_COUNTS, audit_log: 3 })

    // The seed's own reset: delete and reload in one transaction.
    const again = await loadSchool(app(), platform(), aarambh, { now: NOW, reset: true })
    expect(again.deleted).toMatchObject({ students: 160, guardians: 299 })
    expect(again.counts).toMatchObject({ ...AARAMBH_COUNTS, audit_log: 4 })
  })
})

describe('reset covers every school table (found missing in Prompt 11)', () => {
  it('a reset succeeds for a school with onboarding rows (holidays, templates, number series, setup steps)', async () => {
    const { schoolId } = await loadSchool(app(), platform(), TEST_SCHOOL_B, { now: NOW })
    // What onboarding (create_school) and the school's own setup wizard leave behind, as the superuser, and a
    // committed import batch (Prompt 10).
    await loadOnboardingFixture(db.pool, schoolId)
    await loadImportFixture(app(), schoolId, '0192f000-0000-7000-8000-0000000000ee')
    const reset = await loadSchool(app(), platform(), TEST_SCHOOL_B, { now: NOW, reset: true })
    expect(reset.deleted).toMatchObject({
      holidays: 2,
      message_templates: 1,
      school_setup_steps: 2,
      import_batches: 1,
      import_rows: 1,
      import_records: 1,
    })
    // Import history goes with the people it created: no batch is left that an undo could act on.
    for (const table of [
      'holidays',
      'message_templates',
      'school_setup_steps',
      'import_batches',
      'import_rows',
      'import_records',
    ]) {
      const { rows } = await db.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE school_id = $1`, [schoolId])
      expect(rows[0].n, table).toBe(0)
    }
    // The logs stay, like audit_log, and the gapless number series are never deleted.
    const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM message_log WHERE school_id = $1', [schoolId])
    expect(rows[0].n).toBe(2)
    const { rows: series } = await db.pool.query('SELECT count(*)::int AS n FROM number_series WHERE school_id = $1', [
      schoolId,
    ])
    expect(series[0].n).toBe(2)
    // app_user can't delete them at all.
    const refused = await withSchool(app(), schoolId, ({ tx }) => tx.execute(sql`DELETE FROM number_series`)).catch(
      (e: unknown) => e,
    )
    expect(refused).toBeInstanceOf(Error)
  })

  it('every school table is either reset or kept on purpose (a new table fails here until it is placed)', async () => {
    const tables = await schoolTables(db.pool, db.schema)
    const placed = new Set([...RESET_TABLES, ...Object.keys(RESET_KEEPS)])
    expect(tables.filter((t) => !placed.has(t))).toEqual([])
    // And nothing listed that doesn't exist (a renamed table).
    expect([...placed].filter((t) => !tables.includes(t))).toEqual([])
  })
})

describe('the permission table (Prompt 6)', () => {
  const teacherFeeDues = async (schoolId: string) => {
    const { rows } = await db.pool.query(
      `SELECT allowed FROM field_permissions WHERE school_id = $1 AND field = 'fee_dues' AND role = 'teacher'`,
      [schoolId],
    )
    return rows[0]?.allowed
  }

  it('every seeded school gets the whole default table: 6 roles × 10 modules × 3 levels, 4 fields × 6 roles', async () => {
    for (const key of ['aarambh', 'test-school-b']) {
      const { rows } = await db.pool.query(
        `SELECT (SELECT count(*)::int FROM role_permissions WHERE school_id = $1) AS cells,
                (SELECT count(*)::int FROM role_permissions WHERE school_id = $1 AND allowed) AS granted,
                (SELECT count(*)::int FROM field_permissions WHERE school_id = $1) AS fields`,
        [schoolIdFor(key)],
      )
      // granted: the mock's table has 60 ticks (principal 17, admin 18, accountant 7, teacher 7, counsellor 5, parent 6).
      expect(rows[0]).toEqual({ cells: 180, granted: 60, fields: 24 })
    }
    expect(await teacherFeeDues(schoolIdFor('aarambh'))).toBe(false)
  })

  it('a re-seed keeps the school’s own choices; a reset puts the defaults back', async () => {
    const schoolId = schoolIdFor('aarambh')
    await db.pool.query(
      `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'fee_dues' AND role = 'teacher'`,
      [schoolId],
    )
    await loadSchool(app(), platform(), aarambh, { now: NOW })
    expect(await teacherFeeDues(schoolId)).toBe(true)
    await loadSchool(app(), platform(), aarambh, { now: NOW, reset: true })
    expect(await teacherFeeDues(schoolId)).toBe(false)
  })
})

describe('the timetable (Prompt 12)', () => {
  const lessonAt = (schoolId: string) =>
    withSchool(app(), schoolId, async ({ tx }) => {
      const { rows } = await tx.execute<{ teacher: string; subject: string; room: string | null }>(sql`
        SELECT st.name AS teacher, sub.name AS subject, t.room
          FROM timetable_slots t
          JOIN sections s ON s.id = t.section_id JOIN classes c ON c.id = s.class_id
          JOIN staff st ON st.id = t.teacher_id JOIN subjects sub ON sub.id = t.subject_id
         WHERE c.name = '10' AND s.name = 'A' AND t.day = 4 AND t.period = 6`)
      return rows[0]
    })

  it('Aarambh gets the mock’s week (192 lessons, no clashes): Priya teaches 10-A Maths in period 6 on Thursday', async () => {
    const schoolId = schoolIdFor('aarambh')
    expect(await lessonAt(schoolId)).toEqual({ teacher: 'Priya Sharma', subject: 'Mathematics', room: 'Room 204' })
    const { rows } = await db.pool.query<{ lessons: number; clashes: number; mapped: number }>(
      `SELECT (SELECT count(*)::int FROM timetable_slots WHERE school_id = $1) AS lessons,
              (SELECT count(*)::int FROM (SELECT 1 FROM timetable_slots WHERE school_id = $1
                 GROUP BY teacher_id, day, period HAVING count(*) > 1) x) AS clashes,
              (SELECT count(*)::int FROM subject_teachers WHERE school_id = $1) AS mapped`,
      [schoolId],
    )
    expect(rows[0]).toEqual({ lessons: 192, clashes: 0, mapped: 38 })
    // Test School B is a real school being set up: no timetable at all.
    const b = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM timetable_slots WHERE school_id = $1',
      [schoolIdFor(TEST_SCHOOL_B.school.key)],
    )
    expect(b.rows[0]!.n).toBe(0)
  })

  it('a re-seed keeps the office’s edits to the week; a reset loads the mock’s week again', async () => {
    const schoolId = schoolIdFor('aarambh')
    await db.pool.query(
      `UPDATE timetable_slots SET room = 'Hall' WHERE school_id = $1 AND day = 4 AND period = 6
          AND section_id IN (SELECT s.id FROM sections s WHERE s.school_id = $1 AND s.room = 'Room 204')`,
      [schoolId],
    )
    await loadSchool(app(), platform(), aarambh, { now: NOW })
    expect((await lessonAt(schoolId))?.room).toBe('Hall')
    await loadSchool(app(), platform(), aarambh, { now: NOW, reset: true })
    expect((await lessonAt(schoolId))?.room).toBe('Room 204')
  })
})

describe('demo sign-ins (Prompt 5)', () => {
  it('links Priya, Meera, Ramesh, Shalini and Mary to their staff records with their roles, and Suresh as a parent', async () => {
    const { demoUsers } = await import('../../db/seed/demo-users')
    const { seedSchoolUsers } = await import('../../db/seed/users')
    const { PasswordHasher } = await import('../../auth/password')
    const hasher = new PasswordHasher({ params: { ln: 10, r: 8, p: 1 } })
    const { schoolId } = await loadSchool(app(), platform(), aarambh, { now: NOW })
    const people = demoUsers(aarambh, 'demo-password-123')
    await seedSchoolUsers(app(), schoolId, people, { hasher })
    await seedSchoolUsers(app(), schoolId, people, { hasher }) // idempotent
    const { rows } = await db.pool.query(
      `SELECT s.employee_id, coalesce(string_agg(r.role, ',' ORDER BY r.role), '') AS roles
         FROM staff s JOIN user_roles r ON r.school_id = s.school_id AND r.user_id = s.user_id
        WHERE s.school_id = $1 GROUP BY 1 ORDER BY 1`,
      [schoolId],
    )
    expect(rows).toEqual([
      { employee_id: 'APS-N-001', roles: 'admin,counsellor' },
      { employee_id: 'APS-N-002', roles: 'accountant' },
      { employee_id: 'APS-N-007', roles: 'staff' },
      { employee_id: 'APS-P-001', roles: 'principal' },
      { employee_id: 'APS-T-001', roles: 'teacher' },
    ])
    const parent = await db.pool.query(
      `SELECT u.name, r.role FROM users u JOIN user_roles r ON r.user_id = u.id WHERE u.phone = '+919845022187'`,
    )
    expect(parent.rows).toEqual([{ name: 'Suresh Sharma', role: 'parent' }])
    const { rows: creds } = await db.pool.query(
      `SELECT count(*)::int AS n FROM user_credentials WHERE password_hash LIKE '$scrypt$%'`,
    )
    expect(creds[0].n).toBe(5)
  })
})

describe('placeholder document files (development)', () => {
  it('are written only for a local database, outside production, with the local file store', () => {
    const local = { nodeEnv: 'development', onRds: false, remote: false, fileStore: undefined, filesBucket: undefined }
    expect(placeholderFilesDir({ ...local, filesDir: 'C:/files' })).toBe('C:/files')
    expect(placeholderFilesDir({ ...local, filesDir: undefined })).toMatch(/school-os-files$/)
    expect(placeholderFilesDir({ ...local, fileStore: 'local', filesDir: undefined })).not.toBeNull()
    for (const change of [
      { nodeEnv: 'production' },
      { onRds: true },
      { remote: true },
      { fileStore: 's3' },
      { filesBucket: 'docs-bucket' },
    ]) {
      expect(placeholderFilesDir({ ...local, filesDir: undefined, ...change }), JSON.stringify(change)).toBeNull()
    }
  })

  it('writes a placeholder at every seeded document key, idempotently, in the layout the local store reads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'school-os-seed-files-'))
    try {
      const schoolId = schoolIdFor('test-school-b')
      await loadSchool(app(), platform(), TEST_SCHOOL_B, { now: NOW })
      const first = await writePlaceholderFiles(app(), schoolId, dir)
      // Test School B: 4 staff PAN cards and 20 birth certificates, all marked uploaded.
      expect(first).toEqual({ written: 24, kept: 0, skipped: 0 })
      const store = new LocalFileStore(dir, fixedClock(NOW))
      const { rows } = await db.pool.query<{ file_key: string }>(
        `SELECT file_key FROM student_documents WHERE school_id = $1 LIMIT 1`,
        [schoolId],
      )
      const file = await store.read(rows[0]!.file_key)
      expect(file?.contentType).toBe('application/pdf')
      expect(file?.data.subarray(0, 8).toString()).toBe('%PDF-1.4')
      expect(await writePlaceholderFiles(app(), schoolId, dir)).toEqual({ written: 0, kept: 24, skipped: 0 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
