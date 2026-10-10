// More of staff leave's rules (Prompt 28; PRD HR-1), each on a school of its own state: the school's own weekly offs
// and what changing them does to leave already asked for and approved; approvals when the balance no longer covers
// every waiting request; a holiday MOVED inside an approved leave (same count, other dates); a recount that overdraws;
// the staff attendance read in each of its cases; the timetable refusing someone on leave as cover (and leave refusing
// someone who is covering); the pushes going out through the message gateway; self-decision by account; the year's
// grant under concurrency and for someone who joined during the year.
//
// School A (people harness): N-001 (admin), P-001 (principal), T-001 (teacher), T-002 (the other teacher). The clock is
// fixed at Friday 2 October 2026, 10:00 IST. No holidays to begin with; Monday to Saturday until the settings say so.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiStaffDay } from '@shared/attendance-office'
import type { ApiLeaveBalance, ApiMyLeave, ApiStaffLeaveRequest, HolidayWriteResult } from '@shared/hr'
import { DEFAULT_TIMETABLE_SETTINGS } from '@shared/timetable'
import { uuidv7 } from '../../lib/uuid'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
let yearId: string

const TODAY = '2026-10-02'
const LEAVE = '/api/v1/hr/leave'

beforeAll(async () => {
  p = await createPeopleHarness()
  yearId = (
    await p.h.db.pool.query<{ id: string }>(`SELECT id FROM academic_years WHERE school_id = $1 AND is_current`, [
      p.h.a.id,
    ])
  ).rows[0]!.id
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const key = () => ({ headers: { 'idempotency-key': p.key() } })
type Refusal = { error: { code: string; message: string; details?: { reason?: string } & Record<string, unknown> } }
const sql = <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  p.h.db.pool.query<T>(text, values).then((r) => r.rows)

async function apply(who: Person, body: Record<string, unknown>, expected = 201) {
  const r = await (
    await p.as(who)
  ).post<ApiStaffLeaveRequest & Refusal>(`${LEAVE}/requests`, { reason: 'Personal work', ...body }, key())
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}
async function decide(who: Person, id: string, decision: 'approved' | 'rejected', expected = 200) {
  const r = await (
    await p.as(who)
  ).post<ApiStaffLeaveRequest & Refusal>(`${LEAVE}/requests/${id}/decision`, { decision }, key())
  expect(r.status, `${who} ${JSON.stringify(r.body)}`).toBe(expected)
  return r.body
}
async function cancel(who: Person, id: string, expected = 200) {
  const r = await (await p.as(who)).post<ApiStaffLeaveRequest & Refusal>(`${LEAVE}/requests/${id}/cancel`, {}, key())
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}
async function mine(who: Person) {
  const r = await (await p.as(who)).get<ApiMyLeave>(`${LEAVE}/me`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}
const balanceOf = async (who: Person, typeCode: string) =>
  (await mine(who)).balances.find((b) => b.typeCode === typeCode)!
const requestOf = async (who: Person, id: string) => (await mine(who)).requests.find((r) => r.id === id)!
async function adjust(staffId: string, typeCode: string, halfDays: number, expected = 201) {
  const r = await (
    await p.as('admin')
  ).post<ApiLeaveBalance & Refusal>(
    `${LEAVE}/adjustments`,
    { staffId, typeCode, halfDays, reason: 'Opening balance' },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}
const days = (requestId: string) =>
  sql<{ d: string; h: number }>(
    `SELECT leave_date::text AS d, half_days AS h FROM staff_leave_days WHERE leave_request_id = $1 ORDER BY leave_date`,
    [requestId],
  ).then((rows) => rows.map((r) => [r.d, Number(r.h)]))
const ledger = (staffId: string, typeCode: string) =>
  sql<{ kind: string; half_days: number; reason: string | null }>(
    `SELECT e.kind, e.half_days, e.reason FROM leave_balance_entries e JOIN leave_types t ON t.id = e.leave_type_id
      WHERE e.staff_id = $1 AND t.code = $2 ORDER BY e.ctid`,
    [staffId, typeCode],
  ).then((rows) => rows.map((r) => [r.kind, Number(r.half_days)]))
async function holiday(body: Record<string, unknown>, method = 'POST', id = '') {
  const r = await (
    await p.as('admin')
  ).request<HolidayWriteResult>(
    method,
    `/api/v1/hr/holidays${id ? `/${id}` : ''}`,
    method === 'DELETE' ? undefined : body,
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
  return r.body
}
async function workingDays(list: number[]) {
  const r = await (
    await p.as('admin')
  ).request(
    'PUT',
    '/api/v1/timetable/settings',
    { ...structuredClone(DEFAULT_TIMETABLE_SETTINGS), workingDays: list },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(200)
}
const userIdOf = async (who: string) =>
  (await sql<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [`${who}@people.example`]))[0]!.id
async function addDevice(userId: string) {
  const [session] = await sql<{ id: string }>(
    'SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1',
    [userId, p.h.a.id],
  )
  await sql(
    `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [
      uuidv7(),
      p.h.a.id,
      userId,
      session!.id,
      `https://fcm.googleapis.com/fcm/send/${randomBytes(24).toString('base64url')}`,
      randomBytes(65).toString('base64url'),
      randomBytes(16).toString('base64url'),
    ],
  )
}
const logged = async (purpose: string) =>
  (
    await sql<{ n: number }>(`SELECT count(*)::int AS n FROM message_log WHERE school_id = $1 AND purpose = $2`, [
      p.h.a.id,
      purpose,
    ])
  )[0]!.n

describe('notifications go out through the message gateway', () => {
  it('a request is pushed to the people who decide, its decision to the applicant; each is logged by purpose', async () => {
    await p.as('principal')
    await p.as('teacher')
    await addDevice(await userIdOf('principal'))
    await addDevice(await userIdOf('teacher'))
    const before = await logged('staff_leave')
    const asked = (await apply('teacher', {
      typeCode: 'EL',
      from: '2027-01-11',
      to: '2027-01-12',
    })) as ApiStaffLeaveRequest
    const bell = await sql<{ pushed_at: Date | null }>(
      `SELECT pushed_at FROM notifications WHERE user_id = $1 AND title_key = 'notice.leave' AND params ->> 'requestId' = $2`,
      [await userIdOf('principal'), asked.id],
    )
    expect(bell).toHaveLength(1)
    expect(bell[0]!.pushed_at).not.toBeNull()
    expect(await logged('staff_leave')).toBe(before + 1)
    await decide('principal', asked.id, 'rejected')
    const told = await sql<{ pushed_at: Date | null; title_vars: Record<string, string> }>(
      `SELECT pushed_at, title_vars FROM notifications WHERE user_id = $1 AND title_key = 'notice.leaveRejected'`,
      [await userIdOf('teacher')],
    )
    expect(told).toHaveLength(1)
    expect(told[0]!.pushed_at).not.toBeNull()
    expect(await logged('staff_leave')).toBe(before + 2)
    // Neither bell item carries the reason: the push is rendered from the same values.
    const said = await sql<{ title_vars: Record<string, string>; params: Record<string, string> }>(
      `SELECT title_vars, params FROM notifications WHERE school_id = $1 AND params ->> 'requestId' = $2`,
      [p.h.a.id, asked.id],
    )
    // The principal's and the admin's requests, and the teacher's decision.
    expect(said).toHaveLength(3)
    expect(JSON.stringify(said)).not.toContain('Personal work')
    const audit = await sql<{ action: string }>(
      `SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`,
      [asked.id],
    )
    expect(audit.map((a) => a.action)).toEqual(['staff_leave.apply', 'staff_leave.reject'])
  })

  it('a claim is pushed the same way', async () => {
    const before = await logged('staff_claim')
    const r = await (
      await p.as('teacher')
    ).post(
      '/api/v1/hr/claims',
      { type: 'travel', amountPaise: 45_000, expenseDate: '2026-09-30', description: 'Bus fare' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(await logged('staff_claim')).toBe(before + 1)
  })
})

describe('nobody decides their own, by account either', () => {
  it('an account that applied can never decide that request, whatever staff record it shows now', async () => {
    // The admin applies; then the request is made to look like someone else's staff record's, as if the account's
    // staff link had changed. The account that applied is still refused, by the route and by the row.
    const own = (await apply('admin', { typeCode: 'CL', from: '2027-02-01', to: '2027-02-01' })) as ApiStaffLeaveRequest
    expect(((await decide('admin', own.id, 'approved', 403)) as Refusal).error.details?.reason).toBe('own_request')
    await expect(
      sql(
        `UPDATE staff_leave_requests SET status = 'approved', decided_at = now(), decided_by_name = 'x',
                decided_by = applied_by WHERE id = $1`,
        [own.id],
      ),
    ).rejects.toThrow(/staff_leave_requests_not_own_decision/)
    await sql(`UPDATE staff SET user_id = NULL WHERE id = $1`, [p.staffIds.admin])
    try {
      expect(((await decide('admin', own.id, 'approved', 403)) as Refusal).error.details?.reason).toBe('own_request')
    } finally {
      await sql(`UPDATE staff SET user_id = $2 WHERE id = $1`, [p.staffIds.admin, await userIdOf('admin')])
    }
    await cancel('admin', own.id)
  })
})

describe("the school's own weekly offs", () => {
  let first: ApiStaffLeaveRequest
  let second: ApiStaffLeaveRequest

  it('a five-day school: Saturday is not a day of leave', async () => {
    await workingDays([1, 2, 3, 4, 5])
    expect((await mine('otherTeacher')).calendar.workingDays).toEqual([1, 2, 3, 4, 5])
    // Casual leave cut to two days, then two requests of a Friday and a Saturday each: one day apiece.
    await adjust(p.staffIds.otherTeacher, 'CL', -20)
    first = (await apply('otherTeacher', {
      typeCode: 'CL',
      from: '2026-10-09',
      to: '2026-10-10',
    })) as ApiStaffLeaveRequest
    second = (await apply('otherTeacher', {
      typeCode: 'CL',
      from: '2026-10-16',
      to: '2026-10-17',
    })) as ApiStaffLeaveRequest
    expect([first.halfDays, second.halfDays]).toEqual([2, 2])
    expect(await balanceOf('otherTeacher', 'CL')).toMatchObject({ availableHalfDays: 4, pendingHalfDays: 4 })
    // A Saturday alone has no working day there.
    const none = (await apply('otherTeacher', { typeCode: 'SL', from: '2026-10-24', to: '2026-10-24' }, 400)) as Refusal
    expect(none.error.details?.reason).toBe('no_working_days')
    // HR can't take away days that are already asked for.
    const taken = (await adjust(p.staffIds.otherTeacher, 'CL', -2, 409)) as Refusal
    expect(taken.error.details?.reason).toBe('insufficient_balance')
  })

  it('working Saturdays again counts the waiting requests again: both now ask for two days', async () => {
    await workingDays([1, 2, 3, 4, 5, 6])
    expect((await requestOf('otherTeacher', first.id)).halfDays).toBe(4)
    expect((await requestOf('otherTeacher', second.id)).halfDays).toBe(4)
    expect(await balanceOf('otherTeacher', 'CL')).toMatchObject({ availableHalfDays: 4, pendingHalfDays: 8 })
    const [entry] = await sql<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'timetable.settings_saved' ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [p.h.a.id],
    )
    // Pending requests change no ledger and no days, so nothing approved was recounted.
    expect(entry!.after).not.toHaveProperty('leaveRecounted')
  })

  it('two requests that no longer both fit, approved at once: one is approved, the other refused', async () => {
    const [principal, admin] = [await p.as('principal'), await p.as('admin')]
    const go = (b: Browser, id: string) =>
      b.post<ApiStaffLeaveRequest & Refusal>(`${LEAVE}/requests/${id}/decision`, { decision: 'approved' }, key())
    const results = await Promise.all([go(principal, first.id), go(admin, second.id)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(results.find((r) => r.status === 409)!.body.error.details).toMatchObject({
      reason: 'insufficient_balance',
      availableHalfDays: 0,
      requestedHalfDays: 4,
    })
    expect(await ledger(p.staffIds.otherTeacher, 'CL')).toEqual([
      ['grant', 24],
      ['adjustment', -20],
      ['leave', -4],
    ])
    const now = await balanceOf('otherTeacher', 'CL')
    expect(now).toMatchObject({ availableHalfDays: 0, usedHalfDays: 4, pendingHalfDays: 4 })
    // The one left waiting is still refused later, and can be rejected.
    const waiting = results.find((r) => r.status === 409) === results[0] ? first : second
    expect(((await decide('principal', waiting.id, 'approved', 409)) as Refusal).error.details?.reason).toBe(
      'insufficient_balance',
    )
    await decide('principal', waiting.id, 'rejected')
    expect(await balanceOf('otherTeacher', 'CL')).toMatchObject({ availableHalfDays: 0, pendingHalfDays: 0 })
  })

  it('dropping Saturdays again gives the approved Saturday back: days rewritten, a recount entry, audited', async () => {
    const approved = (await mine('otherTeacher')).requests.find((r) => r.status === 'approved')!
    expect((await days(approved.id)).map((d) => d[1])).toEqual([2, 2])
    await workingDays([1, 2, 3, 4, 5])
    expect(await days(approved.id)).toHaveLength(1)
    expect((await requestOf('otherTeacher', approved.id)).halfDays).toBe(2)
    const entries = await sql<{ kind: string; half_days: number; reason: string | null }>(
      `SELECT kind, half_days, reason FROM leave_balance_entries WHERE leave_request_id = $1 ORDER BY ctid`,
      [approved.id],
    )
    expect(entries.map((e) => [e.kind, Number(e.half_days), e.reason])).toEqual([
      ['leave', -4, null],
      ['leave_recount', 2, 'The working days changed'],
    ])
    expect(await balanceOf('otherTeacher', 'CL')).toMatchObject({ availableHalfDays: 2, usedHalfDays: 2 })
    const [entry] = await sql<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'timetable.settings_saved' ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [p.h.a.id],
    )
    expect(entry!.after).toMatchObject({ leaveRecounted: 1 })
    // Cancelled after a recount: the reversal is exactly what the request still held.
    await cancel('principal', approved.id)
    expect(await balanceOf('otherTeacher', 'CL')).toMatchObject({ availableHalfDays: 4, usedHalfDays: 0 })
    expect(
      (
        await sql<{ kind: string; half_days: number }>(
          `SELECT kind, half_days FROM leave_balance_entries WHERE leave_request_id = $1 ORDER BY ctid`,
          [approved.id],
        )
      ).map((e) => [e.kind, Number(e.half_days)]),
    ).toEqual([
      ['leave', -4],
      ['leave_recount', 2],
      ['leave_reversal', 2],
    ])
    await workingDays([1, 2, 3, 4, 5, 6])
  })
})

describe('leave already taken', () => {
  it('stays as it was taken when the working days change: only days from today on are counted again', async () => {
    // Last Saturday (26 September) was a working day and the teacher was on sick leave; so is next Saturday.
    const past = (await apply('teacher', {
      typeCode: 'SL',
      from: '2026-09-26',
      to: '2026-09-26',
    })) as ApiStaffLeaveRequest
    const straddling = (await apply('teacher', {
      typeCode: 'SL',
      from: '2026-09-28',
      to: '2026-10-03',
    })) as ApiStaffLeaveRequest
    await decide('principal', past.id, 'approved')
    await decide('principal', straddling.id, 'approved')
    expect(await days(past.id)).toEqual([['2026-09-26', 2]])
    expect(await days(straddling.id)).toHaveLength(6)
    await workingDays([1, 2, 3, 4, 5])
    // The Saturday already taken is still a day of leave, still debited; only next Saturday (3 October) is given back.
    expect(await days(past.id)).toEqual([['2026-09-26', 2]])
    expect((await days(straddling.id)).map((d) => d[0])).toEqual([
      '2026-09-28',
      '2026-09-29',
      '2026-09-30',
      '2026-10-01',
      '2026-10-02',
    ])
    expect(await ledger(p.staffIds.teacher, 'SL')).toEqual([
      ['grant', 20],
      ['leave', -2],
      ['leave', -12],
      ['leave_recount', 2],
    ])
    // And back to six days: the past is untouched again, next Saturday is leave again.
    await workingDays([1, 2, 3, 4, 5, 6])
    expect(await days(past.id)).toEqual([['2026-09-26', 2]])
    expect(await days(straddling.id)).toHaveLength(6)
    expect((await balanceOf('teacher', 'SL')).usedHalfDays).toBe(14)
    await cancel('principal', past.id)
    await cancel('principal', straddling.id)
    expect((await balanceOf('teacher', 'SL')).availableHalfDays).toBe(20)
  })
})

describe('a holiday inside an approved leave', () => {
  let leave: ApiStaffLeaveRequest
  let festival: HolidayWriteResult

  it('moving the holiday to another day of the leave moves the days, though the count is the same', async () => {
    // Mon 9 – Wed 11 November with a holiday on the Tuesday: Monday and Wednesday are leave.
    festival = await holiday({ date: '2026-11-10', name: 'Festival', kind: 'festival' })
    leave = (await apply('teacher', { typeCode: 'CL', from: '2026-11-09', to: '2026-11-11' })) as ApiStaffLeaveRequest
    expect(leave.halfDays).toBe(4)
    await decide('principal', leave.id, 'approved')
    expect(await days(leave.id)).toEqual([
      ['2026-11-09', 2],
      ['2026-11-11', 2],
    ])
    // The festival is on the Wednesday after all.
    const moved = await holiday({ date: '2026-11-11', name: 'Festival', kind: 'festival' }, 'PUT', festival.holiday.id)
    expect(moved).toMatchObject({ recounted: 1, overdrawn: 0 })
    expect(await days(leave.id)).toEqual([
      ['2026-11-09', 2],
      ['2026-11-10', 2],
    ])
    // The count didn't change, so the ledger didn't either.
    expect(await ledger(p.staffIds.teacher, 'CL')).toEqual([
      ['grant', 24],
      ['leave', -4],
    ])
    // Who is away follows: Tuesday now, not Wednesday.
    const away = await (
      await p.as('admin')
    ).get<{ items: { date: string }[] }>(`${LEAVE}/away?from=2026-11-09&to=2026-11-11`)
    expect(away.body.items.map((a) => a.date)).toEqual(['2026-11-09', '2026-11-10'])
  })

  it('removing the holiday makes the day leave again, even past the balance: it is counted as overdrawn', async () => {
    // Nothing left: every remaining casual day is taken away first.
    const left = (await balanceOf('teacher', 'CL')).availableHalfDays
    await adjust(p.staffIds.teacher, 'CL', -left)
    expect((await balanceOf('teacher', 'CL')).availableHalfDays).toBe(0)
    // A second leave on the same balance, on a day that becomes a holiday in the same change, would be credited back:
    // overdrawn is counted per balance once every entry is in, never per request on the way.
    const removed = await holiday({}, 'DELETE', festival.holiday.id)
    expect(removed).toMatchObject({ recounted: 1, overdrawn: 1 })
    expect(await days(leave.id)).toHaveLength(3)
    expect(await balanceOf('teacher', 'CL')).toMatchObject({ availableHalfDays: -2, usedHalfDays: 6 })
    const [entry] = await sql<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE entity_id = $1 AND action = 'holiday.delete'`,
      [festival.holiday.id],
    )
    expect(entry!.after).toMatchObject({ leaveRecounted: 1, leaveOverdrawn: 1 })
    // Below zero: nothing more can be asked for until HR puts it right.
    const more = (await apply('teacher', { typeCode: 'CL', from: '2026-12-01', to: '2026-12-01' }, 409)) as Refusal
    expect(more.error.details?.reason).toBe('insufficient_balance')
    await adjust(p.staffIds.teacher, 'CL', 10)
  })
})

describe('staff attendance reads approved leave with its own rows', () => {
  const staffDays = async (staffId: string, from: string, to: string) => {
    const r = await (
      await p.as('admin')
    ).get<{ items: ApiStaffDay[] }>(`/api/v1/attendance/staff-days?from=${from}&to=${to}&staffId=${staffId}`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return r.body.items.map((d) => [d.date, d.status, d.checkIn, d.source])
  }
  const office = async (staffId: string, date: string, body: Record<string, unknown>) => {
    const r = await (
      await p.as('admin')
    ).request(
      'PUT',
      `/api/v1/attendance/staff-days/${staffId}/${date}`,
      { reason: 'Recorded by the office', ...body },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }

  it('one row a day in every case: leave over an absence, a check-in over leave, half a day with a check-in', async () => {
    const me = p.staffIds.otherTeacher
    // Tue 29 Sep: the office marked her absent, then her sick leave for the day is approved.
    await office(me, '2026-09-29', { status: 'absent' })
    // Wed 30 Sep: she came in (the office recorded it), and leave for the day is approved all the same.
    await office(me, '2026-09-30', { status: 'present', checkIn: '08:50', checkOut: '15:30' })
    const full = (await apply('otherTeacher', {
      typeCode: 'SL',
      from: '2026-09-29',
      to: '2026-09-30',
    })) as ApiStaffLeaveRequest
    await decide('principal', full.id, 'approved')
    // Today: half a day's leave, and she checks in for the other half.
    const half = (await apply('otherTeacher', {
      typeCode: 'SL',
      from: TODAY,
      to: TODAY,
      halfDay: true,
    })) as ApiStaffLeaveRequest
    await decide('principal', half.id, 'approved')
    expect(await staffDays(me, '2026-09-29', TODAY)).toEqual([
      ['2026-09-29', 'leave', null, 'manual'],
      ['2026-09-30', 'present', '08:50', 'manual'],
      [TODAY, 'halfday', null, 'manual'],
    ])
    const checkIn = await (
      await p.as('otherTeacher')
    ).post<ApiStaffDay>('/api/v1/attendance/staff-days/me/check-in', { date: TODAY }, key())
    expect(checkIn.status, JSON.stringify(checkIn.body)).toBe(200)
    expect(checkIn.body).toMatchObject({ status: 'halfday', checkIn: '10:00', source: 'app' })
    expect(await staffDays(me, '2026-09-29', TODAY)).toEqual([
      ['2026-09-29', 'leave', null, 'manual'],
      ['2026-09-30', 'present', '08:50', 'manual'],
      [TODAY, 'halfday', '10:00', 'app'],
    ])
    // The whole staff's read has one row per person per day too.
    const all = await (
      await p.as('admin')
    ).get<{ items: ApiStaffDay[] }>(`/api/v1/attendance/staff-days?from=2026-09-29&to=${TODAY}`)
    const keys = all.body.items.map((d) => `${d.staffId}|${d.date}`)
    expect(new Set(keys).size).toBe(keys.length)
    // The half day's leave is cancelled by the office: the day is simply the check-in it was (late, after the bell).
    await cancel('principal', half.id)
    expect((await staffDays(me, TODAY, TODAY))[0]).toEqual([TODAY, 'late', '10:00', 'app'])
    // And the absence shows again once the leave over it is cancelled.
    await cancel('principal', full.id)
    expect(await staffDays(me, '2026-09-29', '2026-09-30')).toEqual([
      ['2026-09-29', 'absent', null, 'manual'],
      ['2026-09-30', 'present', '08:50', 'manual'],
    ])
  })
})

describe('leave and cover', () => {
  let subjectId: string

  it("someone on approved leave for the day can't be assigned as cover; half a day's leave still can", async () => {
    subjectId = (
      await sql<{ id: string }>(`SELECT id FROM subjects WHERE school_id = $1 ORDER BY code LIMIT 1`, [p.h.a.id])
    )[0]!.id
    // Mondays, period 1: T-002 teaches 2-A.
    await sql(
      `INSERT INTO timetable_slots (id, school_id, academic_year_id, section_id, day, period, subject_id, teacher_id)
       VALUES ($1, $2, $3, $4, 1, 1, $5, $6)`,
      [uuidv7(), p.h.a.id, yearId, p.sections.other, subjectId, p.staffIds.otherTeacher],
    )
    const leave = (await apply('teacher', {
      typeCode: 'EL',
      from: '2026-12-07',
      to: '2026-12-07',
    })) as ApiStaffLeaveRequest
    await decide('principal', leave.id, 'approved')
    const admin = await p.as('admin')
    const cover = (date: string) =>
      admin.post<Refusal>(
        '/api/v1/timetable/substitutions',
        { date, sectionId: p.sections.other, period: 1, substituteId: p.staffIds.teacher },
        key(),
      )
    const refused = await cover('2026-12-07')
    expect(refused.status, JSON.stringify(refused.body)).toBe(409)
    expect(refused.body.error.message).toContain('on approved leave')
    const half = (await apply('teacher', {
      typeCode: 'EL',
      from: '2026-12-14',
      to: '2026-12-14',
      halfDay: true,
    })) as ApiStaffLeaveRequest
    await decide('principal', half.id, 'approved')
    expect((await cover('2026-12-14')).status).toBe(201)
  })

  it("leave for a day the person is covering a class isn't approved until the cover is moved", async () => {
    const admin = await p.as('admin')
    const assigned = await admin.post<{ id: string }>(
      '/api/v1/timetable/substitutions',
      { date: '2026-12-21', sectionId: p.sections.other, period: 1, substituteId: p.staffIds.teacher },
      key(),
    )
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(201)
    const leave = (await apply('teacher', {
      typeCode: 'EL',
      from: '2026-12-21',
      to: '2026-12-22',
    })) as ApiStaffLeaveRequest
    const refused = (await decide('principal', leave.id, 'approved', 409)) as Refusal
    expect(refused.error.details).toMatchObject({ reason: 'covering', date: '2026-12-21' })
    expect(await days(leave.id)).toEqual([])
    const removed = await admin.request(
      'DELETE',
      `/api/v1/timetable/substitutions/${assigned.body.id}`,
      undefined,
      key(),
    )
    expect(removed.status, JSON.stringify(removed.body)).toBeLessThan(300)
    await decide('principal', leave.id, 'approved')
    expect(await days(leave.id)).toHaveLength(2)
  })
})

describe("the year's grant", () => {
  it('is posted once when two first requests arrive together', async () => {
    // The principal has written no leave yet: two requests at once both find no grant.
    const b = await p.as('principal')
    const ask = (day: string) =>
      b.post<ApiStaffLeaveRequest>(
        `${LEAVE}/requests`,
        { typeCode: 'SL', from: day, to: day, reason: 'Check-up' },
        key(),
      )
    const results = await Promise.all([ask('2027-01-18'), ask('2027-01-19')])
    expect(results.map((r) => r.status)).toEqual([201, 201])
    expect((await ledger(p.staffIds.principal, 'SL')).filter((e) => e[0] === 'grant')).toEqual([['grant', 20]])
    expect(await balanceOf('principal', 'SL')).toMatchObject({ entitledHalfDays: 20, pendingHalfDays: 4 })
  })

  it('is pro rata for someone who joins during the year, in every read before it is posted', async () => {
    // A teacher who joins on 5 October 2026: six months of the twelve are left.
    const joiner = uuidv7()
    await sql(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
       VALUES ($1, $2, 'T-099', 'New Joiner', 'teaching', '2026-10-05')`,
      [joiner, p.h.a.id],
    )
    const all = await (await p.as('admin')).get<{ balances: ApiLeaveBalance[] }>(`${LEAVE}/balances`)
    const theirs = all.body.balances.filter((b) => b.staffId === joiner)
    expect(theirs.map((b) => [b.typeCode, b.entitledHalfDays, b.availableHalfDays])).toEqual([
      ['CL', 12, 12],
      ['SL', 10, 10],
      ['EL', 15, 15],
    ])
    // Nothing was written for them by reading.
    expect(await ledger(joiner, 'CL')).toEqual([])
    // HR's first write for them posts exactly that grant.
    await adjust(joiner, 'CL', -2)
    expect(await ledger(joiner, 'CL')).toEqual([
      ['grant', 12],
      ['adjustment', -2],
    ])
    expect(await ledger(joiner, 'EL')).toEqual([['grant', 15]])
  })

  it('leave before the person joined is refused', async () => {
    await sql(`UPDATE staff SET joining_date = '2026-10-05' WHERE id = $1`, [p.staffIds.principal])
    try {
      const early = (await apply('principal', { typeCode: 'EL', from: '2026-10-03', to: '2026-10-03' }, 400)) as Refusal
      expect(early.error.details?.reason).toBe('not_on_staff')
      await apply('principal', { typeCode: 'EL', from: '2026-10-06', to: '2026-10-06' })
    } finally {
      await sql(`UPDATE staff SET joining_date = '2024-06-01' WHERE id = $1`, [p.staffIds.principal])
    }
  })
})

describe('permanent records', () => {
  it("a real school's leave request is never deleted, whoever asks", async () => {
    await expect(sql(`DELETE FROM staff_leave_requests WHERE school_id = $1`, [p.h.a.id])).rejects.toThrow(
      /permanent record/,
    )
    await expect(sql(`TRUNCATE staff_leave_requests CASCADE`)).rejects.toThrow(/append-only/)
  })
})
