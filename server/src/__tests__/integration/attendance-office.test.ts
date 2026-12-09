// Attendance for the office and the parents, student leave and staff check-ins (Prompt 14; PRD ATT-4, ATT-5, ATT-6),
// end to end against Postgres: the daily view (the latest register of the day wins), the console's Today and its
// "sections marked" count, head counts, marking on a teacher's behalf, the monthly register, the leave flow and its
// permissions, approved leave pre-filling a register, check-in rules, manual entries, the corrections audit, and
// school B never reaching school A's rows.
//
// School A (people harness): section 1-A is the teacher's (T-001), 2-A the other teacher's; two students in each. The
// parent (phoneA) has one child, the first student of 1-A. The clock is fixed at Friday 2 October 2026, 10:00 IST; the
// synthetic school's first bell is 09:00.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiOpenRegister, ApiRegister, MarkStatus } from '@shared/attendance'
import {
  sectionsMarked,
  type ApiAttendanceOverview,
  type ApiCorrectionEntry,
  type ApiHeadcount,
  type ApiLeaveRequest,
  type ApiSectionMonth,
  type ApiStaffDay,
  type ApiStudentDays,
} from '@shared/attendance-office'
import type { Page } from '@shared/people'
import { randomBytes } from 'node:crypto'
import { guardians, studentGuardians } from '../../db/core-schema'
import { withSchool } from '../../db/school-scope'
import { uuidv7 } from '../../lib/uuid'
import { Browser, lastCode } from './auth-harness'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
let roster: { own: string[]; other: string[] }
/** A third section at school A with no students (a section still on paper). */
let paperSection: string

const TODAY = '2026-10-02'
const REGISTERS = '/api/v1/attendance/registers'

beforeAll(async () => {
  p = await createPeopleHarness()
  const rosterOf = async (sectionId: string) =>
    (
      await p.h.db.pool.query<{ id: string }>(
        `SELECT student_id AS id FROM enrolments WHERE section_id = $1 AND status = 'active' ORDER BY roll_no`,
        [sectionId],
      )
    ).rows.map((r) => r.id)
  roster = { own: await rosterOf(p.sections.own), other: await rosterOf(p.sections.other) }
  // 3-A: a class on paper (the superuser adds it, as onboarding would).
  paperSection = uuidv7()
  const { rows } = await p.h.db.pool.query<{ year: string }>(
    `SELECT academic_year_id AS year FROM sections WHERE id = $1`,
    [p.sections.own],
  )
  const classId = uuidv7()
  await p.h.db.pool.query(`INSERT INTO classes (id, school_id, name, sort_order) VALUES ($1, $2, '3', 3)`, [
    classId,
    p.h.a.id,
  ])
  await p.h.db.pool.query(
    `INSERT INTO sections (id, school_id, academic_year_id, class_id, name) VALUES ($1, $2, $3, $4, 'A')`,
    [paperSection, p.h.a.id, rows[0]!.year, classId],
  )
  // The job queue, so a register's absent alert (Prompt 15) is queued as in the running app.
  await p.h.runtime.jobs.start()
}, 120_000)

afterAll(async () => {
  await p?.h.runtime.jobs.stop()
  await p?.close()
}, 30_000)

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const put = <T = Record<string, unknown>>(b: Browser, path: string, body: unknown, headers = key()) =>
  b.request<T>('PUT', path, body, headers)

function marks(sectionId: string, statuses: MarkStatus[]) {
  const ids = sectionId === p.sections.own ? roster.own : roster.other
  return ids.map((studentId, i) => ({ studentId, status: statuses[i] ?? 'present' }))
}

async function submit(b: Browser, sectionId: string, date: string, period: number | null, statuses: MarkStatus[]) {
  const r = await b.post<ApiRegister>(REGISTERS, { sectionId, date, period, marks: marks(sectionId, statuses) }, key())
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

async function auditFor(entityId: string) {
  const { rows } = await p.h.db.pool.query(
    `SELECT action, actor_id, before, after FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`,
    [entityId],
  )
  return rows
}

const child = () => roster.own[0]!

describe('the daily view: the latest register of the day (ATT-5)', () => {
  it('a period absence after a present morning makes the day absent for the parent', async () => {
    const teacher = await p.as('teacher')
    await submit(teacher, p.sections.own, '2026-09-21', null, ['present'])
    await submit(teacher, p.sections.own, '2026-09-21', 2, ['present'])
    await submit(teacher, p.sections.own, '2026-09-21', 1, ['late'])
    const parent = await p.asParent()
    let r = await parent.get<ApiStudentDays>(`/api/v1/attendance/students/${child()}/days?from=2026-09-21`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.days).toEqual([expect.objectContaining({ date: '2026-09-21', period: 2, status: 'present' })])

    // Period 2 (the synthetic school's last bell) corrected to absent by the office (an earlier day's register is
    // locked for the teacher): the day is absent.
    const admin = await p.as('admin')
    const open = await teacher.get<ApiOpenRegister>(
      `${REGISTERS}/open?sectionId=${p.sections.own}&date=2026-09-21&period=2`,
    )
    const corrected = await admin.post<ApiRegister>(
      `${REGISTERS}/${open.body.register!.id}/corrections`,
      { reason: 'Left after lunch', marks: [{ studentId: child(), status: 'absent' }] },
      key(),
    )
    expect(corrected.status, JSON.stringify(corrected.body)).toBe(200)
    r = await parent.get<ApiStudentDays>(`/api/v1/attendance/students/${child()}/days?from=2026-09-21&to=2026-09-21`)
    expect(r.body.days).toEqual([
      expect.objectContaining({ date: '2026-09-21', period: 2, status: 'absent', markedBy: expect.any(Object) }),
    ])
  })

  it('the morning register alone is the day', async () => {
    const teacher = await p.as('teacher')
    await submit(teacher, p.sections.own, '2026-09-22', null, ['leave'])
    const parent = await p.asParent()
    const r = await parent.get<ApiStudentDays>(`/api/v1/attendance/students/${child()}/days?from=2026-09-22`)
    expect(r.body.days).toEqual([expect.objectContaining({ period: null, status: 'leave' })])
  })

  it("a parent reads only their own child; a teacher her own class's students; others 403 or 404", async () => {
    const parent = await p.asParent()
    expect((await parent.get(`/api/v1/attendance/students/${roster.own[1]}/days?from=${TODAY}`)).status).toBe(403)
    expect((await parent.get(`/api/v1/attendance/students/${uuidv7()}/days?from=${TODAY}`)).status).toBe(403)
    const teacher = await p.as('teacher')
    expect((await teacher.get(`/api/v1/attendance/students/${child()}/days?from=${TODAY}`)).status).toBe(200)
    expect((await teacher.get(`/api/v1/attendance/students/${roster.other[0]}/days?from=${TODAY}`)).status).toBe(403)
    const admin = await p.as('admin')
    expect((await admin.get(`/api/v1/attendance/students/${uuidv7()}/days?from=${TODAY}`)).status).toBe(404)
  })
})

describe("the console's Today (ATT-4)", () => {
  it('"sections marked" counts the morning registers and head counts, exactly', async () => {
    const admin = await p.as('admin')
    let r = await admin.get<ApiAttendanceOverview>(`/api/v1/attendance/overview?date=${TODAY}`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.sections.map((s) => s.section.label)).toEqual(['1-A', '2-A', '3-A'])
    expect(sectionsMarked(r.body.sections)).toEqual({ marked: 0, total: 3 })
    expect(r.body.sections.map((s) => s.enrolled)).toEqual([2, 2, 0])

    // The office marks 1-A's morning register on the teacher's behalf: audited as the admin, named as the admin.
    const register = await submit(admin, p.sections.own, TODAY, null, ['absent'])
    expect(register.markedBy).toMatchObject({ staffId: p.staffIds.admin })
    const { rows: who } = await p.h.db.pool.query<{ id: string }>(`SELECT user_id AS id FROM staff WHERE id = $1`, [
      p.staffIds.admin,
    ])
    expect(await auditFor(register.id)).toEqual([
      expect.objectContaining({ action: 'attendance.submit', actor_id: who[0]!.id }),
    ])
    // The same path as the teacher's: the absent alert (Prompt 15) is queued with the office's register.
    const { rows: jobs } = await p.h.db.pool.query<{ data: { registerId?: string } }>(
      `SELECT data FROM ${p.h.db.jobsSchema}.job WHERE name = 'absent-alert'`,
    )
    expect(jobs.map((j) => JSON.stringify(j.data))).toEqual(
      expect.arrayContaining([expect.stringContaining(register.id)]),
    )
    // A period register alone doesn't mark a section's day.
    await submit(admin, p.sections.other, TODAY, 1, [])
    // 3-A is on paper: a head count.
    const hc = await put<ApiHeadcount>(admin, '/api/v1/attendance/headcounts', {
      sectionId: paperSection,
      date: TODAY,
      present: 30,
      total: 34,
    })
    expect(hc.status, JSON.stringify(hc.body)).toBe(200)

    r = await admin.get<ApiAttendanceOverview>(`/api/v1/attendance/overview?date=${TODAY}`)
    const counted = sectionsMarked(r.body.sections)
    const { rows } = await p.h.db.pool.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM attendance_registers WHERE school_id = $1 AND register_date = $2 AND period IS NULL)
            + (SELECT count(*) FROM section_headcounts WHERE school_id = $1 AND headcount_date = $2) AS n`,
      [p.h.a.id, TODAY],
    )
    expect(counted).toEqual({ marked: Number(rows[0]!.n), total: 3 })
    expect(counted.marked).toBe(2)
    expect(r.body.sections[0]!.morning).toMatchObject({ counts: { total: 2, absent: 1 } })
    expect(r.body.sections[2]!.headcount).toMatchObject({ present: 30, total: 34, markedAt: '10:00' })
    // Who is absent today, in the daily view.
    expect(r.body.absentees).toEqual([expect.objectContaining({ sectionId: p.sections.own, period: null })])
    expect(r.body.absentees[0]!.student.id).toBe(child())
  })

  it('a re-count replaces the head count and is audited; a section with students is marked by name instead', async () => {
    const admin = await p.as('admin')
    const again = await put<ApiHeadcount>(admin, '/api/v1/attendance/headcounts', {
      sectionId: paperSection,
      date: TODAY,
      present: 31,
      total: 34,
    })
    expect(again.status).toBe(200)
    expect(again.body.present).toBe(31)
    const entries = await auditFor(again.body.id)
    expect(entries.map((e) => e.action)).toEqual(['attendance.headcount', 'attendance.headcount'])
    expect(entries[1]).toMatchObject({ before: { present: 30 }, after: { present: 31 } })
    const roster = await put(admin, '/api/v1/attendance/headcounts', {
      sectionId: p.sections.own,
      date: TODAY,
      present: 1,
      total: 2,
    })
    expect(roster.status).toBe(409)
    expect(roster.body).toMatchObject({ error: { details: { reason: 'has_roster' } } })
    const tooMany = await put(admin, '/api/v1/attendance/headcounts', {
      sectionId: paperSection,
      date: TODAY,
      present: 40,
      total: 34,
    })
    expect(tooMany.status).toBe(400)
    const future = await put(admin, '/api/v1/attendance/headcounts', {
      sectionId: paperSection,
      date: '2026-10-03',
      present: 30,
      total: 34,
    })
    expect(future.status).toBe(400)
  })

  it('only whole-school roles read the overview and the corrections; a teacher counts only her own sections', async () => {
    const teacher = await p.as('teacher')
    expect((await teacher.get(`/api/v1/attendance/overview?date=${TODAY}`)).status).toBe(403)
    expect((await teacher.get(`/api/v1/attendance/corrections?from=2026-09-01&to=${TODAY}`)).status).toBe(403)
    expect(
      (
        await put(teacher, '/api/v1/attendance/headcounts', {
          sectionId: paperSection,
          date: TODAY,
          present: 1,
          total: 2,
        })
      ).status,
    ).toBe(403)
    const parent = await p.asParent()
    expect((await parent.get(`/api/v1/attendance/overview?date=${TODAY}`)).status).toBe(403)
  })

  it('the corrections audit lists each correction with its register and students, newest first', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<Page<ApiCorrectionEntry>>(`/api/v1/attendance/corrections?from=2026-09-01&to=${TODAY}`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.items[0]).toMatchObject({
      date: '2026-09-21',
      period: 2,
      reason: 'Left after lunch',
      section: { label: '1-A' },
      changes: [{ studentId: child(), from: 'present', to: 'absent' }],
      students: [expect.objectContaining({ id: child() })],
    })
  })
})

describe('the monthly register (ATT-4)', () => {
  it('students × days from the daily view, for the office and the class teacher only', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<ApiSectionMonth>(`/api/v1/attendance/sections/${p.sections.own}/month?month=2026-09`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.roster.map((s) => s.id)).toEqual(roster.own)
    expect(r.body.days).toEqual(
      expect.arrayContaining([
        { studentId: child(), date: '2026-09-21', period: 2, status: 'absent' },
        { studentId: child(), date: '2026-09-22', period: null, status: 'leave' },
      ]),
    )
    const teacher = await p.as('teacher')
    expect((await teacher.get(`/api/v1/attendance/sections/${p.sections.own}/month?month=2026-09`)).status).toBe(200)
    expect((await teacher.get(`/api/v1/attendance/sections/${p.sections.other}/month?month=2026-09`)).status).toBe(403)
    expect((await admin.get(`/api/v1/attendance/sections/${uuidv7()}/month?month=2026-09`)).status).toBe(404)
    expect((await admin.get(`/api/v1/attendance/sections/${p.sections.own}/month?month=2026-13`)).status).toBe(400)
  })
})

describe('student leave (ATT-5): the parent applies, the class teacher decides', () => {
  let request: ApiLeaveRequest

  it('a parent applies for their own child: pending, audited', async () => {
    const parent = await p.asParent()
    const r = await parent.post<ApiLeaveRequest>(
      '/api/v1/attendance/leave',
      {
        studentId: child(),
        from: '2026-10-05',
        to: '2026-10-06',
        reason: 'Family function',
        note: 'Wedding in Mysuru',
      },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    request = r.body
    expect(request).toMatchObject({
      status: 'pending',
      from: '2026-10-05',
      to: '2026-10-06',
      student: { id: child(), sectionId: p.sections.own },
      appliedOn: TODAY,
      decidedBy: null,
    })
    expect(request.appliedBy.guardianId).not.toBeNull()
    const [entry] = await auditFor(request.id)
    expect(entry).toMatchObject({ action: 'student_leave.apply' })
    // The reason and note are the family's own words (often health): never kept in the audit log.
    expect(entry.after).not.toHaveProperty('note')
    expect(entry.after).not.toHaveProperty('reason')
  })

  it('refuses overlapping days, bad ranges, another family’s child, and other roles', async () => {
    const parent = await p.asParent()
    const overlap = await parent.post(
      '/api/v1/attendance/leave',
      { studentId: child(), from: '2026-10-06', to: '2026-10-07', reason: 'Travel' },
      key(),
    )
    expect(overlap.status).toBe(409)
    expect(overlap.body).toMatchObject({ error: { details: { reason: 'overlapping_request' } } })
    const backwards = await parent.post(
      '/api/v1/attendance/leave',
      { studentId: child(), from: '2026-10-09', to: '2026-10-08', reason: 'Travel' },
      key(),
    )
    expect(backwards.status).toBe(400)
    const other = await parent.post(
      '/api/v1/attendance/leave',
      { studentId: roster.own[1], from: '2026-10-09', to: '2026-10-09', reason: 'Travel' },
      key(),
    )
    expect(other.status).toBe(403)
    const teacher = await p.as('teacher')
    const asTeacher = await teacher.post(
      '/api/v1/attendance/leave',
      { studentId: child(), from: '2026-10-09', to: '2026-10-09', reason: 'Travel' },
      key(),
    )
    expect(asTeacher.status).toBe(403)
  })

  it('only the class teacher decides: not another teacher, not the office, not the parent', async () => {
    for (const person of ['otherTeacher', 'admin', 'principal'] as const) {
      const b = await p.as(person)
      const r = await b.post(`/api/v1/attendance/leave/${request.id}/decision`, { decision: 'approved' }, key())
      expect(r.status, person).toBe(403)
    }
    const parent = await p.asParent()
    expect(
      (await parent.post(`/api/v1/attendance/leave/${request.id}/decision`, { decision: 'approved' }, key())).status,
    ).toBe(403)
    // A request that doesn't exist looks the same to a teacher as one outside her class.
    const teacher = await p.as('teacher')
    expect(
      (await teacher.post(`/api/v1/attendance/leave/${uuidv7()}/decision`, { decision: 'approved' }, key())).status,
    ).toBe(403)
  })

  it('the class teacher approves once (a resend replays; a second decision is refused), audited', async () => {
    const teacher = await p.as('teacher')
    const same = key()
    const r = await teacher.post<ApiLeaveRequest>(
      `/api/v1/attendance/leave/${request.id}/decision`,
      { decision: 'approved' },
      same,
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ status: 'approved', decidedBy: { staffId: p.staffIds.teacher } })
    const replay = await teacher.post<ApiLeaveRequest>(
      `/api/v1/attendance/leave/${request.id}/decision`,
      { decision: 'approved' },
      same,
    )
    expect(replay.status).toBe(200)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    const again = await teacher.post(`/api/v1/attendance/leave/${request.id}/decision`, { decision: 'declined' }, key())
    expect(again.status).toBe(409)
    expect((await auditFor(request.id)).map((e) => e.action)).toEqual(['student_leave.apply', 'student_leave.decide'])
  })

  it('the lists: the parent sees their child’s, the class teacher her class’s, another teacher none', async () => {
    const parent = await p.asParent()
    const mine = await parent.get<Page<ApiLeaveRequest>>('/api/v1/attendance/leave')
    expect(mine.body.items.map((l) => [l.id, l.status])).toEqual([[request.id, 'approved']])
    const teacher = await p.as('teacher')
    expect((await teacher.get<Page<ApiLeaveRequest>>('/api/v1/attendance/leave')).body.total).toBe(1)
    const other = await p.as('otherTeacher')
    expect((await other.get<Page<ApiLeaveRequest>>('/api/v1/attendance/leave')).body.total).toBe(0)
    const admin = await p.as('admin')
    const pending = await admin.get<Page<ApiLeaveRequest>>('/api/v1/attendance/leave?status=pending')
    expect(pending.body.total).toBe(0)
  })

  it('approved leave pre-fills the register: the child starts on leave, with the reason (ATT-2)', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.get<ApiOpenRegister>(`${REGISTERS}/open?sectionId=${p.sections.own}&date=2026-10-02`)
    // 2 October isn't in the leave: nobody starts on leave.
    expect(r.body.prefill.find((x) => x.studentId === child())).toMatchObject({ source: 'register' })
    // Leave for today, applied and approved, starts the child as on leave in the period register.
    const parent = await p.asParent()
    const today = await parent.post<ApiLeaveRequest>(
      '/api/v1/attendance/leave',
      { studentId: roster.own[0], from: '2026-10-01', to: '2026-10-01', reason: 'Sick' },
      key(),
    )
    expect(today.status, JSON.stringify(today.body)).toBe(201)
    await teacher.post(`/api/v1/attendance/leave/${today.body.id}/decision`, { decision: 'approved' }, key())
    const opened = await teacher.get<ApiOpenRegister>(`${REGISTERS}/open?sectionId=${p.sections.own}&date=2026-10-01`)
    expect(opened.body.prefill[0]).toEqual({ studentId: child(), status: 'leave', source: 'leave' })
    expect(opened.body.leave).toEqual([{ studentId: child(), reason: 'Sick', note: null }])
    // Another teacher reading the register (no right to mark it) gets no note; the class teacher does.
    const withNote = await parent.post<ApiLeaveRequest>(
      '/api/v1/attendance/leave',
      { studentId: child(), from: '2026-09-29', to: '2026-09-29', reason: 'Sick', note: 'Fever since Sunday' },
      key(),
    )
    await teacher.post(`/api/v1/attendance/leave/${withNote.body.id}/decision`, { decision: 'approved' }, key())
    const own = await teacher.get<ApiOpenRegister>(`${REGISTERS}/open?sectionId=${p.sections.own}&date=2026-09-29`)
    expect(own.body.leave).toEqual([{ studentId: child(), reason: 'Sick', note: 'Fever since Sunday' }])
    // The principal reads registers but doesn't mark them: she sees the leave, not the family's note.
    const principal = await p.as('principal')
    const read = await principal.get<ApiOpenRegister>(`${REGISTERS}/open?sectionId=${p.sections.own}&date=2026-09-29`)
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body.leave).toEqual([{ studentId: child(), reason: 'Sick', note: null }])
    // A declined request doesn't.
    const declined = await parent.post<ApiLeaveRequest>(
      '/api/v1/attendance/leave',
      { studentId: child(), from: '2026-09-30', to: '2026-09-30', reason: 'Travel' },
      key(),
    )
    await teacher.post(`/api/v1/attendance/leave/${declined.body.id}/decision`, { decision: 'declined' }, key())
    const plain = await teacher.get<ApiOpenRegister>(`${REGISTERS}/open?sectionId=${p.sections.own}&date=2026-09-30`)
    expect(plain.body.prefill[0]).toMatchObject({ status: 'present', source: 'default' })
  })

  it('the monthly register carries the approved leave over the month', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<ApiSectionMonth>(`/api/v1/attendance/sections/${p.sections.own}/month?month=2026-10`)
    expect(r.body.leave.map((l) => [l.from, l.status])).toEqual([
      ['2026-10-05', 'approved'],
      ['2026-10-01', 'approved'],
    ])
  })
})

describe('the decision reaches the family (bell + push; launch fix)', () => {
  // Every parent account behind the child's guardians hears, as homework and the absent alert reach them: the parent
  // who applied (phoneA) and a second guardian (Hindi) who signed in too.
  let secondPhone: string
  const DECIDED = ['notice.studentLeaveApproved', 'notice.studentLeaveDeclined']
  const userOf = async (phone: string) =>
    (await p.h.db.pool.query<{ id: string }>('SELECT id FROM users WHERE phone = $1', [phone])).rows[0]!.id
  const noticesFor = async (requestId: string) =>
    (
      await p.h.db.pool.query<{
        school_id: string
        user_id: string
        title_key: string
        title_vars: Record<string, string>
        params: Record<string, string>
        link: string
        module: string
        language: string
      }>(
        `SELECT school_id, user_id, title_key, title_vars, params, link, module, language FROM notifications
          WHERE params ->> 'requestId' = $1 AND title_key = ANY($2::text[]) ORDER BY user_id`,
        [requestId, DECIDED],
      )
    ).rows
  const logged = async () =>
    (
      await p.h.db.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM message_log WHERE school_id = $1 AND purpose = 'student_leave'`,
        [p.h.a.id],
      )
    ).rows[0]!.n
  // Every channel the decision was ever logged on: push only, never a paid SMS or WhatsApp.
  const channels = async () =>
    (
      await p.h.db.pool.query<{ channel: string }>(
        `SELECT DISTINCT channel FROM message_log WHERE school_id = $1 AND purpose = 'student_leave'`,
        [p.h.a.id],
      )
    ).rows.map((r) => r.channel)
  async function apply(from: string) {
    const parent = await p.asParent()
    const r = await parent.post<ApiLeaveRequest>(
      '/api/v1/attendance/leave',
      { studentId: child(), from, to: from, reason: 'Sick', note: 'Fever since Sunday' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    return r.body
  }

  beforeAll(async () => {
    // A second guardian of the child, with their own phone and Hindi, signed in once (so they have an account).
    secondPhone = `${p.h.phoneA.slice(0, -5)}88888`
    await withSchool(p.h.appDb, p.h.a.id, async ({ tx, schoolId }) => {
      const id = uuidv7()
      await tx.insert(guardians).values({ id, schoolId, name: 'Second Guardian', phone: secondPhone, language: 'hi' })
      await tx.insert(studentGuardians).values({ schoolId, studentId: child(), guardianId: id, relation: 'mother' })
    })
    const browser = new Browser(p.h.app, p.h.a.subdomain)
    await browser.open()
    expect((await browser.post('/api/v1/auth/otp/request', { phone: secondPhone })).status).toBe(202)
    const r = await browser.post('/api/v1/auth/otp/verify', { phone: secondPhone, code: lastCode(p.h, secondPhone) })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    // The applying parent's phone has a device, so the push is sent and logged.
    await p.asParent()
    const parentUser = await userOf(p.h.phoneA)
    const { rows } = await p.h.db.pool.query<{ id: string }>(
      'SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1',
      [parentUser, p.h.a.id],
    )
    await p.h.db.pool.query(
      `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
      [
        uuidv7(),
        p.h.a.id,
        parentUser,
        rows[0]!.id,
        `https://fcm.googleapis.com/fcm/send/${randomBytes(24).toString('base64url')}`,
        randomBytes(65).toString('base64url'),
        randomBytes(16).toString('base64url'),
      ],
    )
  })

  it('an approval: one notice per parent account of the child, in their language, without the reason; pushed', async () => {
    const before = await logged()
    const request = await apply('2026-10-12')
    // Applying tells nobody.
    expect(await noticesFor(request.id)).toEqual([])
    const teacher = await p.as('teacher')
    const same = key()
    const path = `/api/v1/attendance/leave/${request.id}/decision`
    expect((await teacher.post(path, { decision: 'approved' }, same)).status).toBe(200)
    const told = await noticesFor(request.id)
    const parentUser = await userOf(p.h.phoneA)
    const secondUser = await userOf(secondPhone)
    expect(told.map((n) => n.user_id).sort()).toEqual([parentUser, secondUser].sort())
    for (const n of told) {
      expect(n).toMatchObject({
        school_id: p.h.a.id,
        title_key: 'notice.studentLeaveApproved',
        title_vars: { name: expect.any(String), date: '2026-10-12' },
        params: { requestId: request.id, studentId: child() },
        link: `/parent/attendance?child=${child()}`,
        module: 'att',
      })
      expect(Object.keys(n.title_vars).sort()).toEqual(['date', 'name'])
      // Neither the reason nor the note reaches the notice.
      expect(JSON.stringify(n)).not.toContain('Sick')
      expect(JSON.stringify(n)).not.toContain('Fever')
    }
    expect(told.find((n) => n.user_id === secondUser)!.language).toBe('hi')
    // The push went out once, to the applying parent's device, through the gateway (the job queue is running).
    await expect.poll(logged, { timeout: 10_000 }).toBe(before + 1)
    expect(await channels()).toEqual(['push'])

    // No-ops tell nobody: a resend replays, a second decision is refused, and the other side can't decide at all.
    expect((await teacher.post(path, { decision: 'approved' }, same)).headers.get('idempotent-replayed')).toBe('true')
    expect((await teacher.post(path, { decision: 'declined' }, key())).status).toBe(409)
    expect((await (await p.as('otherTeacher')).post(path, { decision: 'declined' }, key())).status).toBe(403)
    expect((await (await p.as('adminB')).post(path, { decision: 'declined' }, key())).status).toBeGreaterThanOrEqual(
      403,
    )
    expect(await noticesFor(request.id)).toHaveLength(2)
    expect(await logged()).toBe(before + 1)
  })

  it('a decline says so; nothing is ever written at school B', async () => {
    const request = await apply('2026-10-13')
    const teacher = await p.as('teacher')
    const r = await teacher.post(`/api/v1/attendance/leave/${request.id}/decision`, { decision: 'declined' }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const told = await noticesFor(request.id)
    expect(told).toHaveLength(2)
    expect(new Set(told.map((n) => n.title_key))).toEqual(new Set(['notice.studentLeaveDeclined']))
    expect(new Set(told.map((n) => n.school_id))).toEqual(new Set([p.h.a.id]))
    const atB = await p.h.db.pool.query(
      `SELECT 1 FROM notifications WHERE school_id = $1 AND title_key = ANY($2::text[])`,
      [p.h.b.id, DECIDED],
    )
    expect(atB.rowCount).toBe(0)
  })
})

describe('staff check-in and out (ATT-6)', () => {
  it('checks in once, at the server’s time: after the first bell is late', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.post<ApiStaffDay>('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ staffId: p.staffIds.teacher, status: 'late', checkIn: '10:00', source: 'app' })
    const again = await teacher.post('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())
    expect(again.status).toBe(409)
    expect(again.body).toMatchObject({ error: { details: { reason: 'already_checked_in' } } })
  })

  it('checks out once, after checking in; never for another day', async () => {
    const other = await p.as('otherTeacher')
    const early = await other.post('/api/v1/attendance/staff-days/me/check-out', { date: TODAY }, key())
    expect(early.status).toBe(409)
    const teacher = await p.as('teacher')
    const out = await teacher.post<ApiStaffDay>('/api/v1/attendance/staff-days/me/check-out', { date: TODAY }, key())
    expect(out.status).toBe(200)
    expect(out.body).toMatchObject({ checkIn: '10:00', checkOut: '10:00' })
    expect((await teacher.post('/api/v1/attendance/staff-days/me/check-out', { date: TODAY }, key())).status).toBe(409)
    const yesterday = await other.post('/api/v1/attendance/staff-days/me/check-in', { date: '2026-10-01' }, key())
    expect(yesterday.status).toBe(400)
    const tomorrow = await other.post('/api/v1/attendance/staff-days/me/check-in', { date: '2026-10-03' }, key())
    expect(tomorrow.status).toBe(400)
  })

  it('a parent, or someone without a staff record, has nobody to check in', async () => {
    const parent = await p.asParent()
    expect((await parent.post('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())).status).toBe(403)
    const accountant = await p.as('accountant')
    expect((await accountant.post('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())).status).toBe(
      403,
    )
  })

  it('the office records a day by hand, with a reason, audited; a teacher can’t', async () => {
    const admin = await p.as('admin')
    const url = `/api/v1/attendance/staff-days/${p.staffIds.otherTeacher}/2026-10-01`
    const bad = await put(admin, url, { status: 'leave', checkIn: '08:00', reason: 'Applied late' })
    expect(bad.status).toBe(400)
    const r = await put<ApiStaffDay>(admin, url, { status: 'present', checkIn: '08:05', reason: 'Device was down' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ status: 'present', checkIn: '08:05', source: 'manual', reason: 'Device was down' })
    const { rows } = await p.h.db.pool.query(
      `SELECT action, entity_key, after FROM audit_log WHERE action = 'staff_attendance.manual_entry'`,
    )
    expect(rows).toEqual([
      expect.objectContaining({ entity_key: '2026-10-01', after: expect.objectContaining({ status: 'present' }) }),
    ])
    expect(rows[0].after).not.toHaveProperty('reason')
    // The teacher, whom the office had recorded absent, checks in late: the audit keeps what it replaced.
    await put(admin, `/api/v1/attendance/staff-days/${p.staffIds.otherTeacher}/${TODAY}`, {
      status: 'absent',
      reason: 'Not here at 9',
    })
    const other = await p.as('otherTeacher')
    const late = await other.post<ApiStaffDay>('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())
    expect(late.body).toMatchObject({ status: 'late', source: 'app' })
    const { rows: checkIns } = await p.h.db.pool.query(
      `SELECT before, after FROM audit_log WHERE action = 'staff_attendance.check_in' AND entity_id = $1`,
      [p.staffIds.otherTeacher],
    )
    expect(checkIns).toEqual([
      expect.objectContaining({ before: expect.objectContaining({ status: 'absent', source: 'manual' }) }),
    ])
    const teacher = await p.as('teacher')
    expect((await put(teacher, url, { status: 'absent', reason: 'x' })).status).toBe(403)
    expect(
      (await put(admin, `/api/v1/attendance/staff-days/${uuidv7()}/2026-10-01`, { status: 'absent', reason: 'x' }))
        .status,
    ).toBe(404)
    expect(
      (
        await put(admin, `/api/v1/attendance/staff-days/${p.staffIds.otherTeacher}/2026-10-05`, {
          status: 'absent',
          reason: 'x',
        })
      ).status,
    ).toBe(400)
  })

  it('the office records a leaver’s days up to the last working day, not after', async () => {
    const leaver = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date, status, last_working_day)
       VALUES ($1, $2, 'T-099', 'Left Teacher', 'teaching', '2020-06-01', 'left', '2026-09-30')`,
      [leaver, p.h.a.id],
    )
    const admin = await p.as('admin')
    const before = await put(admin, `/api/v1/attendance/staff-days/${leaver}/2026-09-30`, {
      status: 'absent',
      reason: 'Last day, on leave',
    })
    expect(before.status, JSON.stringify(before.body)).toBe(200)
    const after = await put(admin, `/api/v1/attendance/staff-days/${leaver}/${TODAY}`, {
      status: 'absent',
      reason: 'x',
    })
    expect(after.status).toBe(404)
  })

  it('reads: the office the whole staff; each person their own days', async () => {
    const admin = await p.as('admin')
    const all = await admin.get<{ items: ApiStaffDay[] }>(`/api/v1/attendance/staff-days?from=2026-10-01&to=${TODAY}`)
    expect(all.status).toBe(200)
    expect(all.body.items.map((d) => [d.staffId, d.date])).toEqual(
      expect.arrayContaining([
        [p.staffIds.otherTeacher, '2026-10-01'],
        [p.staffIds.teacher, TODAY],
      ]),
    )
    const teacher = await p.as('teacher')
    const mine = await teacher.get<{ items: ApiStaffDay[] }>(
      `/api/v1/attendance/staff-days/me?from=2026-09-01&to=${TODAY}`,
    )
    expect(mine.body.items.map((d) => d.staffId)).toEqual([p.staffIds.teacher])
    expect((await teacher.get(`/api/v1/attendance/staff-days?from=${TODAY}`)).status).toBe(403)
  })
})

describe('school B never reaches school A', () => {
  it("reads and writes of A's students, sections, requests and staff are refused or not found", async () => {
    const adminB = await p.as('adminB')
    expect((await adminB.get(`/api/v1/attendance/students/${child()}/days?from=${TODAY}`)).status).toBe(404)
    expect((await adminB.get(`/api/v1/attendance/sections/${p.sections.own}/month?month=2026-09`)).status).toBe(404)
    const overview = await adminB.get<ApiAttendanceOverview>(`/api/v1/attendance/overview?date=${TODAY}`)
    expect(overview.body.sections.map((s) => s.section.id)).not.toContain(p.sections.own)
    expect(overview.body.absentees).toEqual([])
    expect((await adminB.get<Page<ApiLeaveRequest>>('/api/v1/attendance/leave')).body.total).toBe(0)
    const corrections = await adminB.get<Page<ApiCorrectionEntry>>(
      `/api/v1/attendance/corrections?from=2026-09-01&to=${TODAY}`,
    )
    expect(corrections.body.total).toBe(0)
    const staff = await adminB.get<{ items: ApiStaffDay[] }>(`/api/v1/attendance/staff-days?from=${TODAY}`)
    expect(staff.body.items.map((d) => d.staffId)).not.toContain(p.staffIds.teacher)
    expect(
      (
        await put(adminB, '/api/v1/attendance/headcounts', {
          sectionId: paperSection,
          date: TODAY,
          present: 1,
          total: 2,
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await put(adminB, `/api/v1/attendance/staff-days/${p.staffIds.teacher}/${TODAY}`, {
          status: 'absent',
          reason: 'x',
        })
      ).status,
    ).toBe(404)
  })
})
