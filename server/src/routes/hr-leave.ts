// Staff leave (Prompt 28; PRD HR-1). The contract is shared/hr.ts.
//
//   GET  /hr/leave/me                        hr.leave.apply (own record)     the person's balances and requests
//   POST /hr/leave/requests                  hr.leave.apply (own record)     apply: 201 (audited; the deciders' bells)
//   POST /hr/leave/requests/:id/decision     hr.leave.decide                 approve or reject, with a note; never
//                                                                             one's own (403); once (409) (audited)
//   POST /hr/leave/requests/:id/cancel       hr.leave.apply                  the applicant (a pending request, or an
//                                                                             approved one before it starts), or
//                                                                             someone who decides leave (audited)
//   GET  /hr/leave/requests                  hr.view, whole school           every request (paged; waiting first)
//   GET  /hr/leave/balances                  hr.view, whole school           every current staff member's balances
//   POST /hr/leave/adjustments               hr.edit, whole school           an adjustment entry, with a reason; never
//                                                                             one's own balance (audited)
//   GET  /hr/leave/away?from=&to=            hr.view, whole school           who is on approved leave on which days
//   GET  /hr/leave/unpaid?month=             hr.view, whole school           a month's leave without pay (payroll)
//
// A balance is the sum of the append-only ledger (src/hr/balances.ts). Days are working days on the school's calendar
// (weekly offs and holidays left out). The school's day is the IST date, or the demo school's fixed day.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { can } from '@shared/permissions'
import {
  halfDaysToDays,
  type ApiLeaveBalances,
  type ApiMyLeave,
  type ApiStaffLeaveRequest,
  requestableHalfDays,
} from '@shared/hr'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { adjustBalance, balanceOf, balancesFor, ensureGrants } from '../hr/balances'
import {
  currentHrStaff,
  ensureLeaveTypes,
  hrActor,
  hrStaffById,
  hrToday,
  leaveContext,
  lockStaffLeave,
  toHrStaff,
  yearContaining,
  type HrActor,
} from '../hr/common'
import {
  applyLeave,
  awayBetween,
  cancelLeave,
  decideLeave,
  getRequest,
  listRequests,
  lockedPayrollMonths,
  requestsOf,
  unpaidLeaveIn,
} from '../hr/leave'
import { noticeLeaveOutcome, noticeLeaveRequested, pushStaffNotices, queueStaffPush } from '../hr/notify'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  adjustmentBody,
  applyLeaveBody,
  awayQuery,
  byId,
  cancelLeaveBody,
  decideLeaveBody,
  leaveListQuery,
  monthQuery,
} from './hr-schemas'
import { readSchool } from './students'

/** The signed-in person's staff record (403 without one: there is nobody to apply for). */
export async function ownStaffId(c: Context<AppEnv>, action: 'hr.leave.apply' | 'hr.claims.submit'): Promise<string> {
  const principal = await principalOf(c)
  if (!principal.staffId) throw new AppError('forbidden', 'Only staff with a staff record here can do that.')
  await authorize(c, action, { staffId: principal.staffId })
  return principal.staffId
}

/** The person writing, as HR's records name them (their account's name read before the transaction opens). */
export async function hrActorFor(c: Context<AppEnv>): Promise<(scope: SchoolScope) => Promise<HrActor>> {
  const ctx = auditContextOf(c)
  const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? ''
  return (scope) => hrActor(scope, ctx.actorId, accountName)
}

/** Pushes the bell items the write added, after its commit, when the job queue isn't running to do it. */
export async function pushAfter(c: Context<AppEnv>, queued: 'queued' | 'inline' | 'none', ids: readonly string[]) {
  if (queued !== 'inline') return
  const { db, clock, messaging } = c.var.deps
  await pushStaffNotices({ db, clock, gateway: messaging.gateway, log: c.var.log }, signedIn(c).schoolId, ids)
}

/** A request for the audit log: what it is, never why (a reason may be about someone's health). */
const requestView = (r: ApiStaffLeaveRequest) => ({
  staffId: r.staff.id,
  staff: r.staff.name,
  type: r.typeCode,
  from: r.from,
  to: r.to,
  days: halfDaysToDays(r.halfDays),
  status: r.status,
})

/**
 * Leave without pay changed in a month whose payroll is locked (Prompt 29): the locked payslips stay as they are and
 * the next payroll run settles the difference. Recorded with the change, so the trail says why next month's pay moved.
 */
async function payrollNote(scope: SchoolScope, r: ApiStaffLeaveRequest) {
  if (r.paid || r.status === 'rejected') return {}
  const months = await lockedPayrollMonths(scope, r.from, r.to)
  return months.length ? { lockedPayrollMonths: months, settledIn: 'the next payroll run' } : {}
}

export function hrLeaveRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/hr/leave/me', permission('hr.leave.apply'), async (c) => {
    const staffId = await ownStaffId(c, 'hr.leave.apply')
    const { clock } = c.var.deps
    const body = await readSchool(c, async (scope): Promise<ApiMyLeave> => {
      const staff = await hrStaffById(scope, staffId)
      if (!staff) throw new AppError('not_found', 'No such staff member.')
      const { context, year, types } = await leaveContext(scope, clock)
      return {
        ...context,
        staff: toHrStaff(staff),
        balances: year ? await balancesFor(scope, year, types, [staff]) : [],
        requests: await requestsOf(scope, staffId),
      }
    })
    return c.json(body)
  })

  r.post(
    '/hr/leave/requests',
    permission('hr.leave.apply'),
    idempotent(),
    validate('json', applyLeaveBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const staffId = await ownStaffId(c, 'hr.leave.apply')
      const { created, queued, ids } = await withSchoolFor(c, async (scope) => {
        const staff = await hrStaffById(scope, staffId)
        if (!staff) throw new AppError('not_found', 'No such staff member.')
        const today = await hrToday(scope, clock)
        const created = await applyLeave(scope, clock, staff, input, { today, userId: ctx.actorId })
        await audit(
          scope,
          ctx,
          'staff_leave.apply',
          { type: 'staff_leave_request', id: created.id },
          null,
          requestView(created),
        )
        const typeName =
          (await ensureLeaveTypes(scope, clock)).find((t) => t.code === created.typeCode)?.name ?? created.typeCode
        const ids = await noticeLeaveRequested(scope, clock, created, typeName, ctx.actorId)
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        await completeIdempotentIn(c, scope.tx, 201, created)
        return { created, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(created, 201)
    },
  )

  r.post(
    '/hr/leave/requests/:id/decision',
    permission('hr.leave.decide'),
    idempotent(),
    validate('param', byId),
    validate('json', decideLeaveBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const { after, queued, ids } = await withSchoolFor(c, async (scope) => {
        const seen = await getRequest(scope, id)
        // Checked against the record, so a role limited to its own records could never decide another's.
        await authorize(c, 'hr.leave.decide', { staffId: seen?.staff.id ?? null })
        if (!seen) throw new AppError('not_found', 'No such leave request.')
        const actor = await actorOf(scope)
        const { before, after } = await decideLeave(scope, clock, id, input, actor)
        await audit(
          scope,
          ctx,
          after.status === 'approved' ? 'staff_leave.approve' : 'staff_leave.reject',
          { type: 'staff_leave_request', id },
          { status: before.status, days: halfDaysToDays(before.halfDays) },
          { ...requestView(after), ...(await payrollNote(scope, after)) },
        )
        const ids = await noticeLeaveOutcome(scope, clock, after, input.decision, ctx.actorId)
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        await completeIdempotentIn(c, scope.tx, 200, after)
        return { after, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(after)
    },
  )

  r.post(
    '/hr/leave/requests/:id/cancel',
    permission('hr.leave.apply'),
    idempotent(),
    validate('param', byId),
    validate('json', cancelLeaveBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const principal = await principalOf(c)
      const actorOf = await hrActorFor(c)
      const { after, queued, ids } = await withSchoolFor(c, async (scope) => {
        const seen = await getRequest(scope, id)
        const own = Boolean(seen && principal.staffId && principal.staffId === seen.staff.id)
        // Their own request, or (for those who decide leave) someone else's: 403 otherwise, whether or not it exists.
        if (own) await authorize(c, 'hr.leave.apply', { staffId: seen!.staff.id })
        else await authorize(c, 'hr.leave.decide', { staffId: seen?.staff.id ?? null })
        if (!seen) throw new AppError('not_found', 'No such leave request.')
        const actor = await actorOf(scope)
        const today = await hrToday(scope, clock)
        const { before, after } = await cancelLeave(
          scope,
          clock,
          id,
          input,
          { ...actor, mayDecide: can(principal, 'hr.leave.decide') },
          today,
        )
        await audit(
          scope,
          ctx,
          'staff_leave.cancel',
          { type: 'staff_leave_request', id },
          { status: before.status },
          { ...requestView(after), by: own ? 'applicant' : 'office', ...(await payrollNote(scope, after)) },
        )
        // The applicant knows what they did themselves; the office's cancellation they are told about.
        const ids = own ? [] : await noticeLeaveOutcome(scope, clock, after, 'cancelled', ctx.actorId)
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        await completeIdempotentIn(c, scope.tx, 200, after)
        return { after, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(after)
    },
  )

  r.get(
    '/hr/leave/requests',
    permission('hr.view', { scope: 'school-only' }),
    validate('query', leaveListQuery),
    async (c) => {
      const q = c.req.valid('query')
      return c.json(await readSchool(c, (scope) => listRequests(scope, q)))
    },
  )

  r.get('/hr/leave/balances', permission('hr.view', { scope: 'school-only' }), async (c) => {
    const { clock } = c.var.deps
    const body = await readSchool(c, async (scope): Promise<ApiLeaveBalances> => {
      const { context, year, types } = await leaveContext(scope, clock)
      const staff = await currentHrStaff(scope)
      return {
        ...context,
        staff: staff.map(toHrStaff),
        balances: year ? await balancesFor(scope, year, types, staff) : [],
      }
    })
    return c.json(body)
  })

  r.post(
    '/hr/leave/adjustments',
    permission('hr.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', adjustmentBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const balance = await withSchoolFor(c, async (scope) => {
        const staff = await hrStaffById(scope, input.staffId)
        if (!staff) throw new AppError('not_found', 'No such staff member.')
        const actor = await actorOf(scope)
        if (actor.staffId === staff.id) {
          throw new AppError('forbidden', "You can't adjust your own leave balance.", {
            details: { reason: 'own_balance' },
          })
        }
        const types = await ensureLeaveTypes(scope, clock)
        const type = types.find((t) => t.code === input.typeCode)
        if (!type) throw new AppError('bad_request', 'The school has no such leave type.')
        if (type.quotaHalfDays === null) throw new AppError('bad_request', `${type.name} has no balance to adjust.`)
        const year = await yearContaining(scope, await hrToday(scope, clock))
        if (!year) throw new AppError('conflict', 'Set up the academic year first.')
        await lockStaffLeave(scope, staff.id)
        await ensureGrants(scope, clock, year, types, staff)
        // Taking days away never goes past what is left after the requests already waiting: reject those first.
        const current = await balanceOf(scope, year, type, staff)
        if (input.halfDays < 0 && current && requestableHalfDays(current) + input.halfDays < 0) {
          throw new AppError('conflict', `${staff.name} doesn't have that many ${type.code} days left to take away.`, {
            details: {
              reason: 'insufficient_balance',
              availableHalfDays: current.availableHalfDays,
              pendingHalfDays: current.pendingHalfDays,
            },
          })
        }
        const { before, after } = await adjustBalance(scope, clock, year, type, staff, input, actor)
        await audit(
          scope,
          ctx,
          'leave_balance.adjust',
          { type: 'leave_balance', id: staff.id, key: `${type.code}.${year.label}` },
          { days: halfDaysToDays(before.availableHalfDays) },
          {
            days: halfDaysToDays(after.availableHalfDays),
            change: halfDaysToDays(input.halfDays),
            type: type.code,
            staff: staff.name,
            reason: input.reason,
          },
        )
        await completeIdempotentIn(c, scope.tx, 201, after)
        return after
      })
      return c.json(balance, 201)
    },
  )

  r.get('/hr/leave/away', permission('hr.view', { scope: 'school-only' }), validate('query', awayQuery), async (c) => {
    const { from, to } = c.req.valid('query')
    return c.json({ items: await readSchool(c, (scope) => awayBetween(scope, from, to)) })
  })

  r.get(
    '/hr/leave/unpaid',
    permission('hr.view', { scope: 'school-only' }),
    validate('query', monthQuery),
    async (c) => {
      const { month } = c.req.valid('query')
      return c.json(await readSchool(c, (scope) => unpaidLeaveIn(scope, month)))
    },
  )

  return r
}
