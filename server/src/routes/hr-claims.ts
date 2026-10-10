// Reimbursement claims (Prompt 28; PRD HR-2). The contract is shared/hr.ts.
//
//   POST /hr/claims/receipt-uploads     hr.claims.submit (own record)   201 a signed PUT link for the bill
//   POST /hr/claims                     hr.claims.submit (own record)   201 submit a claim (audited; the deciders' bells)
//   GET  /hr/claims/me                  hr.claims.submit (own record)   the person's own claims
//   GET  /hr/claims                     hr.view, whole school           every claim (paged; waiting first)
//   POST /hr/claims/:id/decision        hr.claims.decide                approve or reject; never one's own (403);
//                                                                        once (409) (audited)
//   POST /hr/claims/:id/payout          hr.claims.pay                   pay with a month's salary, or separately now;
//                                                                        never one's own claim (403) (audited)
//   GET  /hr/claims/:id/receipt         hr.claims.submit                a 5-minute signed link to the bill: the
//                                                                        claimant, or someone who reads HR
//
// A bill never passes through the API and is never public: the app uploads it to a signed link bound to the type and
// size it described (PDF, JPEG or PNG, at most 10 MB), and the claim names the upload (src/hr/claims.ts).
import { Hono } from 'hono'
import { CLAIM_EXPENSE_PAST_DAYS, claimExpenseDateProblem, type ApiClaim, type ApiMyClaims } from '@shared/hr'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import {
  claimReceiptLink,
  claimsOf,
  decideClaim,
  getClaim,
  listClaims,
  requestReceiptUpload,
  setClaimPayout,
  submitClaim,
} from '../hr/claims'
import { hrStaffById, hrToday, toHrStaff } from '../hr/common'
import { noticeClaimOutcome, noticeClaimSubmitted, queueStaffPush } from '../hr/notify'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { hrActorFor, ownStaffId, pushAfter } from './hr-leave'
import {
  byId,
  claimListQuery,
  claimPayoutBody,
  decideClaimBody,
  receiptUploadBody,
  submitClaimBody,
} from './hr-schemas'
import { readSchool } from './students'

/** A claim for the audit log: rupees, and whether it has a bill (never the description: it is free text). */
const claimView = (c: ApiClaim) => ({
  number: c.number,
  staffId: c.staff.id,
  staff: c.staff.name,
  type: c.type,
  amountRupees: c.amountPaise / 100,
  expenseDate: c.expenseDate,
  bill: c.receipt ? c.receipt.fileName : null,
  status: c.status,
  payout: c.payout,
  payrollMonth: c.payrollMonth,
  paidOn: c.paidOn,
})

export function hrClaimRoutes() {
  const r = new Hono<AppEnv>()

  r.post(
    '/hr/claims/receipt-uploads',
    permission('hr.claims.submit'),
    validate('json', receiptUploadBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock, files } = c.var.deps
      const staffId = await ownStaffId(c, 'hr.claims.submit')
      // Nothing is written: the ticket is a link to upload to, bound to this claimant, type and size.
      const ticket = await requestReceiptUpload(signedIn(c).schoolId, staffId, input, { clock, files })
      return c.json(ticket, 201)
    },
  )

  r.post('/hr/claims', permission('hr.claims.submit'), idempotent(), validate('json', submitClaimBody), async (c) => {
    const input = c.req.valid('json')
    const { clock, files, jobs } = c.var.deps
    const ctx = auditContextOf(c)
    const staffId = await ownStaffId(c, 'hr.claims.submit')
    const { created, queued, ids } = await withSchoolFor(c, async (scope) => {
      const staff = await hrStaffById(scope, staffId)
      if (!staff) throw new AppError('not_found', 'No such staff member.')
      const today = await hrToday(scope, clock)
      const dateProblem = claimExpenseDateProblem(input.expenseDate, today)
      if (dateProblem === 'future') throw new AppError('bad_request', "An expense can't be dated ahead.")
      if (dateProblem === 'too_old') {
        throw new AppError('bad_request', `An expense can be claimed for up to ${CLAIM_EXPENSE_PAST_DAYS} days.`, {
          details: { reason: 'expense_too_old' },
        })
      }
      const created = await submitClaim(scope, { clock, files }, staffId, input, { userId: ctx.actorId })
      await audit(scope, ctx, 'staff_claim.submit', { type: 'staff_claim', id: created.id }, null, claimView(created))
      const ids = await noticeClaimSubmitted(scope, clock, created, ctx.actorId)
      const queued = await queueStaffPush(scope, jobs.enqueue, ids)
      await completeIdempotentIn(c, scope.tx, 201, created)
      return { created, queued, ids }
    })
    await pushAfter(c, queued, ids)
    return c.json(created, 201)
  })

  r.get('/hr/claims/me', permission('hr.claims.submit'), async (c) => {
    const staffId = await ownStaffId(c, 'hr.claims.submit')
    const { clock } = c.var.deps
    const body = await readSchool(c, async (scope): Promise<ApiMyClaims> => {
      const staff = await hrStaffById(scope, staffId)
      if (!staff) throw new AppError('not_found', 'No such staff member.')
      return { staff: toHrStaff(staff), today: await hrToday(scope, clock), items: await claimsOf(scope, staffId) }
    })
    return c.json(body)
  })

  r.get('/hr/claims', permission('hr.view', { scope: 'school-only' }), validate('query', claimListQuery), async (c) => {
    const q = c.req.valid('query')
    return c.json(await readSchool(c, (scope) => listClaims(scope, q)))
  })

  r.post(
    '/hr/claims/:id/decision',
    permission('hr.claims.decide'),
    idempotent(),
    validate('param', byId),
    validate('json', decideClaimBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const { after, queued, ids } = await withSchoolFor(c, async (scope) => {
        const seen = await getClaim(scope, id)
        await authorize(c, 'hr.claims.decide', { staffId: seen?.staff.id ?? null })
        if (!seen) throw new AppError('not_found', 'No such claim.')
        const { before, after } = await decideClaim(scope, clock, id, input, await actorOf(scope))
        await audit(
          scope,
          ctx,
          after.status === 'approved' ? 'staff_claim.approve' : 'staff_claim.reject',
          { type: 'staff_claim', id },
          { status: before.status },
          claimView(after),
        )
        const ids = await noticeClaimOutcome(scope, clock, after, input.decision)
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        await completeIdempotentIn(c, scope.tx, 200, after)
        return { after, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(after)
    },
  )

  r.post(
    '/hr/claims/:id/payout',
    permission('hr.claims.pay'),
    idempotent(),
    validate('param', byId),
    validate('json', claimPayoutBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const { after, queued, ids } = await withSchoolFor(c, async (scope) => {
        const seen = await getClaim(scope, id)
        await authorize(c, 'hr.claims.pay', { staffId: seen?.staff.id ?? null })
        if (!seen) throw new AppError('not_found', 'No such claim.')
        const today = await hrToday(scope, clock)
        const { before, after } = await setClaimPayout(scope, clock, id, input, await actorOf(scope), today)
        await audit(
          scope,
          ctx,
          after.status === 'paid' ? 'staff_claim.pay' : 'staff_claim.payout',
          { type: 'staff_claim', id },
          { status: before.status, payout: before.payout, payrollMonth: before.payrollMonth },
          claimView(after),
        )
        const ids = after.status === 'paid' ? await noticeClaimOutcome(scope, clock, after, 'paid') : []
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        await completeIdempotentIn(c, scope.tx, 200, after)
        return { after, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(after)
    },
  )

  r.get('/hr/claims/:id/receipt', permission('hr.claims.submit'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const principal = await principalOf(c)
    const link = await readSchool(c, async (scope) => {
      const claim = await getClaim(scope, id)
      const own = Boolean(claim && principal.staffId && principal.staffId === claim.staff.id)
      // The claimant's own bill, or (for a role that reads HR) anyone's: 403 otherwise, whether or not it exists.
      if (own) await authorize(c, 'hr.claims.submit', { staffId: claim!.staff.id })
      else await authorize(c, 'hr.view', { staffId: claim?.staff.id ?? null })
      if (!claim) throw new AppError('not_found', 'No such claim.')
      return claimReceiptLink(scope, id, c.var.deps.files)
    })
    return c.json(link)
  })

  return r
}
