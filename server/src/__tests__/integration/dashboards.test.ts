// Dashboards and reports on real data (Prompt 27; PRD ACA-6, CMP-5), end to end against Postgres. Every figure on the
// school dashboard is compared with (a) the screen it summarises, read through that module's own endpoint, and (b) a
// direct database query, listed beside it. Then: who sees what (a block the role may not see is absent, never zero), a
// teacher's and a parent's scope, the 60-second cache and its invalidation, the reports and their exports (audited
// before the file, the file's totals equal to the screen's, formula cells guarded), and school B never reaching A.
//
// School A (people harness): Asha and Chitra in 1-A (the teacher's class), Bharat and Dev in 2-A. The clock is Monday
// 5 October 2026, 11:00 IST (after the 10:30 register cut-off). 1-A has registers for 28–30 September (Asha absent each
// day) and today (Asha absent, Chitra late); 2-A is not marked today. The teacher checked in. One syllabus plan (1-A),
// well behind. Every student owes ₹10,000 a term for three terms, all overdue; Asha has paid Term 1 today.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiRegister, MarkStatus } from '@shared/attendance'
import {
  attendancePercent,
  sectionsMarked,
  type ApiAttendanceOverview,
  type ApiStaffDay,
  type ApiStudentDays,
} from '@shared/attendance-office'
import {
  schoolAttendance,
  syllabusAverages,
  type ApiBelowThresholdReport,
  type ApiCompliance,
  type ApiDataGapsReport,
  type ApiSchoolDashboard,
  type ApiStaffFigures,
  type ApiStudentFigures,
} from '@shared/dashboards'
import type { ApiReceipt } from '@shared/fee-counter'
import type { ApiDefaultersPage, ApiFeeSummary } from '@shared/fee-reports'
import type { SyllabusPlanList } from '@shared/learning'
import type { ApiStudent, Page } from '@shared/people'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
type Name = 'asha' | 'bharat' | 'chitra' | 'dev'
let students: Record<Name, string>
let subjectId: string

const TODAY = '2026-10-05'
const NOW = `${TODAY}T05:30:00.000Z` // 11:00 IST
const rupees = (n: number) => n * 100
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
const one = async (text: string, params: unknown[] = []) => Number((await q<{ n: string }>(text, params))[0]!.n)

const sessions = new Map<Person, Browser>()
async function as(person: Person): Promise<Browser> {
  const known = sessions.get(person)
  if (known) return known
  const browser = new Browser(p.h.app, person === 'adminB' ? p.h.b.subdomain : p.h.a.subdomain)
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', {
    identifier: `${person.toLowerCase()}@people.example`,
    password: PASSWORD,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  sessions.set(person, browser)
  return browser
}
const get = async <T>(person: Person, path: string) => (await as(person)).get<T>(`/api/v1${path}`)
async function ok<T>(person: Person, path: string): Promise<T> {
  const r = await get<T>(person, path)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}
const post = async <T>(person: Person, path: string, body: unknown) =>
  (await as(person)).post<T>(`/api/v1${path}`, body, key())

/** The figures are kept for 60 seconds: moving the clock past that reads them afresh (sessions last far longer). */
const pastTheCache = () => p.h.runtime.clock.advance(61_000)
const dashboard = (person: Person = 'admin') => ok<ApiSchoolDashboard>(person, '/dashboard/school')

async function submit(person: Person, sectionId: string, date: string, statuses: Record<string, MarkStatus>) {
  const r = await post<ApiRegister>(person, '/attendance/registers', {
    sectionId,
    date,
    period: null,
    marks: Object.entries(statuses).map(([studentId, status]) => ({ studentId, status })),
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

/** A file from POST /reports/exports (not JSON, so not through the Browser's reader). */
async function exportFile(person: Person, body: Record<string, unknown>) {
  const browser = await as(person)
  const res = await p.h.app.request('/api/v1/reports/exports', {
    method: 'POST',
    headers: {
      'x-school': browser.school!,
      cookie: [...browser.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      'x-csrf-token': browser.cookies.get('sos_csrf') ?? '',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  // The bytes as they are (Response.text() would drop the byte-order mark).
  return { status: res.status, headers: res.headers, text: Buffer.from(await res.arrayBuffer()).toString('utf8') }
}
const lines = (text: string) => text.replace(/^﻿/, '').trimEnd().split('\r\n')

const auditOf = (schoolId: string) =>
  q<{ entity_key: string | null; after: Record<string, unknown>; actor_type: string }>(
    `SELECT actor_type, entity_key, after FROM audit_log WHERE school_id = $1 AND action = 'report.export'
      ORDER BY occurred_at, id`,
    [schoolId],
  )

const setCell = (role: string, module: string, level: string, allowed: boolean) =>
  q(`UPDATE role_permissions SET allowed = $4 WHERE school_id = $1 AND role = $2 AND module = $3 AND level = $5`, [
    p.h.a.id,
    role,
    module,
    allowed,
    level,
  ])
const setField = (role: string, field: string, allowed: boolean) =>
  q(`UPDATE field_permissions SET allowed = $4 WHERE school_id = $1 AND role = $2 AND field = $3`, [
    p.h.a.id,
    role,
    field,
    allowed,
  ])

beforeAll(async () => {
  p = await createPeopleHarness()
  p.h.runtime.clock.set(NOW)
  const rows = await q<{ id: string; first_name: string }>(
    `SELECT id, first_name FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [p.h.a.id],
  )
  const of = (name: string) => rows.find((r) => r.first_name === name)!.id
  students = { asha: of('Asha'), bharat: of('Bharat'), chitra: of('Chitra'), dev: of('Dev') }
  subjectId = (
    await q<{ id: string }>('SELECT id FROM subjects WHERE school_id = $1 ORDER BY code LIMIT 1', [p.h.a.id])
  )[0]!.id

  // Fees: a structure for every class of both schools, and an account per student.
  for (const schoolId of [p.h.a.id, p.h.b.id]) {
    await withSchool(p.h.appDb, schoolId, async (scope) => {
      const year = (await feeYear(scope))!
      const actor = { userId: null, name: 'Dashboards Test' }
      const { rows: classes } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
      for (const c of classes) {
        await writeStructureVersion(scope, {
          yearId: year.id,
          classId: c.id,
          baseVersion: null,
          heads: [{ name: 'Tuition', category: 'tuition', amountPaise: rupees(30_000), frequency: 'termly' }],
          instalments: [
            { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
            { seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
            { seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
          ],
          source: 'edit',
          actor,
        })
      }
      await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
    })
  }
  const paid = await post<ApiReceipt>('accountant', '/fees/counter/collect', {
    studentId: students.asha,
    amountPaise: rupees(10_000),
    mode: 'cash',
  })
  expect(paid.status, JSON.stringify(paid.body)).toBe(201)

  // Attendance: three earlier days and today for 1-A; 2-A has nothing today.
  for (const date of ['2026-09-28', '2026-09-29', '2026-09-30']) {
    await submit('admin', p.sections.own, date, { [students.asha]: 'absent', [students.chitra]: 'present' })
  }
  await submit('admin', p.sections.other, '2026-09-30', { [students.bharat]: 'present', [students.dev]: 'halfday' })
  await submit('teacher', p.sections.own, TODAY, { [students.asha]: 'absent', [students.chitra]: 'late' })
  const checkedIn = await post<ApiStaffDay>('teacher', '/attendance/staff-days/me/check-in', { date: TODAY })
  expect(checkedIn.status, JSON.stringify(checkedIn.body)).toBe(200)

  // Syllabus: one plan for 1-A whose chapters were all due by now, with nothing done.
  const plan = await post('admin', '/syllabus/plans', {
    sectionId: p.sections.own,
    subjectId,
    teacherId: p.staffIds.teacher,
    chapters: [
      { title: 'Numbers', targetStart: '2026-06-01', targetEnd: '2026-07-31' },
      { title: 'Shapes', targetStart: '2026-08-01', targetEnd: '2026-09-30' },
    ],
  })
  expect(plan.status, JSON.stringify(plan.body)).toBe(201)
  await q(
    `INSERT INTO calendar_events (id, school_id, title, event_type, starts_on, ends_on, audience)
     VALUES (gen_random_uuid(), $1, 'Term 4 fees due', 'fee_due', '2026-12-10', '2026-12-10', 'All parents')`,
    [p.h.a.id],
  )
}, 180_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('the school dashboard: every figure equals its source', { timeout: 60_000 }, () => {
  it('students and sections: the students list and the registers', async () => {
    const d = await dashboard()
    const list = await ok<Page<ApiStudent>>('admin', '/students?limit=1')
    const overview = await ok<ApiAttendanceOverview>('admin', `/attendance/overview?date=${TODAY}`)
    expect(d.students).toEqual({ count: list.total, sections: overview.sections.length })
    // SELECT count(*) FROM students WHERE school_id = A AND status = 'active'
    expect(d.students!.count).toBe(
      await one(`SELECT count(*) AS n FROM students WHERE school_id = $1 AND status = 'active'`, [p.h.a.id]),
    )
    expect(d.students!.count).toBe(4)
    expect(d.today).toBe(TODAY)
    expect(d.time).toBe('11:00')
    expect(d.hidden).toEqual([])
  })

  it('attendance today: present ÷ strength over the registers in, and "sections marked", as the console’s Today', async () => {
    const d = await dashboard()
    const overview = await ok<ApiAttendanceOverview>('admin', `/attendance/overview?date=${TODAY}`)
    const fromScreen = schoolAttendance(overview.sections)
    expect(d.attendance).toMatchObject(fromScreen)
    expect(sectionsMarked(overview.sections)).toEqual({
      marked: d.attendance!.sectionsMarked,
      total: d.attendance!.sections,
    })
    expect(d.attendance).toMatchObject({ present: 1, total: 2, rate: 0.5, sections: 2, sectionsMarked: 1 })
    expect(d.attendance!.absentToday).toBe(overview.absentees.length)
    // Present (present, late or a half day) and strength in today's morning registers.
    const [marks] = await q<{ present: string; total: string }>(
      `SELECT count(*) FILTER (WHERE m.status IN ('present', 'late', 'halfday')) AS present, count(*) AS total
         FROM attendance_marks m JOIN attendance_registers r ON r.id = m.register_id
        WHERE r.school_id = $1 AND r.register_date = $2 AND r.period IS NULL`,
      [p.h.a.id, TODAY],
    )
    expect([d.attendance!.present, d.attendance!.total]).toEqual([Number(marks!.present), Number(marks!.total)])
  })

  it('below 75%: the alert, the per-student figures, the report and each student’s own days agree', async () => {
    const d = await dashboard()
    const figures = await ok<ApiStudentFigures>('admin', '/dashboard/students')
    expect(figures.shows).toEqual({ attendance: true, feeStatus: true })
    expect(figures.from).toBe('2026-04-01')
    const byId = new Map(figures.students.map((s) => [s.studentId, s]))
    // Each student's percentage is the one their own attendance screen works out from their days.
    for (const id of Object.values(students)) {
      const days = await ok<ApiStudentDays>('admin', `/attendance/students/${id}/days?from=2026-04-01&to=${TODAY}`)
      expect(byId.get(id)!.attendancePct).toBe(attendancePercent(days.days.map((x) => x.status)))
      expect(byId.get(id)!.attendanceDays).toBe(days.days.length)
    }
    expect(byId.get(students.asha)).toMatchObject({ attendancePct: 0, attendanceDays: 4 })
    expect(byId.get(students.chitra)).toMatchObject({ attendancePct: 100, attendanceDays: 4 })
    expect(byId.get(students.dev)).toMatchObject({ attendancePct: 50, attendanceDays: 1 })
    const below = figures.students.filter((s) => s.attendancePct != null && s.attendancePct < 75)
    expect(d.attendance).toMatchObject({ belowThreshold: below.length, threshold: 75, studentsCounted: 4 })
    const report = await ok<ApiBelowThresholdReport>('admin', '/reports/below-threshold')
    expect(report.rows.map((r) => r.id).sort()).toEqual(below.map((s) => s.studentId).sort())
    expect(report.rows.map((r) => [r.name.split(' ')[0], r.attendancePct])).toEqual([
      ['Asha', 0],
      ['Dev', 50],
    ])
    expect(report).toMatchObject({ threshold: 75, studentsCounted: 4, lowestPct: 0, truncated: false })
    expect(d.alerts.find((a) => a.kind === 'low-attendance')).toEqual({
      kind: 'low-attendance',
      status: 'warn',
      count: below.length,
      threshold: 75,
    })
    // One section, and a higher level.
    const own = await ok<ApiBelowThresholdReport>('admin', `/reports/below-threshold?sectionId=${p.sections.own}`)
    expect(own.rows.map((r) => r.id)).toEqual([students.asha])
    // The section's own count and lowest, not the school's.
    expect(own).toMatchObject({ studentsCounted: 2, lowestPct: 0 })
    const other = await ok<ApiBelowThresholdReport>('admin', `/reports/below-threshold?sectionId=${p.sections.other}`)
    expect(other).toMatchObject({ studentsCounted: 2, lowestPct: 50 })
    expect((await get('admin', '/reports/below-threshold?threshold=60')).status).toBe(400)
  })

  it('staff present: the staff days of today', async () => {
    const d = await dashboard()
    const days = await ok<ApiStaffDay[] | { items: ApiStaffDay[] }>(
      'admin',
      `/attendance/staff-days?from=${TODAY}&to=${TODAY}`,
    )
    const list = Array.isArray(days) ? days : days.items
    const present = list.filter((x) => ['present', 'late', 'halfday'].includes(x.status)).length
    const onRolls = await one(`SELECT count(*) AS n FROM staff WHERE school_id = $1 AND status <> 'left'`, [p.h.a.id])
    expect(d.staff).toMatchObject({ present, total: onRolls, rate: present / onRolls })
    expect(d.staff!.present).toBe(1)
    const staff = await ok<ApiStaffFigures>('admin', '/dashboard/staff')
    expect(staff.staff).toHaveLength(onRolls)
    expect(staff.staff.find((s) => s.staffId === p.staffIds.teacher)).toMatchObject({ days: 1 })
    expect(staff.staff.find((s) => s.staffId === p.staffIds.principal)).toMatchObject({ attendancePct: null, days: 0 })
  })

  it('syllabus: the average of the plans the academics screens list, and the behind and stale alerts', async () => {
    const d = await dashboard()
    const { plans } = await ok<SyllabusPlanList>('admin', '/syllabus/plans')
    expect(d.syllabus).toEqual({
      plans: plans.length,
      ...syllabusAverages(plans),
      behind: plans.filter((x) => x.behind).length,
      staleTeachers: new Set(plans.filter((x) => x.stale).map((x) => x.teacherId)).size,
    })
    expect(d.syllabus).toMatchObject({ plans: 1, actualPct: 0, expectedPct: 100, behind: 1, staleTeachers: 0 })
    expect(d.alerts.find((a) => a.kind === 'syllabus-behind')).toMatchObject({
      count: 1,
      items: [{ classLabel: '1-A', gap: 100 }],
    })
    expect(d.alerts.some((a) => a.kind === 'stale-progress')).toBe(false)
  })

  it('fees: the ledger-based summary and the defaulters list', async () => {
    const d = await dashboard()
    const summary = await ok<ApiFeeSummary>('admin', '/fees/summary')
    expect(d.fees).toEqual({
      today: summary.today,
      collectedTodayPaise: summary.collectedTodayPaise,
      collectedThisMonthPaise: summary.collectedThisMonthPaise,
      outstandingPaise: summary.outstandingPaise,
      outstandingStudents: summary.outstandingStudents,
    })
    expect(d.fees).toMatchObject({
      collectedTodayPaise: rupees(10_000),
      outstandingPaise: rupees(110_000),
      outstandingStudents: 4,
    })
    const defaulters = await ok<ApiDefaultersPage>('admin', '/fees/defaulters')
    expect(d.alerts.find((a) => a.kind === 'fees-pending')).toEqual({
      kind: 'fees-pending',
      status: 'warn',
      count: defaulters.totals.students,
      outstandingPaise: defaulters.totals.overduePaise,
      feeDue: { title: 'Term 4 fees due', date: '2026-12-10' },
    })
    // Outstanding is everything charged less everything paid, since every term is past its due date.
    expect(d.fees!.outstandingPaise).toBe(
      await one(`SELECT sum(amount_paise) AS n FROM ledger_entries WHERE school_id = $1`, [p.h.a.id]),
    )
    // Each student's fee status is their own account's.
    const figures = await ok<ApiStudentFigures>('admin', '/dashboard/students')
    expect(new Set(figures.students.map((s) => s.feeStatus))).toEqual(new Set(['overdue']))
  })

  it('unmarked registers: the sections with no register after 10:30, and none before it or on a closed day', async () => {
    const d = await dashboard()
    const overview = await ok<ApiAttendanceOverview>('admin', `/attendance/overview?date=${TODAY}`)
    const open = overview.sections.filter((s) => !s.morning && !s.headcount)
    expect(d.alerts.find((a) => a.kind === 'unmarked-registers')).toEqual({
      kind: 'unmarked-registers',
      status: 'neutral',
      count: open.length,
      unmarked: open.map((s) => ({ label: s.section.label, classTeacher: s.classTeacher?.name ?? null })),
      // 1-A was submitted at 11:00, after the cut-off.
      late: [{ label: '1-A', markedAt: '11:00' }],
    })
    expect(d.alerts.map((a) => a.kind)).toEqual([
      'syllabus-behind',
      'low-attendance',
      'fees-pending',
      'unmarked-registers',
    ])

    // A holiday today: nothing is "not marked".
    const [year] = await q<{ id: string }>(`SELECT id FROM academic_years WHERE school_id = $1 AND is_current`, [
      p.h.a.id,
    ])
    await q(
      `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
       VALUES (gen_random_uuid(), $1, $2, $3, $3, 'Founders Day', 'school')`,
      [p.h.a.id, year!.id, TODAY],
    )
    pastTheCache()
    expect((await dashboard()).alerts.some((a) => a.kind === 'unmarked-registers')).toBe(false)
    await q(`DELETE FROM holidays WHERE school_id = $1 AND name = 'Founders Day'`, [p.h.a.id])
    pastTheCache()
    expect((await dashboard()).alerts.some((a) => a.kind === 'unmarked-registers')).toBe(true)
  })
})

describe('students who have left', { timeout: 60_000 }, () => {
  it('are in no count, list or alert, though their registers stay', async () => {
    pastTheCache()
    const before = await dashboard()
    expect(before.attendance).toMatchObject({ belowThreshold: 2, studentsCounted: 4 })
    // Dev (50% this year) is withdrawn.
    await q(`UPDATE students SET status = 'withdrawn' WHERE id = $1`, [students.dev])
    pastTheCache()
    const after = await dashboard()
    expect(after.students!.count).toBe(3)
    expect(after.attendance).toMatchObject({ belowThreshold: 1, studentsCounted: 3 })
    // The alert, the report and the per-student figures name the same students.
    expect(after.alerts.find((a) => a.kind === 'low-attendance')).toMatchObject({ count: 1 })
    const report = await ok<ApiBelowThresholdReport>('admin', '/reports/below-threshold')
    expect(report.rows.map((r) => r.id)).toEqual([students.asha])
    expect(report.studentsCounted).toBe(3)
    const figures = await ok<ApiStudentFigures>('admin', '/dashboard/students')
    expect(figures.students.map((s) => s.studentId)).not.toContain(students.dev)
    expect(figures.students.filter((s) => s.attendancePct != null && s.attendancePct < 75)).toHaveLength(1)
    await q(`UPDATE students SET status = 'active' WHERE id = $1`, [students.dev])
    pastTheCache()
  })
})

describe('the cache: 60 seconds per school, dropped by the school’s own writes', { timeout: 60_000 }, () => {
  it('keeps a figure for 60 seconds, then reads it afresh', async () => {
    pastTheCache()
    const before = await dashboard()
    // A change that didn't come through this server (the other instance, a job).
    await q(`UPDATE students SET status = 'withdrawn' WHERE id = $1`, [students.dev])
    expect((await dashboard()).students!.count).toBe(before.students!.count)
    expect((await dashboard()).computedAt).toBe(before.computedAt)
    p.h.runtime.clock.advance(59_000)
    expect((await dashboard()).students!.count).toBe(before.students!.count)
    p.h.runtime.clock.advance(2_000)
    const after = await dashboard()
    expect(after.students!.count).toBe(before.students!.count - 1)
    expect(after.computedAt).not.toBe(before.computedAt)
    await q(`UPDATE students SET status = 'active' WHERE id = $1`, [students.dev])
    pastTheCache()
  })

  it('a write through the API shows on the dashboard at once (a register, a payment)', async () => {
    const before = await dashboard()
    expect(before.attendance).toMatchObject({ sectionsMarked: 1, present: 1, total: 2 })
    await submit('admin', p.sections.other, TODAY, { [students.bharat]: 'present', [students.dev]: 'present' })
    const marked = await dashboard()
    expect(marked.attendance).toMatchObject({ sectionsMarked: 2, present: 3, total: 4, rate: 0.75 })
    expect(marked.alerts.some((a) => a.kind === 'unmarked-registers')).toBe(false)

    const paid = await post<ApiReceipt>('accountant', '/fees/counter/collect', {
      studentId: students.bharat,
      amountPaise: rupees(30_000),
      mode: 'upi',
      reference: 'UPI-9',
    })
    expect(paid.status, JSON.stringify(paid.body)).toBe(201)
    const after = await dashboard()
    expect(after.fees).toMatchObject({
      collectedTodayPaise: before.fees!.collectedTodayPaise + rupees(30_000),
      outstandingPaise: before.fees!.outstandingPaise! - rupees(30_000),
      outstandingStudents: 3,
    })
    const summary = await ok<ApiFeeSummary>('admin', '/fees/summary')
    expect(after.fees!.outstandingPaise).toBe(summary.outstandingPaise)
    const figures = await ok<ApiStudentFigures>('admin', '/dashboard/students')
    expect(figures.students.find((s) => s.studentId === students.bharat)!.feeStatus).toBe('paid')
  })

  it('one school’s write never drops or changes another school’s figures', async () => {
    const b = await dashboard('adminB')
    await submit('admin', p.sections.own, '2026-10-01', { [students.asha]: 'present', [students.chitra]: 'present' })
    expect((await dashboard('adminB')).computedAt).toBe(b.computedAt)
  })
})

describe('who sees what', { timeout: 60_000 }, () => {
  it('only the office, the principal and the accountant open the school dashboard', async () => {
    for (const person of ['teacher', 'counsellor', 'frontOffice'] as const) {
      expect((await get(person, '/dashboard/school')).status, person).toBe(403)
      expect((await get(person, '/dashboard/staff')).status, person).toBe(403)
      expect((await get(person, '/reports/below-threshold')).status, person).toBe(403)
      expect((await get(person, '/reports/data-gaps')).status, person).toBe(403)
      expect((await get(person, '/compliance')).status, person).toBe(403)
      expect((await exportFile(person, { report: 'attendance-register' })).status, person).toBe(403)
    }
    const parent = await p.asParent()
    expect((await parent.get('/api/v1/dashboard/school')).status).toBe(403)
    expect((await parent.get('/api/v1/reports/below-threshold')).status).toBe(403)
    expect((await parent.get('/api/v1/compliance')).status).toBe(403)
    expect((await new Browser(p.h.app, p.h.a.subdomain).get('/api/v1/dashboard/school')).status).toBe(401)
    expect((await dashboard('principal')).hidden).toEqual([])
  })

  it('the accountant: fee and student figures only; the other blocks are absent and named, never zero', async () => {
    const d = await dashboard('accountant')
    expect(d.hidden).toEqual(['attendance', 'staff', 'syllabus'])
    expect(d).not.toHaveProperty('attendance')
    expect(d).not.toHaveProperty('staff')
    expect(d).not.toHaveProperty('syllabus')
    expect(d.students).toBeDefined()
    expect(d.fees).toHaveProperty('outstandingPaise')
    expect(d.alerts.map((a) => a.kind)).toEqual(['fees-pending'])
    expect((await get('accountant', '/dashboard/staff')).status).toBe(403)
    // Reports is hers, but the attendance reports need Attendance view.
    expect((await get('accountant', '/reports/below-threshold')).status).toBe(403)
    expect((await exportFile('accountant', { report: 'attendance-register' })).status).toBe(403)
    expect((await exportFile('accountant', { report: 'syllabus-pacing' })).status).toBe(403)
    expect((await get('accountant', '/reports/data-gaps')).status).toBe(200)
    const figures = await ok<ApiStudentFigures>('accountant', '/dashboard/students')
    expect(figures.shows).toEqual({ attendance: false, feeStatus: true })
    expect(figures.students[0]).not.toHaveProperty('attendancePct')
  })

  it('without the fee_dues rule the dues are absent (collections stay); without Finance view the whole block is', async () => {
    await setField('admin', 'fee_dues', false)
    sessions.delete('admin')
    let d = await dashboard()
    expect(d.fees).toEqual({
      today: TODAY,
      collectedTodayPaise: expect.any(Number),
      collectedThisMonthPaise: expect.any(Number),
    })
    expect(d.alerts.some((a) => a.kind === 'fees-pending')).toBe(false)
    expect((await ok<ApiStudentFigures>('admin', '/dashboard/students')).shows.feeStatus).toBe(false)
    await setField('admin', 'fee_dues', true)
    await setCell('admin', 'fin', 'view', false)
    d = await dashboard()
    expect(d.hidden).toEqual(['fees'])
    expect(d).not.toHaveProperty('fees')
    await setCell('admin', 'fin', 'view', true)
    expect((await dashboard()).fees).toHaveProperty('outstandingPaise')
  })

  it('a teacher’s figures cover only her class; a parent’s only their children', async () => {
    const teacher = await ok<ApiStudentFigures>('teacher', '/dashboard/students')
    expect(teacher.students.map((s) => s.studentId).sort()).toEqual([students.asha, students.chitra].sort())
    expect(teacher.shows).toEqual({ attendance: true, feeStatus: false })
    expect(teacher.students[0]).not.toHaveProperty('feeStatus')
    const other = await ok<ApiStudentFigures>('otherTeacher', '/dashboard/students')
    expect(other.students.map((s) => s.studentId).sort()).toEqual([students.bharat, students.dev].sort())

    const parent = await p.asParent()
    const mine = await parent.get<ApiStudentFigures>('/api/v1/dashboard/students')
    expect(mine.status).toBe(200)
    const [child] = await q<{ student_id: string }>(
      `SELECT sg.student_id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
        WHERE g.school_id = $1 AND g.phone = $2`,
      [p.h.a.id, p.h.phoneA],
    )
    expect(mine.body.students.map((s) => s.studentId)).toEqual([child!.student_id])
    // The counsellor and the front office see students, not their attendance or fees.
    const counsellor = await ok<ApiStudentFigures>('counsellor', '/dashboard/students')
    expect(counsellor.shows).toEqual({ attendance: false, feeStatus: false })
    expect(Object.keys(counsellor.students[0]!).sort()).toEqual(['admissionNo', 'studentId'])
  })

  it('a teacher with no class of her own gets nobody (an empty scope is never "everyone")', async () => {
    await q(`UPDATE sections SET class_teacher_id = NULL WHERE id = $1`, [p.sections.own])
    sessions.delete('teacher')
    try {
      const none = await ok<ApiStudentFigures>('teacher', '/dashboard/students')
      expect(none.students).toEqual([])
    } finally {
      await q(`UPDATE sections SET class_teacher_id = $2 WHERE id = $1`, [p.sections.own, p.staffIds.teacher])
      sessions.delete('teacher')
    }
    expect((await ok<ApiStudentFigures>('teacher', '/dashboard/students')).students).toHaveLength(2)
  })

  it('a scoped caller’s figures, read for their own students alone, are the office’s figures for those students', async () => {
    pastTheCache()
    const teacher = await ok<ApiStudentFigures>('teacher', '/dashboard/students')
    const office = await ok<ApiStudentFigures>('admin', '/dashboard/students')
    const officeOf = new Map(office.students.map((s) => [s.studentId, s]))
    expect(teacher.students).toHaveLength(2)
    for (const s of teacher.students) {
      expect([s.attendancePct, s.attendanceDays]).toEqual([
        officeOf.get(s.studentId)!.attendancePct,
        officeOf.get(s.studentId)!.attendanceDays,
      ])
    }
    expect([teacher.today, teacher.from]).toEqual([office.today, office.from])
    // A parent sees their child's fee status too: the account's own.
    const parent = await p.asParent()
    const mine = (await parent.get<ApiStudentFigures>('/api/v1/dashboard/students')).body
    expect(mine.shows).toEqual({ attendance: true, feeStatus: true })
    expect(mine.students[0]!.feeStatus).toBe(officeOf.get(mine.students[0]!.studentId)!.feeStatus)
    expect(mine.students[0]!.attendancePct).toBe(officeOf.get(mine.students[0]!.studentId)!.attendancePct)
  })

  it('guardian phones follow the field rule in the reports and their exports', async () => {
    let report = await ok<ApiBelowThresholdReport>('principal', '/reports/below-threshold')
    expect(report.rows[0]!.guardianPhone).toMatch(/^\+91/)
    await setField('principal', 'guardian_phones', false)
    report = await ok<ApiBelowThresholdReport>('principal', '/reports/below-threshold')
    expect(report.rows[0]).not.toHaveProperty('guardianPhone')
    expect(report.rows[0]!.guardianName).toBeTruthy()
    const file = await exportFile('principal', { report: 'below-threshold' })
    expect(file.text).not.toContain('Parent phone')
    expect(file.text).not.toMatch(/\+91\d{10}/)
    await setField('principal', 'guardian_phones', true)
  })
})

describe('reports and exports', { timeout: 60_000 }, () => {
  it('the attendance register file is the screen, with its totals row, audited before it is written', async () => {
    pastTheCache()
    const overview = await ok<ApiAttendanceOverview>('admin', `/attendance/overview?date=${TODAY}`)
    const screen = schoolAttendance(overview.sections)
    const before = (await auditOf(p.h.a.id)).length
    const file = await exportFile('admin', { report: 'attendance-register' })
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(file.headers.get('content-disposition')).toBe(`attachment; filename="attendance-register-${TODAY}.csv"`)
    expect(file.headers.get('cache-control')).toBe('no-store')
    expect(file.text.startsWith('﻿')).toBe(true)
    const rows = lines(file.text).map((l) => l.split(','))
    expect(rows[0]).toEqual([
      'Date',
      'Section',
      'Class teacher',
      'Present',
      'Strength',
      'Attendance',
      'Marked at',
      'Marked by',
    ])
    expect(rows).toHaveLength(1 + overview.sections.length + 1)
    expect(rows.slice(1, -1).map((r) => r[1])).toEqual(overview.sections.map((s) => s.section.label))
    // The file's totals are the screen's.
    const total = rows.at(-1)!
    expect(total[0]).toBe('Total')
    expect([Number(total[3]), Number(total[4])]).toEqual([screen.present, screen.total])
    expect(total[5]).toBe(`${(screen.rate! * 100).toFixed(1)}%`)
    const audit = await auditOf(p.h.a.id)
    expect(audit).toHaveLength(before + 1)
    expect(audit.at(-1)).toMatchObject({
      actor_type: 'user',
      entity_key: 'attendance-register',
      after: {
        report: 'attendance-register',
        rows: overview.sections.length,
        asOf: TODAY,
        file: `attendance-register-${TODAY}.csv`,
      },
    })
    // The filters the viewer offers.
    const unmarked = await exportFile('admin', { report: 'attendance-register', status: 'unmarked' })
    expect(lines(unmarked.text)).toHaveLength(2)
    expect((await auditOf(p.h.a.id)).at(-1)!.after).toMatchObject({ rows: 0, filters: { status: 'unmarked' } })
  })

  it('below-threshold and syllabus pacing files carry the screen’s rows and totals', async () => {
    const report = await ok<ApiBelowThresholdReport>('admin', '/reports/below-threshold?threshold=90')
    const file = await exportFile('admin', { report: 'below-threshold', threshold: 90 })
    const rows = lines(file.text).map((l) => l.split(','))
    expect(rows[0]).toContain('Parent phone')
    expect(rows.slice(1, -1).map((r) => [r[1], Number(r[4])])).toEqual(
      report.rows.map((r) => [r.admissionNo, r.attendancePct]),
    )
    expect(rows.at(-1)![1]).toBe(`${report.rows.length} students below 90%`)
    // A phone number starts with "+": kept as text, never run as a formula.
    expect(rows[1]!.at(-1)).toMatch(/^'\+91/)

    const { plans } = await ok<SyllabusPlanList>('admin', '/syllabus/plans')
    const pacing = lines((await exportFile('principal', { report: 'syllabus-pacing' })).text).map((l) => l.split(','))
    expect(pacing.slice(1, -1).map((r) => [Number(r[3]), Number(r[4]), Number(r[5])])).toEqual(
      plans.map((x) => [x.expectedPct, x.actualPct, x.gap]),
    )
    const avg = syllabusAverages(plans)
    expect([Number(pacing.at(-1)![3]), Number(pacing.at(-1)![4])]).toEqual([avg.expectedPct, avg.actualPct])
    expect(lines((await exportFile('admin', { report: 'syllabus-pacing', className: '2' })).text)).toHaveLength(2)
  })

  it('missing student data: students without an APAAR id, and a name typed as a formula stays text in the file', async () => {
    const ids = Object.values(students)
    for (const [i, id] of ids.entries()) {
      await q(`UPDATE students SET apaar_id = $2 WHERE id = $1`, [id, `10000000000${i}`])
    }
    await q(`UPDATE students SET apaar_id = NULL, first_name = '=HYPERLINK("http://x")' WHERE id = $1`, [students.dev])
    await q(`UPDATE students SET apaar_id = NULL WHERE id = $1`, [students.asha])
    const report = await ok<ApiDataGapsReport>('admin', '/reports/data-gaps')
    expect(report.rows.map((r) => r.id).sort()).toEqual([students.asha, students.dev].sort())
    expect(report).toMatchObject({ students: 4, truncated: false })
    expect((await ok<ApiDataGapsReport>('admin', '/reports/data-gaps?className=2')).rows.map((r) => r.id)).toEqual([
      students.dev,
    ])
    const file = await exportFile('admin', { report: 'data-gaps' })
    expect(file.status).toBe(200)
    expect(file.text).toContain(`"'=HYPERLINK(""http://x"")`)
    expect(lines(file.text).at(-1)).toBe('Total,2 students without an APAAR ID')
    const compliance = await ok<ApiCompliance>('admin', '/compliance')
    expect(compliance.checks.find((c) => c.filing === 'udise' && c.id === 'apaar')).toMatchObject({
      status: 'missing',
      detail: '2 students of 4 still without an APAAR ID.',
      fix: 'data-gaps',
    })
    await q(`UPDATE students SET first_name = 'Dev' WHERE id = $1`, [students.dev])
  })

  it('refuses what it does not offer', async () => {
    expect((await exportFile('admin', { report: 'payroll-register' })).status).toBe(400)
    expect((await exportFile('admin', { report: 'data-gaps', schoolId: p.h.b.id })).status).toBe(400)
    expect((await exportFile('admin', { report: 'below-threshold', threshold: 12 })).status).toBe(400)
  })

  it('compliance checks read the school’s records, and say so where School OS holds nothing', async () => {
    pastTheCache()
    const c = await ok<ApiCompliance>('admin', '/compliance')
    expect(c.today).toBe(TODAY)
    const check = (filing: string, id: string) => c.checks.find((x) => x.filing === filing && x.id === id)!
    expect(check('udise', 'enrolment')).toMatchObject({
      status: 'complete',
      detail: '4 students in 2 sections across 2 classes.',
    })
    expect(check('inspection', 'attendance')).toMatchObject({
      status: 'complete',
      detail: `All 2 registers marked for ${TODAY}.`,
    })
    expect(check('fee-return', 'structure').status).toBe('complete')
    expect(check('fee-return', 'collections').detail).toBe(`₹40,000 collected on 2 receipts since 2026-04-01.`)
    expect(check('payroll-filings', 'payroll').status).toBe('attention')
    expect(check('rte', 'seats').status).toBe('attention')
    // A role without Finance view gets no fee figures in the checks.
    const principalCell = async (allowed: boolean) => setCell('principal', 'fin', 'view', allowed)
    await principalCell(false)
    const hidden = await ok<ApiCompliance>('principal', '/compliance')
    expect(hidden.checks.find((x) => x.filing === 'fee-return' && x.id === 'collections')).toMatchObject({
      status: 'attention',
      detail: 'Not shown for your role.',
    })
    await principalCell(true)
  })
})

describe('school B', { timeout: 60_000 }, () => {
  it('sees only its own figures, lists and files', async () => {
    const b = await dashboard('adminB')
    expect(b.students!.count).toBe(
      await one(`SELECT count(*) AS n FROM students WHERE school_id = $1 AND status = 'active'`, [p.h.b.id]),
    )
    expect(b.attendance).toMatchObject({
      present: 0,
      total: 0,
      rate: null,
      sectionsMarked: 0,
      belowThreshold: 0,
      studentsCounted: 0,
    })
    expect(b.syllabus).toMatchObject({ plans: 0, actualPct: null, expectedPct: null })
    expect(b.fees).toMatchObject({ collectedTodayPaise: 0 })
    const mineA = new Set(Object.values(students))
    const figures = await ok<ApiStudentFigures>('adminB', '/dashboard/students')
    expect(figures.students.length).toBeGreaterThan(0)
    expect(figures.students.some((s) => mineA.has(s.studentId))).toBe(false)
    expect(figures.students.every((s) => s.attendancePct === null && s.attendanceDays === 0)).toBe(true)
    expect((await ok<ApiBelowThresholdReport>('adminB', '/reports/below-threshold')).rows).toEqual([])
    // A's section is nothing to B.
    expect(
      (await ok<ApiBelowThresholdReport>('adminB', `/reports/below-threshold?sectionId=${p.sections.own}`)).rows,
    ).toEqual([])
    const admissionsA = (
      await q<{ admission_no: string }>('SELECT admission_no FROM students WHERE school_id = $1', [p.h.a.id])
    ).map((r) => r.admission_no)
    const before = (await auditOf(p.h.b.id)).length
    const file = await exportFile('adminB', { report: 'data-gaps' })
    expect(file.status).toBe(200)
    for (const admission of admissionsA) expect(file.text).not.toContain(`,${admission},`)
    expect(await auditOf(p.h.b.id)).toHaveLength(before + 1)
    const staff = await ok<ApiStaffFigures>('adminB', '/dashboard/staff')
    expect(
      staff.staff.some((s) => Object.values(p.staffIds).includes(s.staffId) && s.staffId !== p.staffIds.adminB),
    ).toBe(false)
  })
})
