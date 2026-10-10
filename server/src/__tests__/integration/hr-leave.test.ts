// Staff leave and the holiday list (Prompt 28; PRD HR-1), end to end against Postgres: balances from the ledger, day
// counts on the school's calendar, the overlap and balance rules, who may decide whose request (never their own), the
// races (two approvals of one request, two applications for the last days), cancellation and its reversal entry, leave
// without pay for payroll, a holiday change counting approved leave again, staff attendance and the timetable reading
// approved leave, permissions per role, and school B never reaching school A's rows.
//
// School A (people harness): staff N-001 (admin), P-001 (principal), T-001 (teacher), T-002 (the other teacher), all on
// the staff since 2024, so each has the whole quota (CL 12 days, SL 10, EL 15). The accountant has no staff record.
// The clock is fixed at Friday 2 October 2026, 10:00 IST. Monday 5 October is a holiday (added below); the school
// works Monday to Saturday.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiStaffDay } from '@shared/attendance-office'
import type {
  ApiHolidayList,
  ApiLeaveBalance,
  ApiLeaveBalances,
  ApiMyLeave,
  ApiStaffAway,
  ApiStaffLeaveRequest,
  ApiUnpaidLeave,
  HolidayWriteResult,
} from '@shared/hr'
import type { Page } from '@shared/people'
import type { FreeTeacher } from '@shared/timetable'
import { uuidv7 } from '../../lib/uuid'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
let yearId: string

const TODAY = '2026-10-02'
const LEAVE = '/api/v1/hr/leave'

beforeAll(async () => {
  p = await createPeopleHarness()
  const { rows } = await p.h.db.pool.query<{ id: string }>(
    `SELECT id FROM academic_years WHERE school_id = $1 AND is_current`,
    [p.h.a.id],
  )
  yearId = rows[0]!.id
  for (const school of [p.h.a.id, p.h.b.id]) {
    await p.h.db.pool.query(
      `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
       SELECT $1, $2, y.id, '2026-10-05', '2026-10-05', 'Founders Day', 'school'
         FROM academic_years y WHERE y.school_id = $2 AND y.is_current`,
      [uuidv7(), school],
    )
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const key = () => ({ headers: { 'idempotency-key': p.key() } })
type Refusal = { error: { code: string; message: string; details?: { reason?: string } & Record<string, unknown> } }

async function apply(
  who: Person,
  body: { typeCode: string; from: string; to: string; halfDay?: boolean; reason?: string },
  expected = 201,
) {
  const b = await p.as(who)
  const r = await b.post<ApiStaffLeaveRequest & Refusal>(
    `${LEAVE}/requests`,
    { reason: 'Family function', ...body },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

async function decide(who: Person, id: string, decision: 'approved' | 'rejected', expected = 200, note?: string) {
  const b = await p.as(who)
  const r = await b.post<ApiStaffLeaveRequest & Refusal>(
    `${LEAVE}/requests/${id}/decision`,
    { decision, ...(note ? { note } : {}) },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

async function cancel(who: Person, id: string, expected = 200) {
  const b = await p.as(who)
  const r = await b.post<ApiStaffLeaveRequest & Refusal>(`${LEAVE}/requests/${id}/cancel`, {}, key())
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

async function mine(who: Person) {
  const r = await (await p.as(who)).get<ApiMyLeave>(`${LEAVE}/me`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

const balance = (list: ApiLeaveBalance[], typeCode: string, staffId?: string) =>
  list.find((b) => b.typeCode === typeCode && (!staffId || b.staffId === staffId))!

async function ledger(staffId: string, typeCode: string) {
  // In the order they were posted (the test clock stands still, so times and ids don't order them).
  const { rows } = await p.h.db.pool.query<{ kind: string; half_days: number }>(
    `SELECT e.kind, e.half_days FROM leave_balance_entries e JOIN leave_types t ON t.id = e.leave_type_id
      WHERE e.staff_id = $1 AND t.code = $2 ORDER BY e.ctid`,
    [staffId, typeCode],
  )
  return rows.map((r) => [r.kind, Number(r.half_days)])
}

async function leaveDays(requestId: string) {
  const { rows } = await p.h.db.pool.query<{ d: string; half_days: number; paid: boolean }>(
    `SELECT leave_date::text AS d, half_days, paid FROM staff_leave_days WHERE leave_request_id = $1 ORDER BY leave_date`,
    [requestId],
  )
  return rows.map((r) => [r.d, Number(r.half_days)])
}

async function notices(userEmailPrefix: string) {
  const { rows } = await p.h.db.pool.query<{ title_key: string; title_vars: Record<string, string>; link: string }>(
    `SELECT n.title_key, n.title_vars, n.link FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE u.email = $1 AND n.school_id = $2 ORDER BY n.created_at, n.id`,
    [`${userEmailPrefix}@people.example`, p.h.a.id],
  )
  return rows
}

async function audits(entityId: string) {
  const { rows } = await p.h.db.pool.query<{ action: string; before: unknown; after: Record<string, unknown> }>(
    `SELECT action, before, after FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`,
    [entityId],
  )
  return rows
}

let teacherRequest: ApiStaffLeaveRequest

describe('balances come from entitlements (the ledger)', () => {
  it("a staff member reads their own leave: the year's quota for each type, the calendar, no requests", async () => {
    const me = await mine('teacher')
    expect(me.today).toBe(TODAY)
    expect(me.year).toEqual({ label: '2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31' })
    expect(me.types.map((t) => [t.code, t.paid, t.quotaHalfDays])).toEqual([
      ['CL', true, 24],
      ['SL', true, 20],
      ['EL', true, 30],
      ['LOP', false, null],
    ])
    expect(me.staff.id).toBe(p.staffIds.teacher)
    // Leave without pay has no balance.
    expect(me.balances.map((b) => [b.typeCode, b.entitledHalfDays, b.availableHalfDays, b.pendingHalfDays])).toEqual([
      ['CL', 24, 24, 0],
      ['SL', 20, 20, 0],
      ['EL', 30, 30, 0],
    ])
    expect(me.calendar.workingDays).toEqual([1, 2, 3, 4, 5, 6])
    expect(me.calendar.holidays.map((h) => [h.date, h.name])).toEqual([['2026-10-05', 'Founders Day']])
    expect(me.requests).toEqual([])
    // A read writes nothing: the grant is added from the rule until it is posted.
    expect(await ledger(p.staffIds.teacher, 'CL')).toEqual([])
  })

  it('a parent, and staff without a staff record here, have no leave of their own', async () => {
    expect((await (await p.asParent()).get(`${LEAVE}/me`)).status).toBe(403)
    expect((await (await p.as('accountant')).get(`${LEAVE}/me`)).status).toBe(403)
    const r = await (
      await p.as('accountant')
    ).post<Refusal>(
      `${LEAVE}/requests`,
      { typeCode: 'CL', from: '2026-10-07', to: '2026-10-07', reason: 'Personal work' },
      key(),
    )
    expect(r.status).toBe(403)
  })

  it("HR reads everyone's balances; a teacher and a parent can't", async () => {
    const r = await (await p.as('admin')).get<ApiLeaveBalances>(`${LEAVE}/balances`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.staff).toHaveLength(4)
    expect(r.body.balances).toHaveLength(12)
    expect(r.body.balances.every((b) => b.availableHalfDays === b.entitledHalfDays)).toBe(true)
    expect((await (await p.as('principal')).get(`${LEAVE}/balances`)).status).toBe(200)
    expect((await (await p.as('accountant')).get(`${LEAVE}/balances`)).status).toBe(200)
    expect((await (await p.as('teacher')).get(`${LEAVE}/balances`)).status).toBe(403)
    expect((await (await p.asParent()).get(`${LEAVE}/balances`)).status).toBe(403)
  })
})

describe('applying', () => {
  it('counts working days only: a Sunday and a holiday inside the range are left out', async () => {
    // Sat 3, (Sun 4), (Mon 5 Founders Day), Tue 6: two days.
    teacherRequest = (await apply('teacher', {
      typeCode: 'CL',
      from: '2026-10-03',
      to: '2026-10-06',
    })) as ApiStaffLeaveRequest
    expect(teacherRequest).toMatchObject({
      typeCode: 'CL',
      from: '2026-10-03',
      to: '2026-10-06',
      halfDay: false,
      halfDays: 4,
      paid: true,
      status: 'pending',
      appliedOn: TODAY,
      decidedBy: null,
    })
    expect(teacherRequest.staff).toMatchObject({ id: p.staffIds.teacher, employeeId: 'T-001' })
    const me = await mine('teacher')
    expect(balance(me.balances, 'CL')).toMatchObject({ availableHalfDays: 24, pendingHalfDays: 4 })
    expect(me.requests.map((r) => r.id)).toEqual([teacherRequest.id])
    // The first write posts the year's grants, once.
    expect(await ledger(p.staffIds.teacher, 'CL')).toEqual([['grant', 24]])
    expect(await ledger(p.staffIds.teacher, 'EL')).toEqual([['grant', 30]])
  })

  it('is audited without the reason, and tells the people who decide (never the applicant)', async () => {
    const entries = await audits(teacherRequest.id)
    expect(entries.map((e) => e.action)).toEqual(['staff_leave.apply'])
    expect(entries[0]!.after).toMatchObject({ type: 'CL', from: '2026-10-03', to: '2026-10-06', days: 2 })
    expect(JSON.stringify(entries[0]!.after)).not.toContain('Family function')
    for (const who of ['principal', 'admin']) {
      const got = await notices(who)
      expect(got.map((n) => n.title_key)).toEqual(['notice.leave'])
      expect(got[0]!.title_vars).toMatchObject({ leaveType: 'CL', type: 'Casual leave' })
      expect(JSON.stringify(got[0]!.title_vars)).not.toContain('Family function')
    }
    expect((await notices('principal'))[0]!.link).toBe('/staff')
    expect((await notices('admin'))[0]!.link).toBe('/admin/hr?tab=leave')
    expect(await notices('teacher')).toEqual([])
  })

  it('a replay with the same key makes one request', async () => {
    const b = await p.as('principal')
    const headers = key()
    const body = { typeCode: 'EL', from: '2026-11-02', to: '2026-11-03', reason: 'Travel' }
    const first = await b.post<ApiStaffLeaveRequest>(`${LEAVE}/requests`, body, headers)
    const again = await b.post<ApiStaffLeaveRequest>(`${LEAVE}/requests`, body, headers)
    expect([first.status, again.status]).toEqual([201, 201])
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.body.id).toBe(first.body.id)
    expect((await mine('principal')).requests).toHaveLength(1)
  })

  it('refuses a request that overlaps one of the person’s pending or approved requests', async () => {
    const r = (await apply('teacher', { typeCode: 'SL', from: '2026-10-06', to: '2026-10-07' }, 409)) as Refusal
    expect(r.error.details).toMatchObject({ reason: 'overlapping_request', requestId: teacherRequest.id })
    // A half day on a day already asked for overlaps too.
    const half = (await apply(
      'teacher',
      { typeCode: 'SL', from: '2026-10-03', to: '2026-10-03', halfDay: true },
      409,
    )) as Refusal
    expect(half.error.details?.reason).toBe('overlapping_request')
  })

  it('refuses dates that are not a request', async () => {
    const reasonOf = async (body: Parameters<typeof apply>[1]) =>
      ((await apply('teacher', body, 400)) as Refusal).error.details?.reason
    // Sunday and the holiday: no working day.
    expect(await reasonOf({ typeCode: 'CL', from: '2026-10-04', to: '2026-10-05' })).toBe('no_working_days')
    expect(await reasonOf({ typeCode: 'CL', from: '2026-10-08', to: '2026-10-09', halfDay: true })).toBe(
      'half_day_range',
    )
    expect(await reasonOf({ typeCode: 'CL', from: '2026-10-09', to: '2026-10-08' })).toBe('bad_dates')
    // More than a week ago.
    expect(await reasonOf({ typeCode: 'CL', from: '2026-09-24', to: '2026-09-24' })).toBe('too_early')
    // Across 31 March, and beyond the school's years.
    expect(await reasonOf({ typeCode: 'CL', from: '2027-03-30', to: '2027-04-02' })).toBe('spans_years')
    expect(await reasonOf({ typeCode: 'CL', from: '2027-04-05', to: '2027-04-06' })).toBe('outside_year')
    expect(await reasonOf({ typeCode: 'ZZ', from: '2026-10-08', to: '2026-10-08' })).toBe('no_such_type')
  })

  it('a half day takes half a day', async () => {
    const half = (await apply('teacher', {
      typeCode: 'SL',
      from: '2026-10-09',
      to: '2026-10-09',
      halfDay: true,
    })) as ApiStaffLeaveRequest
    expect(half).toMatchObject({ halfDay: true, halfDays: 1, from: '2026-10-09', to: '2026-10-09' })
    expect(balance((await mine('teacher')).balances, 'SL')).toMatchObject({ availableHalfDays: 20, pendingHalfDays: 1 })
    // Withdrawn by the applicant while it waits: the days are free again.
    const withdrawn = (await cancel('teacher', half.id)) as ApiStaffLeaveRequest
    expect(withdrawn).toMatchObject({ status: 'cancelled', decidedBy: null })
    expect(withdrawn.cancelledBy?.name).toContain('Teacher One')
    expect(balance((await mine('teacher')).balances, 'SL')).toMatchObject({ availableHalfDays: 20, pendingHalfDays: 0 })
    // Closed: it can't be cancelled or decided again.
    expect(((await cancel('teacher', half.id, 409)) as Refusal).error.details?.reason).toBe('already_closed')
    expect(((await decide('principal', half.id, 'approved', 409)) as Refusal).error.details?.reason).toBe(
      'already_decided',
    )
  })

  it('refuses more days than the balance has left, counting what is already asked for', async () => {
    // The teacher has 12 CL days, 2 of them asked for: 11 more is one too many.
    const r = (await apply('teacher', { typeCode: 'CL', from: '2026-11-02', to: '2026-11-13' }, 409)) as Refusal
    expect(r.error.details).toMatchObject({
      reason: 'insufficient_balance',
      availableHalfDays: 24,
      pendingHalfDays: 4,
      requestedHalfDays: 22,
    })
  })
})

describe('who may decide', () => {
  it("a teacher can't decide a request, not even her own; nor can the accountant or a parent", async () => {
    expect(((await decide('teacher', teacherRequest.id, 'approved', 403)) as Refusal).error.code).toBe('forbidden')
    await decide('otherTeacher', teacherRequest.id, 'approved', 403)
    await decide('accountant', teacherRequest.id, 'approved', 403)
    const parent = await p.asParent()
    const r = await parent.post(`${LEAVE}/requests/${teacherRequest.id}/decision`, { decision: 'approved' }, key())
    expect(r.status).toBe(403)
    expect((await mine('teacher')).requests.find((r) => r.id === teacherRequest.id)!.status).toBe('pending')
  })

  it('nobody decides their own: the principal’s request goes to the admin', async () => {
    const own = (await mine('principal')).requests[0]!
    const r = (await decide('principal', own.id, 'approved', 403)) as Refusal
    expect(r.error.details?.reason).toBe('own_request')
    const approved = (await decide('admin', own.id, 'approved')) as ApiStaffLeaveRequest
    expect(approved).toMatchObject({ status: 'approved', halfDays: 4 })
    expect(approved.decidedBy).toMatchObject({ staffId: p.staffIds.admin })
  })

  it('the row itself refuses a decision by its own applicant', async () => {
    await expect(
      p.h.db.pool.query(
        `UPDATE staff_leave_requests SET status = 'approved', decided_at = now(), decided_by_name = 'x',
                decided_by_staff_id = staff_id WHERE id = $1`,
        [teacherRequest.id],
      ),
    ).rejects.toThrow(/staff_leave_requests_not_own_decision/)
  })

  it('the principal approves with a note: the days are written and the ledger debited once', async () => {
    const approved = (await decide(
      'principal',
      teacherRequest.id,
      'approved',
      200,
      'Arrange cover',
    )) as ApiStaffLeaveRequest
    expect(approved).toMatchObject({ status: 'approved', halfDays: 4, decisionNote: 'Arrange cover', decidedOn: TODAY })
    expect(approved.decidedBy).toMatchObject({ staffId: p.staffIds.principal })
    expect(await leaveDays(teacherRequest.id)).toEqual([
      ['2026-10-03', 2],
      ['2026-10-06', 2],
    ])
    expect(await ledger(p.staffIds.teacher, 'CL')).toEqual([
      ['grant', 24],
      ['leave', -4],
    ])
    expect(balance((await mine('teacher')).balances, 'CL')).toMatchObject({
      entitledHalfDays: 24,
      usedHalfDays: 4,
      availableHalfDays: 20,
      pendingHalfDays: 0,
    })
    const entries = await audits(teacherRequest.id)
    expect(entries.map((e) => e.action)).toEqual(['staff_leave.apply', 'staff_leave.approve'])
    expect(entries[1]!.before).toMatchObject({ status: 'pending' })
    // The applicant is told, with the type and the first day only.
    const told = await notices('teacher')
    expect(told.map((n) => [n.title_key, n.link])).toEqual([['notice.leaveApproved', '/staff/me?tab=leave']])
    expect(told[0]!.title_vars).toEqual({ type: 'CL', date: '2026-10-03' })
  })

  it('a decision is made once', async () => {
    const r = (await decide('admin', teacherRequest.id, 'rejected', 409)) as Refusal
    expect(r.error.details).toMatchObject({ reason: 'already_decided', status: 'approved' })
    expect(await ledger(p.staffIds.teacher, 'CL')).toHaveLength(2)
  })

  it('a rejection takes nothing from the balance', async () => {
    const asked = (await apply('teacher', {
      typeCode: 'EL',
      from: '2026-12-01',
      to: '2026-12-02',
    })) as ApiStaffLeaveRequest
    const rejected = (await decide('admin', asked.id, 'rejected', 200, 'Exam week')) as ApiStaffLeaveRequest
    expect(rejected).toMatchObject({ status: 'rejected', decisionNote: 'Exam week' })
    expect(await leaveDays(asked.id)).toEqual([])
    expect(balance((await mine('teacher')).balances, 'EL')).toMatchObject({ availableHalfDays: 30, pendingHalfDays: 0 })
    expect((await notices('teacher')).map((n) => n.title_key)).toContain('notice.leaveRejected')
  })
})

describe('races', () => {
  it('two applications for the last day of a balance: one gets it, the other is refused', async () => {
    // The other teacher's casual leave is cut to one day (HR's adjustment, with a reason).
    const admin = await p.as('admin')
    const adjusted = await admin.post<ApiLeaveBalance>(
      `${LEAVE}/adjustments`,
      { staffId: p.staffIds.otherTeacher, typeCode: 'CL', halfDays: -22, reason: 'Leave taken before School OS' },
      key(),
    )
    expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(201)
    expect(adjusted.body).toMatchObject({ entitledHalfDays: 24, adjustedHalfDays: -22, availableHalfDays: 2 })

    const b = await p.as('otherTeacher')
    const ask = (day: string) =>
      b.post<ApiStaffLeaveRequest & Refusal>(
        `${LEAVE}/requests`,
        { typeCode: 'CL', from: day, to: day, reason: 'Personal work' },
        key(),
      )
    const results = await Promise.all([ask('2026-10-07'), ask('2026-10-08')])
    expect(results.map((r) => r.status).sort()).toEqual([201, 409])
    expect(results.find((r) => r.status === 409)!.body.error.details?.reason).toBe('insufficient_balance')
    expect(balance((await mine('otherTeacher')).balances, 'CL')).toMatchObject({
      availableHalfDays: 2,
      pendingHalfDays: 2,
    })
  })

  it('two approvals of the same request at once: one decides it, the ledger is debited once', async () => {
    const pending = (await mine('otherTeacher')).requests.find((r) => r.status === 'pending')!
    const [principal, admin] = [await p.as('principal'), await p.as('admin')]
    const go = (b: Browser) =>
      b.post<ApiStaffLeaveRequest & Refusal>(
        `${LEAVE}/requests/${pending.id}/decision`,
        { decision: 'approved' },
        key(),
      )
    const results = await Promise.all([go(principal), go(admin)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(results.find((r) => r.status === 409)!.body.error.details?.reason).toBe('already_decided')
    expect(await ledger(p.staffIds.otherTeacher, 'CL')).toEqual([
      ['grant', 24],
      ['adjustment', -22],
      ['leave', -2],
    ])
    expect(await leaveDays(pending.id)).toHaveLength(1)
    const now = balance((await mine('otherTeacher')).balances, 'CL')
    expect(now).toMatchObject({ availableHalfDays: 0, pendingHalfDays: 0, usedHalfDays: 2 })
    // Nothing left: another day is refused, but leave without pay is not.
    const more = (await apply('otherTeacher', { typeCode: 'CL', from: '2026-10-12', to: '2026-10-12' }, 409)) as Refusal
    expect(more.error.details?.reason).toBe('insufficient_balance')
  })

  it('the ledger can only be added to', async () => {
    await expect(p.h.db.pool.query(`UPDATE leave_balance_entries SET half_days = 99`)).rejects.toThrow(/append-only/)
    await expect(p.h.db.pool.query(`TRUNCATE leave_balance_entries`)).rejects.toThrow(/append-only/)
    // A school whose data is real never loses an entry.
    await expect(
      p.h.db.pool.query(`DELETE FROM leave_balance_entries WHERE school_id = $1`, [p.h.a.id]),
    ).rejects.toThrow(/permanent record/)
  })
})

describe('approved leave in staff attendance and the timetable', () => {
  let today: ApiStaffLeaveRequest

  it("shows in the person's staff days, and refuses a check-in on a day of leave", async () => {
    today = (await apply('otherTeacher', {
      typeCode: 'SL',
      from: TODAY,
      to: TODAY,
      reason: 'Fever',
    })) as ApiStaffLeaveRequest
    await decide('admin', today.id, 'approved')
    const admin = await p.as('admin')
    const days = await admin.get<{ items: ApiStaffDay[] }>(
      `/api/v1/attendance/staff-days?from=${TODAY}&to=2026-10-08&staffId=${p.staffIds.otherTeacher}`,
    )
    expect(days.status, JSON.stringify(days.body)).toBe(200)
    expect(days.body.items.map((d) => [d.date, d.status, d.source])).toEqual([
      [TODAY, 'leave', 'manual'],
      [expect.stringMatching(/^2026-10-0[78]$/), 'leave', 'manual'],
    ])
    expect(days.body.items[0]).toMatchObject({ reason: 'Sick leave (approved)', checkIn: null })
    const checkIn = await (
      await p.as('otherTeacher')
    ).post<Refusal>('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())
    expect(checkIn.status).toBe(409)
    expect(checkIn.body.error.details?.reason).toBe('on_leave')
  })

  it('who is away: the days of approved leave, for HR and the timetable', async () => {
    const admin = await p.as('admin')
    const away = await admin.get<{ items: ApiStaffAway[] }>(`${LEAVE}/away?from=${TODAY}&to=2026-10-06`)
    expect(away.status, JSON.stringify(away.body)).toBe(200)
    expect(away.body.items.map((a) => [a.date, a.staff.employeeId, a.typeCode, a.halfDays])).toEqual([
      [TODAY, 'T-002', 'SL', 2],
      ['2026-10-03', 'T-001', 'CL', 2],
      ['2026-10-06', 'T-001', 'CL', 2],
    ])
    // Never the reason.
    expect(JSON.stringify(away.body)).not.toContain('Fever')
    expect((await (await p.as('teacher')).get(`${LEAVE}/away?from=${TODAY}`)).status).toBe(403)
    expect((await admin.get(`${LEAVE}/away?from=${TODAY}&to=2027-01-31`)).status).toBe(400)
  })

  it("a teacher on leave for the day isn't offered as cover", async () => {
    const admin = await p.as('admin')
    const { rows } = await p.h.db.pool.query<{ id: string }>(
      `SELECT id FROM subjects WHERE school_id = $1 ORDER BY code LIMIT 1`,
      [p.h.a.id],
    )
    const free = (date: string) =>
      admin.get<FreeTeacher[]>(`/api/v1/timetable/free-teachers?date=${date}&period=1&subjectId=${rows[0]!.id}`)
    const saturday = await free('2026-10-03')
    expect(saturday.status, JSON.stringify(saturday.body)).toBe(200)
    expect(saturday.body.map((f) => f.teacherId)).not.toContain(p.staffIds.teacher)
    expect(saturday.body.map((f) => f.teacherId)).toContain(p.staffIds.otherTeacher)
    const friday = await free('2026-10-09')
    expect(friday.body.map((f) => f.teacherId)).toContain(p.staffIds.teacher)
  })

  it('once the leave has started only someone who decides leave cancels it: the days go and the ledger is credited back', async () => {
    expect(((await cancel('otherTeacher', today.id, 409)) as Refusal).error.details?.reason).toBe('started')
    // Another teacher can't touch it; the accountant doesn't decide leave.
    await cancel('teacher', today.id, 403)
    await cancel('accountant', today.id, 403)
    const cancelled = (await cancel('principal', today.id)) as ApiStaffLeaveRequest
    expect(cancelled).toMatchObject({ status: 'cancelled' })
    // The decision it had stays on the record.
    expect(cancelled.decidedBy).toMatchObject({ staffId: p.staffIds.admin })
    expect(await leaveDays(today.id)).toEqual([])
    expect(await ledger(p.staffIds.otherTeacher, 'SL')).toEqual([
      ['grant', 20],
      ['leave', -2],
      ['leave_reversal', 2],
    ])
    expect(balance((await mine('otherTeacher')).balances, 'SL')).toMatchObject({
      availableHalfDays: 20,
      usedHalfDays: 0,
    })
    expect((await audits(today.id)).map((e) => e.action)).toEqual([
      'staff_leave.apply',
      'staff_leave.approve',
      'staff_leave.cancel',
    ])
    expect((await notices('otherteacher')).map((n) => n.title_key)).toContain('notice.leaveCancelled')
    // The day is hers again: she can check in.
    const checkIn = await (
      await p.as('otherTeacher')
    ).post<ApiStaffDay>('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())
    expect(checkIn.status, JSON.stringify(checkIn.body)).toBe(200)
  })

  it('the applicant cancels an approved leave that has not started', async () => {
    const asked = (await apply('teacher', {
      typeCode: 'EL',
      from: '2026-11-16',
      to: '2026-11-17',
    })) as ApiStaffLeaveRequest
    await decide('principal', asked.id, 'approved')
    expect(balance((await mine('teacher')).balances, 'EL').availableHalfDays).toBe(26)
    const cancelled = (await cancel('teacher', asked.id)) as ApiStaffLeaveRequest
    expect(cancelled.status).toBe('cancelled')
    expect(balance((await mine('teacher')).balances, 'EL').availableHalfDays).toBe(30)
    expect(await ledger(p.staffIds.teacher, 'EL')).toEqual([
      ['grant', 30],
      ['leave', -4],
      ['leave_reversal', 4],
    ])
    // The same days can be asked for again.
    await apply('teacher', { typeCode: 'EL', from: '2026-11-16', to: '2026-11-16' })
  })
})

describe('leave without pay', () => {
  it('needs no balance, and a month’s approved unpaid days are what payroll reads', async () => {
    const asked = (await apply('otherTeacher', {
      typeCode: 'LOP',
      from: '2026-10-14',
      to: '2026-10-15',
    })) as ApiStaffLeaveRequest
    expect(asked).toMatchObject({ paid: false, halfDays: 4 })
    const half = (await apply('otherTeacher', {
      typeCode: 'LOP',
      from: '2026-11-03',
      to: '2026-11-03',
      halfDay: true,
    })) as ApiStaffLeaveRequest
    const accountant = await p.as('accountant')
    const before = await accountant.get<ApiUnpaidLeave>(`${LEAVE}/unpaid?month=2026-10`)
    // Not approved yet: nothing to deduct.
    expect(before.body).toEqual({ month: '2026-10', items: [] })
    await decide('principal', asked.id, 'approved')
    await decide('principal', half.id, 'approved')
    // No ledger entry: the type has no balance.
    expect(await ledger(p.staffIds.otherTeacher, 'LOP')).toEqual([])
    const october = await accountant.get<ApiUnpaidLeave>(`${LEAVE}/unpaid?month=2026-10`)
    expect(october.status, JSON.stringify(october.body)).toBe(200)
    expect(october.body.items).toHaveLength(1)
    expect(october.body.items[0]).toMatchObject({
      halfDays: 4,
      days: [
        { date: '2026-10-14', halfDays: 2 },
        { date: '2026-10-15', halfDays: 2 },
      ],
    })
    expect(october.body.items[0]!.staff.employeeId).toBe('T-002')
    const november = await accountant.get<ApiUnpaidLeave>(`${LEAVE}/unpaid?month=2026-11`)
    expect(november.body.items.map((i) => [i.staff.employeeId, i.halfDays])).toEqual([['T-002', 1]])
    // Paid leave (the teacher's casual leave in October) is never in it.
    expect(JSON.stringify(october.body)).not.toContain('T-001')
    expect((await (await p.as('teacher')).get(`${LEAVE}/unpaid?month=2026-10`)).status).toBe(403)
    expect((await accountant.get(`${LEAVE}/unpaid?month=2026-13`)).status).toBe(400)
  })
})

describe('the holiday list', () => {
  let added: HolidayWriteResult

  it('anyone signed in reads it; only HR edit changes it', async () => {
    const list = await (await p.as('teacher')).get<ApiHolidayList>('/api/v1/hr/holidays')
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    expect(list.body.year.label).toBe('2026-27')
    expect(list.body.workingDays).toEqual([1, 2, 3, 4, 5, 6])
    expect(list.body.holidays.map((h) => [h.date, h.endDate, h.name, h.kind])).toEqual([
      ['2026-10-05', null, 'Founders Day', 'school'],
    ])
    expect((await (await p.asParent()).get('/api/v1/hr/holidays')).status).toBe(200)
    const body = { date: '2026-12-25', name: 'Christmas', kind: 'festival' }
    for (const who of ['teacher', 'principal', 'counsellor'] as const) {
      expect((await (await p.as(who)).post('/api/v1/hr/holidays', body, key())).status, who).toBe(403)
    }
    expect((await (await p.asParent()).post('/api/v1/hr/holidays', body, key())).status).toBe(403)
  })

  it('a holiday declared on a day of approved leave gives the day back (a recount entry, nothing edited)', async () => {
    // The teacher's approved casual leave is Sat 3 and Tue 6 October. Tuesday becomes a holiday.
    const admin = await p.as('admin')
    const r = await admin.post<HolidayWriteResult>(
      '/api/v1/hr/holidays',
      { date: '2026-10-06', name: 'Rain holiday', kind: 'school' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    added = r.body
    expect(added).toMatchObject({ holiday: { date: '2026-10-06', endDate: null, name: 'Rain holiday' }, recounted: 1 })
    expect(await leaveDays(teacherRequest.id)).toEqual([['2026-10-03', 2]])
    expect(await ledger(p.staffIds.teacher, 'CL')).toEqual([
      ['grant', 24],
      ['leave', -4],
      ['leave_recount', 2],
    ])
    const me = await mine('teacher')
    expect(balance(me.balances, 'CL')).toMatchObject({ availableHalfDays: 22, usedHalfDays: 2 })
    expect(me.requests.find((x) => x.id === teacherRequest.id)).toMatchObject({ status: 'approved', halfDays: 2 })
    const audit = await audits(added.holiday.id)
    expect(audit.map((e) => e.action)).toEqual(['holiday.create'])
    expect(audit[0]!.after).toMatchObject({ leaveRecounted: 1 })
    // The same holiday twice is refused.
    const again = await admin.post<Refusal>(
      '/api/v1/hr/holidays',
      { date: '2026-10-06', name: 'Rain holiday', kind: 'school' },
      key(),
    )
    expect(again.status).toBe(409)
  })

  it('moving the holiday away makes the day leave again', async () => {
    const admin = await p.as('admin')
    const moved = await admin.request<HolidayWriteResult>(
      'PUT',
      `/api/v1/hr/holidays/${added.holiday.id}`,
      { date: '2026-10-20', endDate: '2026-10-21', name: 'Rain holidays', kind: 'school' },
      key(),
    )
    expect(moved.status, JSON.stringify(moved.body)).toBe(200)
    expect(moved.body).toMatchObject({
      holiday: { id: added.holiday.id, date: '2026-10-20', endDate: '2026-10-21', name: 'Rain holidays' },
      recounted: 1,
    })
    expect(await leaveDays(teacherRequest.id)).toEqual([
      ['2026-10-03', 2],
      ['2026-10-06', 2],
    ])
    expect(await ledger(p.staffIds.teacher, 'CL')).toEqual([
      ['grant', 24],
      ['leave', -4],
      ['leave_recount', 2],
      ['leave_recount', -2],
    ])
    expect(balance((await mine('teacher')).balances, 'CL').availableHalfDays).toBe(20)
    // A holiday outside the school's years, or ending before it starts, is refused.
    const bad = (body: Record<string, unknown>) =>
      admin.request<Refusal>('PUT', `/api/v1/hr/holidays/${added.holiday.id}`, body, key())
    expect((await bad({ date: '2028-01-01', name: 'x', kind: 'school' })).status).toBe(400)
    expect((await bad({ date: '2026-10-21', endDate: '2026-10-20', name: 'x', kind: 'school' })).status).toBe(400)
  })

  it('removing a holiday is audited; the accountant has HR edit too', async () => {
    const accountant = await p.as('accountant')
    const removed = await accountant.request<HolidayWriteResult>(
      'DELETE',
      `/api/v1/hr/holidays/${added.holiday.id}`,
      undefined,
      key(),
    )
    expect(removed.status, JSON.stringify(removed.body)).toBe(200)
    expect(removed.body.recounted).toBe(0)
    expect((await audits(added.holiday.id)).map((e) => e.action)).toEqual([
      'holiday.create',
      'holiday.update',
      'holiday.delete',
    ])
    const list = await accountant.get<ApiHolidayList>('/api/v1/hr/holidays')
    expect(list.body.holidays.map((h) => h.name)).toEqual(['Founders Day'])
    const gone = await accountant.request('DELETE', `/api/v1/hr/holidays/${added.holiday.id}`, undefined, key())
    expect(gone.status).toBe(404)
  })

  it('a holiday added from the calendar counts leave again too', async () => {
    const admin = await p.as('admin')
    const r = await admin.post<{ entry: { id: string } }>(
      '/api/v1/calendar/events',
      { title: 'Local election', date: '2026-10-03', type: 'holiday', audience: 'Whole school', notify: false },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(await leaveDays(teacherRequest.id)).toEqual([['2026-10-06', 2]])
    expect(balance((await mine('teacher')).balances, 'CL').availableHalfDays).toBe(22)
    expect((await audits(r.body.entry.id))[0]!.after).toMatchObject({ leaveRecounted: 1 })
  })
})

describe('adjustments', () => {
  it('HR corrects a balance with a reason (audited); never their own, never a type without a balance', async () => {
    const admin = await p.as('admin')
    const adjust = (b: Browser, body: Record<string, unknown>) =>
      b.post<ApiLeaveBalance & Refusal>(`${LEAVE}/adjustments`, body, key())
    const ok = await adjust(admin, {
      staffId: p.staffIds.teacher,
      typeCode: 'SL',
      halfDays: -3,
      reason: 'Opening balance',
    })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect(ok.body).toMatchObject({ entitledHalfDays: 20, adjustedHalfDays: -3, availableHalfDays: 17 })
    const { rows } = await p.h.db.pool.query<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE action = 'leave_balance.adjust' AND entity_id = $1`,
      [p.staffIds.teacher],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]!.after).toMatchObject({ days: 8.5, change: -1.5, type: 'SL' })

    const own = await adjust(admin, { staffId: p.staffIds.admin, typeCode: 'CL', halfDays: 10, reason: 'More' })
    expect(own.status).toBe(403)
    expect(own.body.error.details?.reason).toBe('own_balance')
    const lop = await adjust(admin, { staffId: p.staffIds.teacher, typeCode: 'LOP', halfDays: 2, reason: 'x' })
    expect(lop.status).toBe(400)
    const zero = await adjust(admin, { staffId: p.staffIds.teacher, typeCode: 'CL', halfDays: 0, reason: 'x' })
    expect(zero.status).toBe(400)
    const noReason = await adjust(admin, { staffId: p.staffIds.teacher, typeCode: 'CL', halfDays: 2, reason: ' ' })
    expect(noReason.status).toBe(400)
    // The principal approves leave but doesn't edit HR; a teacher neither.
    for (const who of ['principal', 'teacher'] as const) {
      const r = await adjust(await p.as(who), {
        staffId: p.staffIds.otherTeacher,
        typeCode: 'CL',
        halfDays: 2,
        reason: 'x',
      })
      expect(r.status, who).toBe(403)
    }
  })
})

describe('lists and school isolation', () => {
  it('HR lists every request, waiting first, and filters them', async () => {
    await apply('teacher', { typeCode: 'CL', from: '2026-12-10', to: '2026-12-10' })
    const admin = await p.as('admin')
    const all = await admin.get<Page<ApiStaffLeaveRequest>>(`${LEAVE}/requests?limit=100`)
    expect(all.status, JSON.stringify(all.body)).toBe(200)
    expect(all.body.total).toBe(all.body.items.length)
    const statuses = all.body.items.map((r) => r.status)
    expect(statuses.indexOf('pending')).toBe(0)
    expect(statuses.lastIndexOf('pending')).toBe(statuses.filter((s) => s === 'pending').length - 1)
    const approved = await admin.get<Page<ApiStaffLeaveRequest>>(
      `${LEAVE}/requests?status=approved&staffId=${p.staffIds.teacher}`,
    )
    expect(approved.body.items.map((r) => r.id)).toEqual([teacherRequest.id])
    const october = await admin.get<Page<ApiStaffLeaveRequest>>(`${LEAVE}/requests?from=2026-10-14&to=2026-10-15`)
    expect(october.body.items.map((r) => r.typeCode)).toEqual(['LOP'])
    const paged = await admin.get<Page<ApiStaffLeaveRequest>>(`${LEAVE}/requests?limit=2&page=2`)
    expect(paged.body.items).toHaveLength(2)
    expect(paged.body.items[0]!.id).toBe(all.body.items[2]!.id)
    expect((await (await p.as('teacher')).get(`${LEAVE}/requests`)).status).toBe(403)
  })

  it("school B never sees or changes school A's leave", async () => {
    const adminB = await p.as('adminB')
    expect((await adminB.get<Page<ApiStaffLeaveRequest>>(`${LEAVE}/requests`)).body.items).toEqual([])
    const balances = await adminB.get<ApiLeaveBalances>(`${LEAVE}/balances`)
    expect(balances.body.staff.map((s) => s.id)).not.toContain(p.staffIds.teacher)
    expect(balances.body.balances.every((b) => b.availableHalfDays === b.entitledHalfDays)).toBe(true)
    expect(
      (await adminB.get<{ items: ApiStaffAway[] }>(`${LEAVE}/away?from=${TODAY}&to=2026-10-31`)).body.items,
    ).toEqual([])
    expect((await adminB.get<ApiUnpaidLeave>(`${LEAVE}/unpaid?month=2026-10`)).body.items).toEqual([])
    const pending = (await (await p.as('admin')).get<Page<ApiStaffLeaveRequest>>(`${LEAVE}/requests?status=pending`))
      .body.items[0]!
    const decided = await adminB.post(`${LEAVE}/requests/${pending.id}/decision`, { decision: 'approved' }, key())
    expect(decided.status).toBe(404)
    expect((await adminB.post(`${LEAVE}/requests/${pending.id}/cancel`, {}, key())).status).toBe(404)
    const adjust = await adminB.post(
      `${LEAVE}/adjustments`,
      { staffId: p.staffIds.teacher, typeCode: 'CL', halfDays: 2, reason: 'x' },
      key(),
    )
    expect(adjust.status).toBe(404)
    // School B's own holiday list, not A's edits.
    const list = await adminB.get<ApiHolidayList>('/api/v1/hr/holidays')
    expect(list.body.holidays.map((h) => h.name)).toEqual(['Founders Day'])
    // Nothing of school A's was written under school B.
    const { rows } = await p.h.db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM staff_leave_requests WHERE school_id = $1`,
      [p.h.b.id],
    )
    expect(rows[0]!.n).toBe(0)
    expect(yearId).toBeTruthy()
  })
})
