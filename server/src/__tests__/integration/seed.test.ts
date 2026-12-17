// The demo-school seed: Aarambh from server/db/seed/aarambh.json plus Test School B, loaded through withPlatform and
// withSchool as the app's own roles. Counts, idempotency and reset.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql, type SQL } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from '../../db/pool'
import { createPlatformDatabase, withSchool } from '../../db/school-scope'
import { readAarambh, TEST_SCHOOL_B } from '../../db/seed/demo'
import { loadSchool, RESET_KEEPS, RESET_TABLES, resetSchool, schoolIdFor } from '../../db/seed/load'
import { schoolTables } from './leak/leak-checks'
import { loadOnboardingFixture } from './leak/onboarding-fixture'
import { loadImportFixture } from './leak/import-fixture'
import { loadAttendanceFixture } from './leak/attendance-fixture'
import { loadAdmissionsFixture } from './leak/admissions-fixture'
import { loadHostelFixture } from './leak/hostel-fixture'
import { seedId } from '../../db/seed/ids'
import { takesPeriod } from '../../attendance/teaching'
import { approvedLeave } from '../../attendance/leave'
import { overviewOn } from '../../attendance/office'
import { sectionsMarked } from '@shared/attendance-office'
import { istDayOf } from '@shared/usage'
import { placeholderFilesDir, writePlaceholderFiles } from '../../db/seed/placeholder-files'
import { fixedClock } from '../../lib/clock'
import { isUuid } from '../../lib/uuid'
import { LocalFileStore } from '../../storage/local'
import { createTestSchema, type TestDatabase } from './test-db'
import { readAccount } from '../../fees/accounts'
import { feeYear } from '../../fees/setup'
import { syntheticSchool } from '../../db/seed/synthetic'
import { loadFeesFixture } from './leak/fees-fixture'
import { balancesFor } from '../../hr/balances'
import { currentHrStaff, ensureLeaveTypes, hrStaffById, leaveTypesOf, yearContaining } from '../../hr/common'
import { staffOnFullDayLeave } from '../../hr/leave'

let db: TestDatabase
const app = () => createDatabase(db.appPool)
const platform = () => createPlatformDatabase(db.platformPool)
const aarambh = readAarambh()
const NOW = new Date('2026-10-03T04:30:00.000Z')

const AARAMBH_COUNTS = {
  academic_years: 3,
  classes: 10, // classes 1–10 (the sample sections are in 6, 8, 9 and 10; Prompt 14 adds the rest of the school)
  subjects: 10,
  bell_periods: 8,
  staff: 36,
  // The four sample sections, and the rest of the school on paper (Prompt 14: they take head counts).
  sections: 32,
  students: 160,
  guardians: 299,
  student_guardians: 306, // every guardian link in the mock (most children have two; siblings share parents)
  enrolments: 160,
  // The student file (Prompt 9): the mock's office notes, a health record per student, four document rows each.
  student_notes: 179,
  student_health: 160,
  student_documents: 640,
  // Attendance (Prompt 13): 60 school days of morning registers and today's for four sections, plus Priya's P2 9-B
  // and P3 8-A today; one mark per student per register.
  attendance_registers: 246,
  attendance_marks: 9840,
  // Prompt 14: today's head counts (every section on paper but 9-C and 3-B), four earlier corrections, three leave
  // requests (Rahul's two, Kiara's), and 61 days of check-ins for 36 staff, less the transport crew's nine days of
  // September (Prompt 29: theirs come from the bus log and aren't in yet, which the payroll run flags).
  section_headcounts: 26,
  attendance_corrections: 4,
  student_leave_requests: 3,
  staff_attendance: 2178,
  // Payroll (Prompt 29): five templates with a version each, a structure per person, Kiran's advance, and July and
  // August as history runs with 36 payslips each (4 earning lines; PF and PT for all, TDS for those who pay it).
  salary_templates: 5,
  salary_template_versions: 5,
  staff_salary_structures: 36,
  staff_loans: 1,
  payroll_runs: 2,
  payslips: 72,
  payroll_adjustments: 0,
  // Staff leave and claims (Prompt 28): four leave types; the mock's seven requests (four approved, five working
  // days between them) and eight claims; the balance ledger: a grant per person and type (36 × 3), the approved
  // requests' four debits, and an opening adjustment wherever the mock's balance isn't the whole quota.
  leave_types: 4,
  staff_leave_requests: 7,
  staff_leave_days: 5,
  leave_balance_entries: 200,
  staff_claims: 8,
  // Fees (Prompt 16): Classes 1–10 this year and last (4 heads, 3 terms each), six routes and 77 riders, two one-time
  // heads, five concession rules, an account per student; the ledger holds 3 charges each, the sibling discount for
  // 4 younger children and 3 merit scholarships (3 instalments each), and the mock's 335 payments.
  fee_structures: 20,
  fee_heads: 80,
  instalments: 60,
  route_fees: 6,
  student_routes: 77,
  one_time_heads: 2,
  concession_rules: 5,
  fee_accounts: 160,
  ledger_entries: 836,
}

/** A lead with a note and a visit at the school (native app Phase 4), written by a new user of no school. */
async function loadAdmissions(schoolId: string) {
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO users (id, name, email) VALUES (gen_random_uuid(), 'Admissions Writer', gen_random_uuid() || '@adm.test')
     RETURNING id`,
  )
  await loadAdmissionsFixture(db.pool, schoolId, rows[0]!.id)
}

async function tableCounts(schoolId: string) {
  const { rows } = await db.pool.query(
    `SELECT t, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I WHERE school_id = %L', t, $1::text), false, true, '')))[1]::text::int AS n
       FROM unnest(ARRAY['academic_years','classes','subjects','bell_periods','staff','staff_documents','sections','students','guardians','student_guardians','enrolments','student_notes','student_health','student_documents','attendance_registers','attendance_marks','section_headcounts','attendance_corrections','student_leave_requests','staff_attendance','leave_types','staff_leave_requests','staff_leave_days','leave_balance_entries','staff_claims','salary_templates','salary_template_versions','staff_salary_structures','staff_loans','payroll_runs','payslips','payroll_adjustments','fee_structures','fee_heads','instalments','route_fees','student_routes','one_time_heads','concession_rules','fee_accounts','ledger_entries','audit_log']) AS t`,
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
  }, 30_000) // the whole demo school, now with its fees and circulars: seconds on a busy machine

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

  it("carries the mock's attendance: today's registers, Priya's period registers, Ananya, Kiara, the streak", async () => {
    const schoolId = schoolIdFor('aarambh')
    await withSchool(app(), schoolId, async ({ tx }) => {
      const today = await tx.execute(sql`
        SELECT c.name || '-' || sec.name AS section, r.period, r.submitted_by_name AS by,
               to_char(r.submitted_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS at, count(m.*)::int AS marks
          FROM attendance_registers r
          JOIN sections sec ON sec.id = r.section_id JOIN classes c ON c.id = sec.class_id
          JOIN attendance_marks m ON m.register_id = r.id
         WHERE r.register_date = '2026-09-10'
         GROUP BY 1, 2, 3, 4 ORDER BY 1, 2 NULLS FIRST`)
      expect(today.rows).toEqual([
        { section: '10-A', period: null, by: 'Priya Sharma', at: '08:55', marks: 40 },
        { section: '6-B', period: null, by: expect.any(String), at: '09:10', marks: 40 },
        { section: '8-A', period: null, by: expect.any(String), at: '09:02', marks: 40 },
        { section: '8-A', period: 3, by: 'Priya Sharma', at: '10:05', marks: 40 },
        { section: '9-B', period: null, by: expect.any(String), at: '08:50', marks: 40 },
        { section: '9-B', period: 2, by: 'Priya Sharma', at: '09:20', marks: 40 },
      ])
      const statusOn = async (admissionOrName: SQL, date: string) =>
        (
          await tx.execute<{ status: string }>(sql`
            SELECT m.status FROM attendance_marks m
              JOIN attendance_registers r ON r.id = m.register_id AND r.period IS NULL
              JOIN students s ON s.id = m.student_id
             WHERE r.register_date = ${date} AND ${admissionOrName}`)
        ).rows.map((r) => r.status)
      expect(await statusOn(sql`s.first_name = 'Ananya' AND s.last_name = 'Sharma'`, '2026-09-10')).toEqual(['absent'])
      expect(await statusOn(sql`s.admission_no = 'APS-2017-0412'`, '2026-09-10')).toEqual(['present'])
      // Kiara Agarwal, 10-A roll 22, on approved leave today.
      const kiara = await tx.execute<{ status: string }>(sql`
        SELECT m.status FROM attendance_marks m
          JOIN attendance_registers r ON r.id = m.register_id AND r.period IS NULL AND r.register_date = '2026-09-10'
          JOIN enrolments e ON e.student_id = m.student_id AND e.status = 'active' AND e.roll_no = 22
          JOIN sections sec ON sec.id = e.section_id AND sec.id = r.section_id AND sec.room = 'Room 204'`)
      expect(kiara.rows).toEqual([{ status: 'leave' }])
      // The three 10-A absent-streak students: absent on each of the last three school days and today.
      const streak = await tx.execute<{ roll_no: number; days: number }>(sql`
        SELECT e.roll_no, count(*)::int AS days FROM attendance_marks m
          JOIN attendance_registers r ON r.id = m.register_id AND r.period IS NULL
          JOIN enrolments e ON e.student_id = m.student_id AND e.status = 'active'
          JOIN sections sec ON sec.id = e.section_id AND sec.room = 'Room 204'
         WHERE m.status = 'absent' AND e.roll_no IN (5, 18, 33)
           AND r.register_date IN (SELECT DISTINCT register_date FROM attendance_registers
                                    ORDER BY register_date DESC LIMIT 4)
         GROUP BY 1 ORDER BY 1`)
      expect(streak.rows).toEqual([
        { roll_no: 5, days: 4 },
        { roll_no: 18, days: 4 },
        { roll_no: 33, days: 4 },
      ])
    })
  })

  it("carries the office's day and the families' leave (Prompt 14): 30 of 32 sections marked, Rahul, Kiara, Priya", async () => {
    const schoolId = schoolIdFor('aarambh')
    const overview = await withSchool(app(), schoolId, (scope) => overviewOn(scope, '2026-09-10'))
    expect(sectionsMarked(overview.sections)).toEqual({ marked: 30, total: 32 })
    expect(overview.sections.filter((s) => !s.morning && !s.headcount).map((s) => s.section.label)).toEqual([
      '3-B',
      '9-C',
    ])
    // Ananya is absent today; the three 10-A streak students too.
    expect(overview.absentees.map((a) => a.student.firstName)).toContain('Ananya')
    await withSchool(app(), schoolId, async (scope) => {
      const { rows } = await scope.tx.execute<{ name: string; from: string; status: string; by: string | null }>(sql`
        SELECT s.first_name AS name, l.from_date::text AS from, l.status, l.decided_by_name AS by
          FROM student_leave_requests l JOIN students s ON s.id = l.student_id ORDER BY l.from_date`)
      expect(rows).toEqual([
        { name: 'Rahul', from: '2026-08-12', status: 'pending', by: null },
        { name: 'Rahul', from: '2026-08-27', status: 'approved', by: 'Priya Sharma' },
        { name: 'Kiara', from: '2026-09-10', status: 'approved', by: 'Priya Sharma' },
      ])
      // Kiara's approved leave pre-fills Priya's period registers today (ATT-2), from the database now.
      const leave = await approvedLeave(scope, [seedId('aarambh', 'student:stu-10a-22')], '2026-09-10')
      expect(leave).toEqual([
        {
          studentId: seedId('aarambh', 'student:stu-10a-22'),
          reason: 'Family function',
          note: 'Family wedding in Hubballi',
        },
      ])
      const priya = await scope.tx.execute<{ status: string; check_in: string; source: string }>(sql`
        SELECT a.status, to_char(a.check_in, 'HH24:MI') AS check_in, a.source FROM staff_attendance a
          JOIN staff st ON st.id = a.staff_id WHERE st.name = 'Priya Sharma' AND a.attendance_date = '2026-09-10'`)
      expect(priya.rows).toEqual([{ status: 'present', check_in: '08:21', source: 'app' }])
    })
  })

  it("carries staff leave and claims (Prompt 28): the mock's balances as a ledger, its requests and its claims", async () => {
    const schoolId = schoolIdFor('aarambh')
    await withSchool(app(), schoolId, async (scope) => {
      const year = (await yearContaining(scope, '2026-09-10'))!
      const types = await leaveTypesOf(scope)
      expect(types.map((t) => [t.code, t.quotaHalfDays])).toEqual([
        ['CL', 24],
        ['SL', 20],
        ['EL', 30],
        ['LOP', null],
      ])
      const priya = (await hrStaffById(scope, seedId('aarambh', 'staff:stf-priya')))!
      // The mock's Priya: CL 8 of 12, SL 10 of 10, EL 11 of 15, with nothing waiting.
      const balances = await balancesFor(scope, year, types, [priya])
      expect(balances.map((b) => [b.typeCode, b.availableHalfDays, b.entitledHalfDays, b.pendingHalfDays])).toEqual([
        ['CL', 16, 24, 0],
        ['SL', 20, 20, 0],
        ['EL', 22, 30, 0],
      ])
      // Her two approved casual leaves are debits; the rest of what she had used came before ZoCampus.
      const { rows: entries } = await scope.tx.execute<{ kind: string; half_days: number }>(sql`
        SELECT e.kind, e.half_days FROM leave_balance_entries e JOIN leave_types t ON t.id = e.leave_type_id
         WHERE e.staff_id = ${priya.id} AND t.code = 'CL' ORDER BY e.kind, e.half_days`)
      expect(entries.map((e) => [e.kind, Number(e.half_days)])).toEqual([
        ['adjustment', -4],
        ['grant', 24],
        ['leave', -2],
        ['leave', -2],
      ])
      // Every staff member's balance is what the mock says is left: never negative, never above the quota.
      const everyone = await balancesFor(scope, year, types, await currentHrStaff(scope))
      expect(everyone).toHaveLength(36 * 3)
      expect(everyone.every((b) => b.availableHalfDays >= 0 && b.availableHalfDays <= b.entitledHalfDays)).toBe(true)
      const { rows: requests } = await scope.tx.execute<{ name: string; code: string; days: number }>(sql`
        SELECT st.name, t.code, r.half_days AS days FROM staff_leave_requests r
          JOIN staff st ON st.id = r.staff_id JOIN leave_types t ON t.id = r.leave_type_id
         WHERE r.status = 'pending' ORDER BY r.from_date`)
      expect(requests.map((r) => [r.name, r.code, Number(r.days)])).toEqual([
        ['Ravi Kumar', 'SL', 2],
        ['Anitha Rao', 'CL', 4],
      ])
      // Sanjay is on approved leave on the demo's day: the timetable's cover list and staff attendance read it.
      expect(await staffOnFullDayLeave(scope, '2026-09-10')).toEqual([seedId('aarambh', 'staff:stf-sanjay')])
      const { rows: claims } = await scope.tx.execute<{
        claim_no: number
        status: string
        amount_paise: string
        payout: string | null
      }>(sql`SELECT claim_no, status, amount_paise, payout FROM staff_claims ORDER BY claim_no`)
      expect(claims.map((c) => [Number(c.claim_no), c.status, Number(c.amount_paise), c.payout])).toEqual([
        [19, 'rejected', 240_000, null],
        [30, 'paid', 54_000, 'payroll'],
        [31, 'paid', 64_000, 'payroll'],
        [32, 'approved', 230_000, null],
        [33, 'submitted', 96_000, null],
        [34, 'submitted', 185_000, null],
        [35, 'submitted', 149_900, null],
        [36, 'approved', 125_000, null],
      ])
      // A bill's key is inside the school's own claims prefix.
      const { rows: keys } = await scope.tx.execute<{ receipt_key: string }>(
        sql`SELECT receipt_key FROM staff_claims WHERE receipt_key IS NOT NULL`,
      )
      expect(keys.length).toBe(7)
      expect(keys.every((k) => k.receipt_key.startsWith(`schools/${schoolId}/claims/`))).toBe(true)
    })
  })

  it('carries payroll (Prompt 29): structures since April, July and August paid and locked, September still to run', async () => {
    const schoolId = schoolIdFor('aarambh')
    const one = async <T>(text: string, values: unknown[] = []) => (await db.pool.query(text, values)).rows as T[]
    // Priya: TGT on a basic of ₹52,000 with ₹2,000 TDS, in force since April.
    expect(
      await one(
        `SELECT t.key, s.effective_month, s.basic_pay_paise::int AS basic, s.tds_monthly_paise::int AS tds
           FROM staff_salary_structures s JOIN salary_templates t ON t.id = s.template_id
          WHERE s.school_id = $1 AND s.staff_id = $2`,
        [schoolId, seedId('aarambh', 'staff:stf-priya')],
      ),
    ).toEqual([{ key: 'tgt', effective_month: '2026-04', basic: 5_200_000, tds: 200_000 }])
    // July and August: history, published, each run the sum of its payslips; the mock's ₹21,12,400 a month.
    expect(
      await one(
        `SELECT r.month, r.origin, r.status, r.headcount, r.net_paise::bigint::text AS net, r.pay_date::text AS pay_date,
                r.locked_by_name, (SELECT sum(p.net_paise)::text FROM payslips p WHERE p.run_id = r.id) AS slips
           FROM payroll_runs r WHERE r.school_id = $1 ORDER BY r.month`,
        [schoolId],
      ),
    ).toEqual([
      {
        month: '2026-07',
        origin: 'history',
        status: 'published',
        headcount: 36,
        net: '211240000',
        pay_date: '2026-07-31',
        locked_by_name: 'Shalini Kamath',
        slips: '211240000',
      },
      {
        month: '2026-08',
        origin: 'history',
        status: 'published',
        headcount: 36,
        net: '211240000',
        pay_date: '2026-08-31',
        locked_by_name: 'Shalini Kamath',
        slips: '211240000',
      },
    ])
    // Priya's August payslip is the mock's: ₹79,600 less ₹4,000 is ₹75,600, and its lines add up to it.
    expect(
      await one(
        `SELECT p.gross_paise::int AS gross, p.deductions_paise::int AS deductions, p.net_paise::int AS net,
                (SELECT sum(CASE l.kind WHEN 'earning' THEN l.amount_paise ELSE -l.amount_paise END)::int
                   FROM payslip_lines l WHERE l.payslip_id = p.id) AS lines
           FROM payslips p WHERE p.school_id = $1 AND p.staff_id = $2 AND p.month = '2026-08'`,
        [schoolId, seedId('aarambh', 'staff:stf-priya')],
      ),
    ).toEqual([{ gross: 7_960_000, deductions: 400_000, net: 7_560_000, lines: 7_560_000 }])
    // Kiran's advance: ₹6,000, ₹2,000 a month from September.
    expect(
      await one(
        `SELECT principal_paise::int AS p, instalment_paise::int AS i, start_month FROM staff_loans WHERE school_id = $1`,
        [schoolId],
      ),
    ).toEqual([{ p: 600_000, i: 200_000, start_month: '2026-09' }])
    // Without the sealing key (this test's loader has none) no bank account is loaded: never a number in clear.
    expect(await one(`SELECT count(*)::int AS n FROM staff_bank_accounts WHERE school_id = $1`, [schoolId])).toEqual([
      { n: 0 },
    ])
    // Test School B: a structure for each of its four staff, nothing run.
    expect(
      await one(
        `SELECT (SELECT count(*)::int FROM staff_salary_structures WHERE school_id = $1) AS structures,
                (SELECT count(*)::int FROM payroll_runs WHERE school_id = $1) AS runs`,
        [schoolIdFor('test-school-b')],
      ),
    ).toEqual([{ structures: 4, runs: 0 }])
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
  }, 30_000) // reloads the whole demo school: seconds on a busy machine (Prompt 23 added its messages and PTM)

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
  }, 30_000) // a reset and reload of the whole demo school (Prompt 24 added homework and plans)

  it('reset deletes only that school, keeps its audit log, and the seed restores it', async () => {
    const schoolId = schoolIdFor('aarambh')
    const bBefore = await tableCounts(schoolIdFor('test-school-b'))
    // A lead with a note and a visit (native app Phase 4): the reset empties those too (migration 0046).
    await loadAdmissions(schoolId)
    // A hostel building with a floor, room, bed, warden, boarder and a night's roll call (Dec 2026): emptied under the
    // same purge (migrations 0051 to 0053).
    await loadHostelFixture(db.pool, schoolId)
    const deleted = await resetSchool(app(), schoolId)
    expect(deleted).toMatchObject({ students: 160, guardians: 299, staff: 36, enrolments: 160 })
    expect(deleted).toMatchObject({ admission_visits: 1, admission_lead_notes: 1, admission_leads: 1 })
    expect(deleted).toMatchObject({
      hostel_rollcall_corrections: 1,
      hostel_rollcall_marks: 1,
      hostel_rollcall_submissions: 1,
      hostel_rollcalls: 1,
      hostel_allotments: 1,
      hostel_wardens: 1,
      hostel_beds: 1,
      hostel_rooms: 1,
      hostel_floors: 1,
      hostel_buildings: 1,
    })
    const emptied = await tableCounts(schoolId)
    expect(Object.entries(emptied).filter(([t, n]) => t !== 'audit_log' && n !== 0)).toEqual([])
    const { rows: admissionsLeft } = await db.pool.query(
      `SELECT (SELECT count(*) FROM admission_leads WHERE school_id = $1)::int AS leads,
              (SELECT count(*) FROM admission_lead_notes WHERE school_id = $1)::int AS notes,
              (SELECT count(*) FROM admission_visits WHERE school_id = $1)::int AS visits`,
      [schoolId],
    )
    expect(admissionsLeft[0]).toEqual({ leads: 0, notes: 0, visits: 0 })
    expect(emptied.audit_log).toBe(2)
    expect(await tableCounts(schoolIdFor('test-school-b'))).toEqual(bBefore)

    const reloaded = await loadSchool(app(), platform(), aarambh, { now: NOW })
    expect(reloaded.counts).toMatchObject({ ...AARAMBH_COUNTS, audit_log: 3 })

    // The seed's own reset: delete and reload in one transaction.
    const again = await loadSchool(app(), platform(), aarambh, { now: NOW, reset: true })
    expect(again.deleted).toMatchObject({ students: 160, guardians: 299 })
    expect(again.counts).toMatchObject({ ...AARAMBH_COUNTS, audit_log: 4 })
  }, 90_000) // a reset (~3 s) and two whole demo seeds (~11 s, ~14 s) took ~28 s alone on the dev machine (Dec 2026)

  it('the app deletes an admissions lead or visit only inside a reset’s purge (migration 0046)', async () => {
    const schoolId = schoolIdFor('aarambh')
    await loadAdmissions(schoolId)
    for (const table of ['admission_visits', 'admission_leads']) {
      const refused = await withSchool(app(), schoolId, ({ tx }) => tx.execute(sql.raw(`DELETE FROM ${table}`))).then(
        () => null,
        (e: unknown) => e,
      )
      expect(refused, table).toBeInstanceOf(Error)
    }
    // Inside the purge (the demo school's records aren't real), the same deletes go through.
    await withSchool(app(), schoolId, async ({ tx }) => {
      await tx.execute(sql`SELECT set_config('app.year_purge', ${schoolId}, true)`)
      await tx.execute(sql`DELETE FROM admission_visits`)
      await tx.execute(sql`DELETE FROM admission_lead_notes`)
      await tx.execute(sql`DELETE FROM admission_leads`)
    })
    const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM admission_leads WHERE school_id = $1', [
      schoolId,
    ])
    expect(rows[0].n).toBe(0)
  })

  it('the app deletes a hostel building, floor, room, bed, allotment or roll call only inside a reset’s purge; a warden any time (0051-0053)', async () => {
    const schoolId = schoolIdFor('aarambh')
    await loadHostelFixture(db.pool, schoolId)
    const guarded = [
      'hostel_rollcall_corrections',
      'hostel_rollcall_marks',
      'hostel_rollcall_submissions',
      'hostel_rollcalls',
      'hostel_allotments',
      'hostel_beds',
      'hostel_rooms',
      'hostel_floors',
      'hostel_buildings',
    ]
    for (const table of guarded) {
      const refused = await withSchool(app(), schoolId, ({ tx }) => tx.execute(sql.raw(`DELETE FROM ${table}`))).then(
        () => null,
        (e: unknown) => e,
      )
      expect(refused, table).toBeInstanceOf(Error)
    }
    // Removing a warden is an ordinary write.
    await withSchool(app(), schoolId, ({ tx }) => tx.execute(sql`DELETE FROM hostel_wardens`))
    await withSchool(app(), schoolId, async ({ tx }) => {
      await tx.execute(sql`SELECT set_config('app.year_purge', ${schoolId}, true)`)
      for (const table of guarded) await tx.execute(sql.raw(`DELETE FROM ${table}`))
    })
    const { rows } = await db.pool.query(
      `SELECT (SELECT count(*) FROM hostel_buildings WHERE school_id = $1)::int AS buildings,
              (SELECT count(*) FROM hostel_wardens WHERE school_id = $1)::int AS wardens`,
      [schoolId],
    )
    expect(rows[0]).toEqual({ buildings: 0, wardens: 0 })
  })
})

describe('fees (Prompt 16): the demo school’s accounts are the mock’s', () => {
  const schoolId = schoolIdFor('aarambh')
  const student = (key: string) => seedId('aarambh', `student:${key}`)
  /** The mock's today (10 Sep 2026), so Term 3 (15 Sep) is still due. */
  const read = (key: string) =>
    withSchool(app(), schoolId, async (scope) =>
      readAccount(scope, student(key), (await feeYear(scope))!, '2026-09-10'),
    )
  const rupees = (n: number) => n * 100

  it('Rahul: ₹60,000 a year (Tuition 40,000, Transport 10,000, Activities 5,000, Exam 5,000), ₹40,000 paid, ₹20,000 due on 15 Sep', async () => {
    const rahul = (await read('stu-rahul'))!
    expect(rahul.heads.map((h) => [h.name, h.amountPaise])).toEqual([
      ['Tuition', rupees(40_000)],
      ['Transport', rupees(10_000)],
      ['Activities', rupees(5_000)],
      ['Exam', rupees(5_000)],
    ])
    expect(rahul).toMatchObject({
      annualFeePaise: rupees(60_000),
      paidPaise: rupees(40_000),
      balancePaise: rupees(20_000),
    })
    expect(rahul.concessions).toEqual([])
    expect(rahul.instalments.map((i) => [i.name, i.dueDate, i.amountPaise, i.status, i.paidOn])).toEqual([
      ['Term 1', '2026-06-10', rupees(20_000), 'paid', '2026-06-10'],
      ['Term 2', '2026-07-10', rupees(20_000), 'paid', '2026-07-10'],
      ['Term 3', '2026-09-15', rupees(20_000), 'due', null],
    ])
    // Paid before ZoCampus: imported payments, labelled, never receipts.
    expect(
      rahul.ledger
        .filter((e) => e.type === 'imported_payment')
        .map((e) => [e.effectiveOn, e.amountPaise, e.description]),
    ).toEqual([
      ['2026-06-10', -rupees(20_000), 'Term 1 · paid before ZoCampus'],
      ['2026-07-10', -rupees(20_000), 'Term 2 · paid before ZoCampus'],
    ])
  })

  it('Ananya: ₹45,000 after the ₹3,000 sibling discount, in three terms of ₹15,000', async () => {
    const ananya = (await read('stu-ananya'))!
    expect(ananya.heads.reduce((s, h) => s + h.amountPaise, 0)).toBe(rupees(48_000))
    expect(ananya.concessions).toEqual([{ name: 'Sibling discount', amountPaise: rupees(3_000) }])
    expect(ananya.annualFeePaise).toBe(rupees(45_000))
    expect(ananya.instalments.map((i) => i.amountPaise)).toEqual([rupees(15_000), rupees(15_000), rupees(15_000)])
  })

  it('the whole school matches the mock (₹78,43,000 a year, ₹54,75,400 paid, ₹23,67,600 due), and every balance is the sum of its ledger', async () => {
    const { rows } = await db.pool.query<{ student_id: string }>(
      `SELECT student_id FROM fee_accounts WHERE school_id = $1`,
      [schoolId],
    )
    expect(rows).toHaveLength(160)
    let annual = 0
    let paid = 0
    let due = 0
    await withSchool(app(), schoolId, async (scope) => {
      const year = (await feeYear(scope))!
      for (const r of rows) {
        const a = (await readAccount(scope, r.student_id, year, '2026-09-10'))!
        annual += a.annualFeePaise
        paid += a.paidPaise
        due += a.balancePaise
        expect(a.balancePaise).toBe(a.ledger.reduce((s, e) => s + e.amountPaise, 0))
      }
    })
    expect({ annual, paid, due }).toEqual({
      annual: rupees(78_43_000),
      paid: rupees(54_75_400),
      due: rupees(23_67_600),
    })
    const [sum] = (
      await db.pool.query(`SELECT sum(amount_paise)::bigint AS s FROM ledger_entries WHERE school_id = $1`, [schoolId])
    ).rows
    expect(Number(sum.s)).toBe(due)
  }, 30_000) // 160 accounts read back with their payments: seconds on a busy machine

  it('a reset of a school whose ledger is real money fails and changes nothing', async () => {
    const live = await loadSchool(
      app(),
      platform(),
      syntheticSchool({ key: 'fees-live', name: 'Fees Live', students: 4, lifecycleState: 'live' }),
      { now: NOW },
    )
    await loadFeesFixture(app(), live.schoolId)
    const before = await tableCounts(live.schoolId)
    const error = await resetSchool(app(), live.schoolId).catch((e: unknown) => e)
    expect((error as { cause?: { code?: string } }).cause?.code).toBe('23001')
    expect(await tableCounts(live.schoolId)).toEqual(before)
  })
})

describe('reset covers every school table (found missing in Prompt 11)', () => {
  it('a reset succeeds for a school with onboarding rows (holidays, templates, number series, setup steps)', async () => {
    const { schoolId } = await loadSchool(app(), platform(), TEST_SCHOOL_B, { now: NOW })
    // What onboarding (create_school) and the school's own setup wizard leave behind, as the superuser, and a
    // committed import batch (Prompt 10).
    await loadOnboardingFixture(db.pool, schoolId)
    await loadImportFixture(app(), schoolId, '0192f000-0000-7000-8000-0000000000ee')
    // A register with a mark and a correction (Prompt 13).
    await loadAttendanceFixture(app(), schoolId, '0192f000-0000-7000-8000-0000000000ee')
    const reset = await loadSchool(app(), platform(), TEST_SCHOOL_B, { now: NOW, reset: true })
    expect(reset.deleted).toMatchObject({
      holidays: 2,
      message_templates: 1,
      school_setup_steps: 2,
      import_batches: 1,
      import_rows: 1,
      import_records: 1,
      attendance_registers: 1,
      attendance_marks: 1,
      attendance_corrections: 1,
      section_headcounts: 1,
      student_leave_requests: 1,
      staff_attendance: 1,
    })
    // Import history goes with the people it created: no batch is left that an undo could act on.
    for (const table of [
      'holidays',
      'message_templates',
      'school_setup_steps',
      'import_batches',
      'import_rows',
      'import_records',
      'attendance_registers',
      'attendance_marks',
      'attendance_corrections',
      'section_headcounts',
      'student_leave_requests',
      'staff_attendance',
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
  }, 30_000) // a reset and reload of the whole demo school (Prompt 24 added homework and plans)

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

  it('every seeded school gets the whole default table: 6 roles × 11 modules × 3 levels, 4 fields × 6 roles', async () => {
    for (const key of ['aarambh', 'test-school-b']) {
      const { rows } = await db.pool.query(
        `SELECT (SELECT count(*)::int FROM role_permissions WHERE school_id = $1) AS cells,
                (SELECT count(*)::int FROM role_permissions WHERE school_id = $1 AND allowed) AS granted,
                (SELECT count(*)::int FROM field_permissions WHERE school_id = $1) AS fields`,
        [schoolIdFor(key)],
      )
      // granted: the mock's table has 60 ticks (principal 17, admin 18, accountant 7, teacher 7, counsellor 5, parent 6),
      // plus Hostel's 4 (migration 0051: principal view, admin view and edit, accountant view).
      expect(rows[0]).toEqual({ cells: 198, granted: 64, fields: 24 })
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
  }, 30_000) // resets and re-seeds the whole demo school (fees, the counter, circulars): seconds on a busy machine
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
  }, 30_000) // resets and re-seeds the whole demo school (fees, the counter, circulars): seconds on a busy machine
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
  }, 30_000) // reloads the whole demo school: seconds on a busy machine (Prompt 23 added its messages and PTM)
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

// Last in the file: it adds a seed run to Aarambh's audit log, which the reset tests above count.
describe('attendance on a re-seed (Prompt 13)', () => {
  it("Priya takes her P2, P3, P6, P7 and P8 on Thursday 10 Sep by the seeded timetable, and nobody else's", async () => {
    const schoolId = schoolIdFor('aarambh')
    const priya = seedId('aarambh', 'staff:stf-priya')
    const section = (key: string) => seedId('aarambh', `section:2026-27:${key}`)
    await withSchool(app(), schoolId, async (scope) => {
      const takes = (key: string, period: number) => takesPeriod(scope, priya, section(key), '2026-09-10', period)
      expect(await takes('sec-9b', 2)).toBe('lesson')
      expect(await takes('sec-8a', 3)).toBe('lesson')
      expect(await takes('sec-10a', 6)).toBe('lesson')
      expect(await takes('sec-9b', 7)).toBe('lesson')
      expect(await takes('sec-8a', 8)).toBe('lesson')
      expect(await takes('sec-9b', 1)).toBeNull()
      expect(await takes('sec-6b', 7)).toBeNull()
      expect(await takesPeriod(scope, priya, section('sec-9b'), '2026-09-11', 7)).toBeNull() // a Friday
    })
  })

  it('a re-seed keeps a mark a correction changed (the correction row and the mark still agree)', async () => {
    const schoolId = schoolIdFor('aarambh')
    const registerId = seedId('aarambh', 'attendance-register:sec-10a:2026-09-10:day')
    const studentId = seedId('aarambh', 'student:stu-rahul')
    const changed = await db.pool.query(
      `UPDATE attendance_marks SET status = 'late' WHERE register_id = $1 AND student_id = $2`,
      [registerId, studentId],
    )
    expect(changed.rowCount).toBe(1)
    await loadSchool(app(), platform(), aarambh, { now: NOW })
    const { rows } = await db.pool.query(
      'SELECT status FROM attendance_marks WHERE school_id = $1 AND register_id = $2 AND student_id = $3',
      [schoolId, registerId, studentId],
    )
    expect(rows).toEqual([{ status: 'late' }])
  }, 30_000) // reloads the whole demo school: seconds on a busy machine (Prompt 23 added its messages and PTM)
})

describe('exams and report cards (Prompts 25 and 26)', () => {
  const schoolId = schoolIdFor('aarambh')
  const examId = (key: string) => seedId('aarambh', `exam:${key}`)
  const rahul = seedId('aarambh', 'student:stu-rahul')
  const cards = async (key: string) =>
    (
      await db.pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM report_cards WHERE school_id = $1 AND exam_id = $2 AND is_current AND version = 1',
        [schoolId, examId(key)],
      )
    ).rows[0]!.n

  it('the June Class Test and Unit Test 1 are published with a frozen card per student; nobody was notified', async () => {
    const { rows } = await db.pool.query(
      `SELECT e.name, e.status, e.published_on::text AS on,
              (SELECT array_agg(DISTINCT p.status) FROM exam_papers p WHERE p.exam_id = e.id) AS papers
         FROM exams e WHERE e.school_id = $1 ORDER BY e.name`,
      [schoolId],
    )
    expect(rows).toEqual([
      { name: 'June Class Test', status: 'published', on: '2026-07-03', papers: ['published'] },
      { name: 'Mid-term Examination', status: 'marks_entry', on: null, papers: ['draft', 'submitted'] },
      { name: 'Unit Test 1', status: 'published', on: '2026-08-28', papers: ['published'] },
    ])
    expect([await cards('ex-ct1'), await cards('ex-ut1'), await cards('ex-mid')]).toEqual([160, 160, 0])
    const notices = await db.pool.query(
      `SELECT 1 FROM notifications WHERE school_id = $1 AND title_key = 'notice.results'`,
      [schoolId],
    )
    expect(notices.rowCount).toBe(0)
  })

  it('the Mid-term opens with 17 papers submitted by their teachers and 7 still with theirs (10-A Maths is Priya’s)', async () => {
    const { rows } = await db.pool.query<{ status: string; n: number; named: number }>(
      `SELECT status, count(*)::int AS n, count(submitted_by)::int AS named FROM exam_papers
        WHERE exam_id = $1 GROUP BY status ORDER BY status`,
      [examId('ex-mid')],
    )
    expect(rows).toEqual([
      { status: 'draft', n: 7, named: 0 },
      { status: 'submitted', n: 17, named: 17 },
    ])
    const [priya] = (
      await db.pool.query(
        `SELECT p.status, (SELECT count(*)::int FROM marks m WHERE m.paper_id = p.id) AS entered
           FROM exam_papers p JOIN subjects s ON s.id = p.subject_id JOIN sections sec ON sec.id = p.section_id
           JOIN classes c ON c.id = sec.class_id
          WHERE p.exam_id = $1 AND s.code = 'MAT' AND c.name = '10' AND sec.name = 'A'`,
        [examId('ex-mid')],
      )
    ).rows
    expect(priya).toEqual({ status: 'draft', entered: 32 })
  })

  it('Rahul’s Unit Test 1 card is frozen as of 28 August: marks, rank, attendance, remark and names', async () => {
    const { rows } = await db.pool.query<{ data: Record<string, unknown> }>(
      'SELECT data FROM report_cards WHERE exam_id = $1 AND student_id = $2 AND is_current',
      [examId('ex-ut1'), rahul],
    )
    expect(rows[0]!.data).toMatchObject({
      school: { name: 'Aarambh Public School', board: 'CBSE', academicYear: '2026-27' },
      exam: { name: 'Unit Test 1', publishedOn: '2026-08-28' },
      student: { firstName: 'Rahul', lastName: 'Sharma', rollNo: 12, className: '10', sectionName: 'A' },
      guardians: { father: 'Suresh Sharma', mother: 'Kavita Sharma' },
      classTeacher: 'Priya Sharma',
      principal: 'Meera Nair',
      gradingScheme: 'cbse',
      total: 127,
      totalMax: 150,
      fullMax: 150,
      rank: 3,
      // 24 of the 40 in 10-A sat every paper and are ranked; the card says both.
      rankOf: 24,
      classSize: 40,
      attendance: { from: '2026-07-01', to: '2026-08-28', working: 50, attended: 46.5, pct: 93 },
      coScholastic: [
        { area: 'Work education', grade: 'A' },
        { area: 'Art education', grade: 'B' },
        { area: 'Health and physical education', grade: 'A' },
        { area: 'Discipline', grade: 'A' },
      ],
    })
    expect(String(rows[0]!.data.remark)).toMatch(/^Rahul has shown consistent improvement this term/)
    expect((rows[0]!.data.subjects as unknown[]).length).toBe(6)
  })

  it('a published exam seeded before report cards existed gets its cards on the next seed, and only then', async () => {
    // As a database migrated from before 0026 looks: the exam published, no cards (the demo is the one school whose
    // cards may be purged).
    const client = await db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(`SELECT set_config('app.exam_purge', $1, true)`, [schoolId])
      await client.query('DELETE FROM report_cards WHERE exam_id = $1', [examId('ex-ut1')])
      await client.query('COMMIT')
    } finally {
      client.release()
    }
    expect(await cards('ex-ut1')).toBe(0)
    await loadSchool(app(), platform(), aarambh, { now: NOW })
    expect([await cards('ex-ct1'), await cards('ex-ut1')]).toEqual([160, 160])
    // And once more changes nothing: one version each.
    await loadSchool(app(), platform(), aarambh, { now: NOW })
    const versions = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM report_cards WHERE school_id = $1',
      [schoolId],
    )
    expect(versions.rows[0]!.n).toBe(320)
  }, 60_000)

  it('a re-seed keeps what the exam cell has done since: an approved paper stays approved, a changed mark stays', async () => {
    const [paper] = (
      await db.pool.query<{ id: string }>(
        `SELECT id FROM exam_papers WHERE exam_id = $1 AND status = 'submitted' ORDER BY id LIMIT 1`,
        [examId('ex-mid')],
      )
    ).rows
    await db.pool.query(
      `UPDATE exam_papers SET status = 'approved', decided_at = now(), decided_by_role = 'admin' WHERE id = $1`,
      [paper!.id],
    )
    await loadSchool(app(), platform(), aarambh, { now: NOW })
    const after = await db.pool.query<{ status: string }>('SELECT status FROM exam_papers WHERE id = $1', [paper!.id])
    expect(after.rows).toEqual([{ status: 'approved' }])
  }, 30_000)
})

// After everything above (which counts exactly two seeded schools): one more school, loaded twice.
describe('db:seed onto a school that has written leave', () => {
  it("loads leave onto a school's own leave types when the API wrote them first", async () => {
    // A school that has already written leave (so its default types exist, under ids the seed can't derive).
    const base = syntheticSchool({ key: 'hr-late', name: 'HR Late', students: 2 })
    const { schoolId } = await loadSchool(app(), platform(), base, { now: NOW })
    const types = await withSchool(app(), schoolId, (scope) => ensureLeaveTypes(scope, fixedClock(NOW)))
    const casual = types.find((t) => t.code === 'CL')!
    await loadSchool(
      app(),
      platform(),
      {
        ...base,
        leaveTypes: [
          { code: 'CL', name: 'Casual leave', paid: true, quotaHalfDays: 24, carryForwardMaxHalfDays: 0, sortOrder: 1 },
        ],
        staffLeaveBalances: [{ staffKey: 'stf-t1', typeCode: 'CL', leftHalfDays: 20 }],
        staffLeaveRequests: [
          {
            key: 'lv-late',
            staffKey: 'stf-t1',
            typeCode: 'CL',
            firstDay: '2026-09-21',
            lastDay: '2026-09-21',
            reason: 'Personal work',
            status: 'approved',
            appliedOn: '2026-09-10',
            decidedByKey: 'stf-head',
          },
        ],
      },
      { now: NOW },
    )
    const { rows } = await db.pool.query<{ leave_type_id: string; kind: string; half_days: number }>(
      `SELECT leave_type_id, kind, half_days FROM leave_balance_entries WHERE school_id = $1 ORDER BY kind`,
      [schoolId],
    )
    // Everything names the type the school already had; the balance comes to the 10 days the seed says are left.
    expect(rows.every((r) => r.leave_type_id === casual.id)).toBe(true)
    expect(rows.map((r) => [r.kind, Number(r.half_days)])).toEqual([
      ['adjustment', -2],
      ['grant', 24],
      ['leave', -2],
    ])
    const { rows: kinds } = await db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM leave_types WHERE school_id = $1`,
      [schoolId],
    )
    expect(kinds[0]!.n).toBe(types.length)
  })
})

describe('payroll with the sealing key (Prompt 29)', () => {
  it('with the sealing key, the demo’s salary accounts are loaded sealed: 34 of 36, and September works out', async () => {
    const { AuthSecrets } = await import('../../auth/crypto')
    const { computeRun } = await import('../../payroll/calculate')
    const { openAccount } = await import('../../payroll/bank')
    const secrets = new AuthSecrets('seed-test-secret-at-least-32-bytes-long!')
    await loadSchool(app(), platform(), aarambh, { now: NOW, secrets })
    const schoolId = schoolIdFor('aarambh')
    const { rows } = await db.pool.query<{ staff_id: string; account_sealed: string; account_last4: string }>(
      `SELECT staff_id, account_sealed, account_last4 FROM staff_bank_accounts WHERE school_id = $1`,
      [schoolId],
    )
    expect(rows).toHaveLength(34)
    const seeded = aarambh.staffBankAccounts!
    for (const row of rows) {
      expect(seeded.some((b) => row.account_sealed.includes(b.accountNumber))).toBe(false)
      expect(openAccount(secrets, schoolId, row.staff_id, row.account_sealed).endsWith(row.account_last4)).toBe(true)
    }
    // September on the demo's day: 36 people; Priya's net is ₹75,600; six people are flagged (two without a bank
    // account, the two transport staff whose attendance isn't in, two with leave waiting) and Kiran's advance.
    const run = await withSchool(app(), schoolId, (scope) => computeRun(scope, '2026-09', '2026-09-10'))
    expect(run.headcount).toBe(36)
    expect(run.notOnPayroll).toEqual([])
    expect(run.rows.find((r) => r.staff.name === 'Priya Sharma')!.slip.netPaise).toBe(7_560_000)
    const flagged = (code: string) =>
      run.rows
        .filter((r) => r.exceptions.some((x) => x.code === code))
        .map((r) => r.staff.name)
        .sort()
    expect(flagged('bank_missing')).toEqual(['Neha Joshi', 'Prakash Naik'])
    expect(flagged('attendance_open')).toEqual(['Nagaraj K', 'Syed Imran'])
    expect(flagged('leave_pending')).toEqual(['Anitha Rao', 'Ravi Kumar'])
    expect(flagged('loan')).toEqual(['Kiran Kumar'])
    // Eight people lose a day or two to absences and unapproved leave; nobody is settled against July or August
    // (history: paid before ZoCampus, never worked out again).
    expect(run.rows.filter((r) => r.lop.lopHalfDays > 0)).toHaveLength(8)
    expect(run.rows.flatMap((r) => r.slip.lines).filter((l) => l.code === 'lop_trueup')).toEqual([])
    expect(run.netPaise).toBe(209_382_600)

    // Run, calculated and locked for real: the locked total of the 36 rows is the sum of the rows and of their lines,
    // counted in the database, and Priya's payslip is ₹75,600.
    const { fixedClock } = await import('../../lib/clock')
    const { calculateRun, createRun, lockRun } = await import('../../payroll/runs')
    const clock = fixedClock('2026-10-03T04:30:00.000Z')
    const actor = { userId: '019d4657-0000-7000-8000-00000000abcd', staffId: null, name: 'Seed Test' }
    const locked = await withSchool(app(), schoolId, async (scope) => {
      const made = await createRun(scope, clock, '2026-09', actor, '2026-09-10')
      const { detail } = await calculateRun(scope, clock, made.run.id!, actor, '2026-09-10')
      return lockRun(
        scope,
        clock,
        made.run.id!,
        { expectedDigest: detail.run.digest!, expectedNetPaise: detail.run.netPaise, expectedHeadcount: 36 },
        actor,
        '2026-09-10',
      )
    })
    expect(locked.detail.run).toMatchObject({
      status: 'locked',
      headcount: 36,
      netPaise: 209_382_600,
      payDate: '2026-09-30',
    })
    const [sums] = (
      await db.pool.query(
        `SELECT (SELECT count(*)::int FROM payslips WHERE run_id = $1) AS rows,
                (SELECT sum(net_paise)::text FROM payslips WHERE run_id = $1) AS net,
                (SELECT sum(CASE kind WHEN 'earning' THEN amount_paise ELSE -amount_paise END)::text
                   FROM payslip_lines WHERE run_id = $1) AS lines,
                (SELECT net_paise::text FROM payslips WHERE run_id = $1 AND staff_id = $2) AS priya`,
        [locked.detail.run.id, seedId('aarambh', 'staff:stf-priya')],
      )
    ).rows
    expect(sums).toEqual({ rows: 36, net: '209382600', lines: '209382600', priya: '7560000' })
    expect(locked.detail.rows.reduce((sum, r) => sum + r.netPaise, 0)).toBe(209_382_600)

    // Statutory (Prompt 30). The dated rules leave the total where Prompt 29 locked it: every seeded basic pay is at
    // or above the EPF wage ceiling in a full month and PF wages are basic pay, so the rule's 12% of the pay of the
    // month is what the template's 12% up to ₹1,800 was; the Karnataka slab is the template's threshold; nobody's
    // full pay is within the ESI ceiling. The month's statutory figures are its register's columns.
    const { statutoryMonth, form16List } = await import('../../payroll/statutory')
    const { planStatutoryFile } = await import('../../payroll/statutory-export')
    const { validateEcr } = await import('@shared/statutory')
    const figures = await withSchool(app(), schoolId, (scope) => statutoryMonth(scope, '2026-09'))
    const column = (pick: (r: (typeof locked.detail.rows)[number]) => number) =>
      locked.detail.rows.reduce((sum, r) => sum + pick(r), 0)
    expect(figures.state).toBe('final')
    expect(figures.months).toEqual(['2026-09', '2026-08', '2026-07'])
    expect(figures.epf.members).toBe(36)
    expect(figures.epf.employeePaise).toBe(column((r) => r.pfPaise))
    expect(figures.epf.employerPaise).toBe(figures.epf.employeePaise)
    expect(figures.esi).toMatchObject({ members: 0, employeePaise: 0 })
    expect(column((r) => r.esiPaise)).toBe(0)
    expect(figures.pt.amountPaise).toBe(column((r) => r.ptPaise))
    expect(figures.tds.amountPaise).toBe(column((r) => r.tdsPaise))
    expect(figures.tds).toEqual({ members: 20, amountPaise: 2_570_000 })
    // The school's own EPF rule (the pension share) is the one the month was locked with.
    expect(figures.origins.epf).toEqual({ origin: 'school', effectiveMonth: '2026-04' })
    expect(figures.rules.epf?.epsBp).toBe(833)
    // The two people the demo leaves without an identifier are exceptions, by name: never dropped.
    expect(figures.exceptions.map((x) => [x.code, x.staff?.name]).sort()).toEqual([
      ['pan_missing', 'Joseph Mathew'],
      ['uan_missing', 'Neha Joshi'],
    ])
    // The September ECR passes the format check under the month's own rule; 35 of 36 members are in it.
    const inSchool = <T>(fn: Parameters<typeof withSchool<T>>[2]) => withSchool(app(), schoolId, fn)
    const plan = await planStatutoryFile(inSchool, secrets, { kind: 'epf_ecr', runId: locked.detail.run.id! })
    let ecr = ''
    for await (const chunk of plan.body) ecr += chunk
    expect(plan).toMatchObject({ rows: 35, exceptions: 1, contains: 'full UAN' })
    expect(ecr.trimEnd().split('\r\n')).toHaveLength(35)
    expect(validateEcr(ecr, figures.rules.epf!)).toEqual([])
    // July and August (history) carry their statutory records too, as the mock paid them: ₹1,800 and ₹200 each.
    const [history] = (
      await db.pool.query(
        `SELECT count(*)::int AS rows, sum(s.pf_employee_paise)::text AS pf, sum(s.eps_employer_paise)::text AS eps,
                sum(s.epf_employer_paise)::text AS epf, sum(s.pt_paise)::text AS pt, sum(s.tds_paise)::text AS tds
           FROM payslip_statutory s JOIN payroll_runs r ON r.id = s.run_id
          WHERE s.school_id = $1 AND r.origin = 'history'`,
        [schoolId],
      )
    ).rows
    expect(history).toEqual({ rows: 72, pf: '12960000', eps: '9000000', epf: '3960000', pt: '1440000', tds: '5140000' })
    const form16 = await withSchool(app(), schoolId, (scope) => form16List(scope, undefined, '2026-09-10'))
    expect(form16).toMatchObject({ fy: '2026-27', monthsCovered: ['2026-07', '2026-08', '2026-09'] })
    expect(form16.rows.filter((r) => r.status === 'pan_missing').map((r) => r.staff.name)).toEqual(['Joseph Mathew'])
  }, 60_000) // re-seeds the whole demo school (about 12 s alone on the dev machine, Dec 2026), then a payroll run
})

describe('admissions field visits sample (native app Phase 4; local only, src/db/seed/admissions-demo.ts)', () => {
  const counts = async (schoolId: string) =>
    (
      await db.pool.query(
        `SELECT (SELECT count(*) FROM admission_leads WHERE school_id = $1)::int AS leads,
                (SELECT count(*) FROM admission_lead_notes WHERE school_id = $1)::int AS notes,
                (SELECT count(*) FROM admission_visits WHERE school_id = $1)::int AS visits,
                (SELECT settings::text FROM schools WHERE id = $1) AS settings`,
        [schoolId],
      )
    ).rows[0]

  it('Pilot School One: Admissions on, Kiran, Teacher One’s switch, leads and flagged visits; no other school touched', async () => {
    const { pilotSchool, PILOT_SCHOOL_KEY } = await import('../../db/seed/usage-demo')
    const { seedAdmissionsDemo } = await import('../../db/seed/admissions-demo')
    const { PasswordHasher } = await import('../../auth/password')
    const hasher = new PasswordHasher({ params: { ln: 10, r: 8, p: 1 } })
    const aarambhId = schoolIdFor('aarambh')
    const bId = schoolIdFor('test-school-b')
    const before = { aarambh: await counts(aarambhId), b: await counts(bId) }

    // The demo school is refused before anything is written (it stays on its mock data).
    await expect(
      seedAdmissionsDemo(app(), { schoolId: aarambhId, schoolKey: 'aarambh', now: NOW, hasher }),
    ).rejects.toThrow(/demo school/)

    const { schoolId } = await loadSchool(app(), platform(), pilotSchool(), { now: NOW })
    const input = { schoolId, schoolKey: PILOT_SCHOOL_KEY, now: NOW, hasher, staffPassword: 'demo-password-123' }
    expect(await seedAdmissionsDemo(app(), input)).toEqual({ leads: 14, visits: 9, notes: 4, photos: 2 })
    const first = await counts(schoolId)
    expect(first).toMatchObject({ leads: 14, notes: 4, visits: 9 })
    expect(JSON.parse(first.settings).modules).toMatchObject({ adm: true })
    // Idempotent: a second run leaves the same rows.
    await seedAdmissionsDemo(app(), input)
    expect(await counts(schoolId)).toEqual(first)
    // Nothing reached the other schools.
    expect({ aarambh: await counts(aarambhId), b: await counts(bId) }).toEqual(before)
    for (const other of [aarambhId, bId]) {
      const seen = await withSchool(app(), other, ({ tx }) =>
        tx.execute<{ n: number }>(
          sql`SELECT ((SELECT count(*) FROM admission_leads WHERE school_id = ${schoolId}) +
                      (SELECT count(*) FROM admission_visits WHERE school_id = ${schoolId}))::int AS n`,
        ),
      )
      expect(seen.rows[0]!.n).toBe(0)
    }

    // The people: who signs in as what, Teacher One's switch on, Teacher Two's off.
    const { rows: people } = await db.pool.query(
      `SELECT s.employee_id, s.admissions_field AS field, s.admissions_field_off_at IS NOT NULL AS switched_off,
              string_agg(r.role, ',' ORDER BY r.role) AS roles, u.phone, u.email
         FROM staff s JOIN users u ON u.id = s.user_id
         JOIN user_roles r ON r.school_id = s.school_id AND r.user_id = s.user_id
        WHERE s.school_id = $1 GROUP BY 1, 2, 3, 5, 6 ORDER BY 1`,
      [schoolId],
    )
    expect(people.map((p) => [p.employee_id, p.roles, p.field, p.switched_off])).toEqual([
      ['N-001', 'admin', false, false],
      ['N-002', 'front_office', false, false],
      ['N-003', 'counsellor', false, false],
      ['N-004', 'sales_executive', false, false],
      ['P-001', 'principal', false, false],
      ['T-001', 'teacher', true, false],
      ['T-002', 'teacher', false, true],
    ])
    expect(people.find((p) => p.employee_id === 'N-004')).toMatchObject({
      phone: '+915555590003',
      email: 'stf-kiran@pilot-one.example.com',
    })

    // Cross-school clean: every person a lead, note or visit names is this school's.
    const { rows: foreign } = await db.pool.query(
      `SELECT 'lead' AS kind, l.id FROM admission_leads l
         WHERE l.school_id = $1 AND NOT EXISTS (SELECT 1 FROM user_roles r WHERE r.school_id = $1 AND r.user_id = l.created_by)
       UNION ALL
       SELECT 'note', n.id FROM admission_lead_notes n
         WHERE n.school_id = $1 AND NOT EXISTS (SELECT 1 FROM user_roles r WHERE r.school_id = $1 AND r.user_id = n.author_id)
       UNION ALL
       SELECT 'visit', v.id FROM admission_visits v
         WHERE v.school_id = $1 AND (v.photo_key IS NOT NULL AND v.photo_key NOT LIKE 'schools/' || $1 || '/admissions/%')`,
      [schoolId],
    )
    expect(foreign).toEqual([])

    // The pipeline: every stage but Test, the credit on the admitted lead, a reason on the lost one, owners split.
    const { rows: leads } = await db.pool.query(
      `SELECT l.stage, l.lost_reason, l.next_follow_up::text AS follow_up, l.admitted_owner_id = l.owner_id AS credited,
              coalesce(s.employee_id, 'unassigned') AS owner
         FROM admission_leads l LEFT JOIN staff s ON s.id = l.owner_id WHERE l.school_id = $1`,
      [schoolId],
    )
    expect(new Set(leads.map((l) => l.stage))).toEqual(
      new Set(['new', 'contacted', 'visit', 'applied', 'offered', 'admitted', 'lost']),
    )
    expect(leads.filter((l) => l.stage === 'admitted')).toMatchObject([{ credited: true, owner: 'N-004' }])
    // The Scoreboard credits it by the office's audit entry: one per seed day, however often it runs.
    const { rows: admittedMoves } = await db.pool.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = 'admission_lead.stage'`,
      [schoolId],
    )
    expect(admittedMoves[0].n).toBe(1)
    expect(leads.find((l) => l.stage === 'lost')?.lost_reason).toBeTruthy()
    expect(new Set(leads.map((l) => l.owner))).toEqual(new Set(['N-004', 'T-001', 'N-003', 'unassigned']))
    const today = istDayOf(NOW)
    expect(leads.some((l) => l.follow_up === today)).toBe(true)
    expect(leads.some((l) => l.follow_up && l.follow_up < today)).toBe(true)

    // The visits: consent recorded, one refused (no photo), two photos, and every flag the office can see.
    const { rows: visits } = await db.pool.query(
      `SELECT consent_given, photo_key, flags, captured_at <= received_at AS ordered, received_at <= $2 AS past
         FROM admission_visits WHERE school_id = $1`,
      [schoolId, NOW],
    )
    expect(visits.filter((v) => !v.consent_given)).toMatchObject([{ photo_key: null }])
    expect(visits.filter((v) => v.photo_key)).toHaveLength(2)
    expect(new Set(visits.flatMap((v) => v.flags))).toEqual(
      new Set(['late_upload', 'mock_location', 'duplicate_place', 'after_switch_off']),
    )
    expect(visits.every((v) => v.ordered && v.past)).toBe(true)

    // Locally, the photos get placeholder JPEGs, so the photo endpoint's signed link opens.
    const dir = mkdtempSync(join(tmpdir(), 'school-os-seed-adm-'))
    try {
      await writePlaceholderFiles(app(), schoolId, dir)
      const store = new LocalFileStore(dir, fixedClock(NOW))
      const photo = await store.read(visits.find((v) => v.photo_key)!.photo_key)
      expect(photo?.contentType).toBe('image/jpeg')
      expect(photo?.data.subarray(0, 3).toString('hex')).toBe('ffd8ff')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('hostel demo sample (Hostel Task 13; local only, src/db/seed/hostel-demo.ts)', () => {
  const rows = async (schoolId: string) =>
    (
      await db.pool.query(
        `SELECT
           (SELECT array_agg(id::text ORDER BY id) FROM hostel_buildings WHERE school_id = $1) AS buildings,
           (SELECT array_agg(id::text ORDER BY id) FROM hostel_beds WHERE school_id = $1) AS beds,
           (SELECT array_agg(id::text ORDER BY id) FROM hostel_allotments WHERE school_id = $1) AS allotments,
           (SELECT array_agg(id::text ORDER BY id) FROM hostel_fee_categories WHERE school_id = $1) AS categories,
           (SELECT count(*)::int FROM hostel_wardens WHERE school_id = $1) AS wardens,
           (SELECT count(*)::int FROM hostel_rollcalls WHERE school_id = $1) AS rollcalls,
           (SELECT count(*)::int FROM hostel_rollcall_marks WHERE school_id = $1) AS marks,
           (SELECT count(*)::int FROM ledger_entries WHERE school_id = $1) AS ledger,
           (SELECT count(*)::int FROM notifications WHERE school_id = $1) AS notifications,
           (SELECT count(*)::int FROM user_roles WHERE school_id = $1) AS roles`,
        [schoolId],
      )
    ).rows[0]

  it('Aarambh: two buildings, the beds of the layout, boarders matched by gender, one roll call, no money and no notices', async () => {
    const { seedHostelDemo } = await import('../../db/seed/hostel-demo')
    const { HOSTEL_DEMO_BUILDINGS, demoBedCount } = await import('../../db/seed/hostel-demo-data')
    // Self-contained: the loads are idempotent, so this also runs alone.
    await loadSchool(app(), platform(), aarambh, { now: NOW })
    await loadSchool(app(), platform(), TEST_SCHOOL_B, { now: NOW })
    const schoolId = schoolIdFor('aarambh')
    const bId = schoolIdFor('test-school-b')
    const otherBefore = await rows(bId)
    const ledgerBefore = (await rows(schoolId)).ledger

    await seedHostelDemo(app(), { schoolId, now: NOW })
    const first = await rows(schoolId)
    expect(first.buildings).toHaveLength(2)
    expect(first.beds).toHaveLength(demoBedCount(HOSTEL_DEMO_BUILDINGS))
    expect(first.categories).toHaveLength(2)
    expect(first.wardens).toBe(1)
    expect(first.rollcalls).toBe(1)
    // The seeded stays are the day-one upload's (charged = false): the ledger and the notices are untouched.
    expect(first.ledger).toBe(ledgerBefore)
    expect(first.notifications).toBe(0)
    expect(first.allotments.length).toBeGreaterThanOrEqual(65)
    expect(first.allotments.length).toBeLessThanOrEqual(75)

    const { rows: bad } = await db.pool.query(
      `SELECT 'two on a bed' AS problem FROM hostel_allotments WHERE school_id = $1 AND to_date IS NULL
        GROUP BY bed_id HAVING count(*) > 1
       UNION ALL
       SELECT 'wrong gender' FROM hostel_allotments a
         JOIN students s ON s.id = a.student_id JOIN hostel_beds bd ON bd.id = a.bed_id
         JOIN hostel_rooms r ON r.id = bd.room_id JOIN hostel_floors f ON f.id = r.floor_id
         JOIN hostel_buildings b ON b.id = f.building_id
        WHERE a.school_id = $1 AND NOT ((b.gender = 'boys' AND s.gender = 'M') OR (b.gender = 'girls' AND s.gender = 'F'))
       UNION ALL
       SELECT 'not upload or charged' FROM hostel_allotments WHERE school_id = $1 AND (source <> 'upload' OR charged)`,
      [schoolId],
    )
    expect(bad).toEqual([])

    // Last night: submitted, two absentees and one away with permission and a note; the rest present.
    const { rows: marks } = await db.pool.query(
      `SELECT m.mark, m.note FROM hostel_rollcall_marks m JOIN hostel_rollcalls c ON c.id = m.rollcall_id
        WHERE m.school_id = $1 AND c.status = 'submitted' AND c.night = '2026-10-02'`,
      [schoolId],
    )
    const count = (mark: string) => marks.filter((m) => m.mark === mark).length
    expect([count('absent'), count('away_permitted')]).toEqual([2, 1])
    expect(marks.find((m) => m.mark === 'away_permitted')!.note).toBeTruthy()
    expect(count('present')).toBe(marks.length - 3)

    // The warden of Block A can sign in as a warden.
    const { rows: wardens } = await db.pool.query(
      `SELECT b.name, r.role FROM hostel_wardens w JOIN hostel_buildings b ON b.id = w.building_id
         JOIN staff s ON s.id = w.staff_id JOIN user_roles r ON r.user_id = s.user_id AND r.school_id = w.school_id
        WHERE w.school_id = $1`,
      [schoolId],
    )
    expect(wardens).toEqual([{ name: 'Boys Block A', role: 'warden' }])

    // Re-seeding changes nothing: the same rows, the same ids.
    await seedHostelDemo(app(), { schoolId, now: NOW })
    expect(await rows(schoolId)).toEqual(first)
    expect(await rows(bId)).toEqual(otherBefore)
  }, 60_000)
})
