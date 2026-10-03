// Staff attendance (Prompt 14; PRD ATT-6): check-in and out from the app, the console's Staff tab, and the office's
// manual entries. The contract is shared/attendance-office.ts.
//
//   GET  /attendance/staff-days?from=&to=&staffId=      attendance.view, whole school   staff days (≤ 62 days for
//                                                                                        everyone, a year for one)
//   GET  /attendance/staff-days/me?from=&to=            attendance.checkin              the signed-in person's days
//   POST /attendance/staff-days/me/check-in             attendance.checkin              check in now (audited)
//   POST /attendance/staff-days/me/check-out            attendance.checkin              check out now (audited)
//   PUT  /attendance/staff-days/:staffId/:date          attendance.edit, whole school   the office's manual entry,
//                                                                                        with a reason (audited)
//
// Check-in times come from the server's clock, never the phone's. A real school checks in for today (IST) only; the
// demo school runs on the mock's fixed date (10 September 2026), so any day up to today is accepted there.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { staffDayProblem, type ApiStaffDay } from '@shared/attendance-office'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { checkIn, checkOut, listStaffDays, recordStaffDay, staffMember } from '../attendance/staff-days'
import { isDemoSchool } from '../attendance/teaching'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  checkInBody,
  myStaffDaysQuery,
  staffDayBody,
  staffDayParams,
  staffDaysQuery,
} from './attendance-office-schemas'
import { readSchool } from './students'

/** The signed-in person's staff record (403 without one: there is nobody to check in). */
async function ownStaffId(c: Context<AppEnv>): Promise<string> {
  const principal = await principalOf(c)
  if (!principal.staffId) throw new AppError('forbidden', 'Only staff with a staff record here check in.')
  await authorize(c, 'attendance.checkin', { staffId: principal.staffId })
  return principal.staffId
}

/** A check-in is for today: the server's IST date (any day up to today in the demo school). */
async function checkDay(c: Context<AppEnv>, scope: SchoolScope, date: string): Promise<void> {
  const today = c.var.deps.clock.todayIST()
  if (date > today) throw new AppError('bad_request', "You can't check in for a day that hasn't come.")
  if (date !== today && !(await isDemoSchool(scope))) {
    throw new AppError('bad_request', 'Check in for today. Ask the office to record another day.', {
      details: { reason: 'not_today', today },
    })
  }
}

/** A staff day for the audit log. The reason is free text that may hold health details: it stays on the record only. */
const dayView = (d: ApiStaffDay | null) =>
  d ? { status: d.status, checkIn: d.checkIn, checkOut: d.checkOut, source: d.source } : null

export function staffAttendanceRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/attendance/staff-days',
    permission('attendance.view', { scope: 'school-only' }),
    validate('query', staffDaysQuery),
    async (c) => {
      const q = c.req.valid('query')
      const items = await readSchool(c, (scope) => listStaffDays(scope, q))
      return c.json({ items })
    },
  )

  r.get(
    '/attendance/staff-days/me',
    permission('attendance.checkin'),
    validate('query', myStaffDaysQuery),
    async (c) => {
      const { from, to } = c.req.valid('query')
      const staffId = await ownStaffId(c)
      const items = await readSchool(c, (scope) => listStaffDays(scope, { from, to, staffId }))
      return c.json({ items })
    },
  )

  for (const [path, action] of [
    ['/attendance/staff-days/me/check-in', 'check_in'],
    ['/attendance/staff-days/me/check-out', 'check_out'],
  ] as const) {
    r.post(path, permission('attendance.checkin'), idempotent(), validate('json', checkInBody), async (c) => {
      const { date } = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const staffId = await ownStaffId(c)
      const day = await withSchoolFor(c, async (scope) => {
        await checkDay(c, scope, date)
        // Someone who has left the school doesn't check in.
        if (!(await staffMember(scope, staffId, date))) throw new AppError('forbidden', 'Only current staff check in.')
        const { before, after } =
          action === 'check_in'
            ? await checkIn(scope, clock, staffId, date)
            : await checkOut(scope, clock, staffId, date)
        // Before: what the check-in replaced (an absence the office recorded before she arrived).
        await audit(
          scope,
          ctx,
          `staff_attendance.${action}`,
          { type: 'staff_attendance', id: staffId, key: date },
          dayView(before),
          dayView(after),
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(day)
    })
  }

  r.put(
    '/attendance/staff-days/:staffId/:date',
    permission('attendance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', staffDayParams),
    validate('json', staffDayBody),
    async (c) => {
      const { staffId, date } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const problem = staffDayProblem(input)
      if (problem) throw new AppError('bad_request', problem)
      if (date > clock.todayIST()) throw new AppError('bad_request', "A day that hasn't come can't be recorded.")
      const name = (await findUserById(c.var.deps.db, ctx.actorId))?.name?.trim() || 'School office'
      const day = await withSchoolFor(c, async (scope) => {
        const member = await staffMember(scope, staffId, date)
        if (!member) throw new AppError('not_found', 'No such staff member.')
        const { before, after } = await recordStaffDay(scope, clock, staffId, date, input, {
          userId: ctx.actorId,
          name,
        })
        await audit(
          scope,
          ctx,
          'staff_attendance.manual_entry',
          { type: 'staff_attendance', id: staffId, key: date },
          dayView(before),
          { ...dayView(after), staff: member.name },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(day)
    },
  )

  return r
}
