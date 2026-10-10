// Concessions, late fees and refunds (Prompt 18; PRD FEE-6, FEE-7). The contract is shared/fee-concessions.ts; the
// money rules shared/fee-adjustments.ts and shared/fee-ledger.ts; queries src/fees/concessions.ts, late-fees.ts and
// refunds.ts.
//
//   GET  /fees/concessions                        finance.view, whole school     rules, the queue and the register
//   POST /fees/concessions/requests               finance.edit, whole school     a request (201)
//   POST /fees/concessions/requests/:id/decide    finance.approve, whole school  approve (off the unpaid instalments,
//                                                                                latest first) or reject
//   PUT  /fees/concession-rules/:key/active       finance.edit, whole school     a rule's switch (its next version)
//   GET  /fees/late-fee-rule                      finance.view, whole school     the late-fee rule (or null)
//   PUT  /fees/late-fee-rule                      finance.edit, whole school     its next version
//   POST /fees/late-fees/run                      finance.edit, whole school     today's late fees for the school now
//                                                                                (what the daily job does)
//   GET  /fees/refunds?status=                    finance.view, whole school     refunds this year
//   POST /fees/refunds                            finance.edit, whole school     a refund asked for (201)
//   POST /fees/refunds/:id/decide                 finance.approve, whole school  approve (a ledger entry) or reject
//
// Every write: permission first, zod, an Idempotency-Key, one transaction (withSchoolFor), the account's lock where it
// touches the ledger, and an audit entry in the same transaction. The day is always the server's IST date.
//
// The one exception: POST /fees/late-fees/run (like the daily job) commits a transaction per 200 accounts, each with its
// own audit entry, so a large school never holds thousands of account locks at once; the answer is stored for a replay
// in a last one. A request that dies partway leaves the chunks it committed; running again is safe (the ledger's unique
// key on account, instalment and period charges each period once).
import { Hono, type Context } from 'hono'
import { rupeesOfPaise } from '@shared/fee-ledger'
import type { ApiConcessionRequest, ApiLateFeeRule, ApiLateFeeRun, ApiRefund } from '@shared/fee-concessions'
import { audit, auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import { decideConcession, readConcessions, requestConcession, setRuleActive } from '../fees/concessions'
import { readLateFeeRule, runLateFeesInChunks, writeLateFeeRule } from '../fees/late-fees'
import { decideRefund, listRefunds, requestRefund } from '../fees/refunds'
import { feeActor, type FeeActor } from '../fees/setup'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import {
  concessionRequestBody,
  decisionBody,
  idParam,
  lateFeeRuleBody,
  refundBody,
  refundsQuery,
  ruleKeyParam,
  ruleSwitchBody,
} from './fees-schemas'
import { readSchool } from './students'

/** The person writing, as the fee records name them (their account's name read before the transaction opens). */
async function actorFor(c: Context<AppEnv>): Promise<(scope: SchoolScope) => Promise<FeeActor>> {
  const ctx = auditContextOf(c)
  const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
  return (scope) => feeActor(scope, ctx.actorId, accountName)
}

const key = (c: Context<AppEnv>) => c.req.header('idempotency-key')?.toLowerCase() ?? null

/** A request as the audit log records it (rupees; the student's admission number, not their name). */
const requestForAudit = (r: ApiConcessionRequest) => ({
  student: r.student.admissionNo,
  rule: r.ruleKey,
  amount: rupeesOfPaise(r.amountPaise),
  status: r.status,
  ...(r.decision?.appliedPaise ? { applied: rupeesOfPaise(r.decision.appliedPaise) } : {}),
  ...(r.decision?.note ? { note: r.decision.note } : {}),
})

const refundForAudit = (r: ApiRefund) => ({
  receiptNo: r.receiptNo,
  amount: rupeesOfPaise(r.amountPaise),
  mode: r.mode,
  status: r.status,
  reason: r.reason,
  ...(r.decision?.note ? { note: r.decision.note } : {}),
})

const lateFeeRuleForAudit = (r: ApiLateFeeRule | null) =>
  r && {
    version: r.version,
    kind: r.kind,
    amount: r.amountPaise === null ? null : rupeesOfPaise(r.amountPaise),
    percentBp: r.percentBp,
    per: r.per,
    graceDays: r.graceDays,
    cap: r.capPaise === null ? null : rupeesOfPaise(r.capPaise),
    active: r.active,
  }

export function feeConcessionRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/fees/concessions', permission('finance.view', { scope: 'school-only' }), async (c) =>
    c.json(await readSchool(c, (scope) => readConcessions(scope))),
  )

  r.post(
    '/fees/concessions/requests',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', concessionRequestBody),
    async (c) => {
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { request, replayed } = await requestConcession(scope, {
          ...input,
          actor: await actorOf(scope),
          idempotencyKey: key(c),
          now: c.var.deps.clock.now(),
        })
        if (!replayed) {
          await audit(scope, ctx, 'concession.request', { type: 'concession_request', id: request.id }, null, {
            ...requestForAudit(request),
            reason: request.reason,
          })
        }
        await completeIdempotentIn(c, scope.tx, 201, request)
        return request
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/fees/concessions/requests/:id/decide',
    permission('finance.approve', { scope: 'school-only' }),
    idempotent(),
    validate('param', idParam),
    validate('json', decisionBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { decision, note } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await decideConcession(scope, {
          requestId: id,
          decision,
          note,
          actor: await actorOf(scope),
          now: c.var.deps.clock.now(),
        })
        await audit(
          scope,
          ctx,
          decision === 'approved' ? 'concession.approve' : 'concession.reject',
          { type: 'concession_request', id },
          requestForAudit(before),
          requestForAudit(after),
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  r.put(
    '/fees/concession-rules/:key/active',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', ruleKeyParam),
    validate('json', ruleSwitchBody),
    async (c) => {
      const { key: ruleKey } = c.req.valid('param')
      const { active } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after, changed } = await setRuleActive(scope, {
          ruleKey,
          active,
          actor: await actorOf(scope),
          now: c.var.deps.clock.now(),
        })
        if (changed) {
          await audit(
            scope,
            ctx,
            'concession_rule.update',
            { type: 'concession_rule', id: after.versionId, key: ruleKey },
            { version: before.version, active: before.active },
            { version: after.version, active: after.active },
          )
        }
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  r.get('/fees/late-fee-rule', permission('finance.view', { scope: 'school-only' }), async (c) =>
    c.json(await readSchool(c, (scope) => readLateFeeRule(scope))),
  )

  r.put(
    '/fees/late-fee-rule',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', lateFeeRuleBody),
    async (c) => {
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await writeLateFeeRule(scope, {
          body: input,
          actor: await actorOf(scope),
          today: clock.todayIST(),
          now: clock.now(),
        })
        await audit(
          scope,
          ctx,
          'late_fee_rule.update',
          { type: 'late_fee_rule', id: after.id, key: `v${after.version}` },
          lateFeeRuleForAudit(before),
          lateFeeRuleForAudit(after),
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  r.post('/fees/late-fees/run', permission('finance.edit', { scope: 'school-only' }), idempotent(), async (c) => {
    const ctx = auditContextOf(c)
    const actorOf = await actorFor(c)
    const { clock } = c.var.deps
    const actor = await withSchoolFor(c, (scope) => actorOf(scope))
    // In chunks of accounts, each its own transaction (account locks are held until commit) with its own audit entry;
    // the answer is stored for a replay in a last one.
    const run: ApiLateFeeRun = await runLateFeesInChunks(
      (fn) => withSchoolFor(c, fn),
      { today: clock.todayIST(), actor, now: clock.now() },
      async (scope, chunk) => {
        await audit(scope, ctx, 'late_fees.charge', { type: 'ledger_entries', key: `late-fees:${chunk.date}` }, null, {
          date: chunk.date,
          charged: chunk.charged,
          students: chunk.accounts,
          amount: rupeesOfPaise(chunk.amountPaise),
        })
      },
    )
    const body = await withSchoolFor(c, async (scope) => {
      await completeIdempotentIn(c, scope.tx, 200, run)
      return run
    })
    return c.json(body)
  })

  r.get(
    '/fees/refunds',
    permission('finance.view', { scope: 'school-only' }),
    validate('query', refundsQuery),
    async (c) => {
      const { status } = c.req.valid('query')
      return c.json(await readSchool(c, (scope) => listRefunds(scope, status)))
    },
  )

  r.post(
    '/fees/refunds',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', refundBody),
    async (c) => {
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { refund, replayed } = await requestRefund(scope, {
          ...input,
          actor: await actorOf(scope),
          idempotencyKey: key(c),
          now: c.var.deps.clock.now(),
        })
        if (!replayed) {
          await audit(
            scope,
            ctx,
            'fee_refund.request',
            { type: 'fee_refund', id: refund.id, key: refund.receiptNo },
            null,
            refundForAudit(refund),
          )
        }
        await completeIdempotentIn(c, scope.tx, 201, refund)
        return refund
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/fees/refunds/:id/decide',
    permission('finance.approve', { scope: 'school-only' }),
    idempotent(),
    validate('param', idParam),
    validate('json', decisionBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { decision, note } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await decideRefund(scope, {
          refundId: id,
          decision,
          note,
          actor: await actorOf(scope),
          now: c.var.deps.clock.now(),
        })
        await audit(
          scope,
          ctx,
          decision === 'approved' ? 'fee_refund.approve' : 'fee_refund.reject',
          { type: 'fee_refund', id, key: after.receiptNo },
          refundForAudit(before),
          refundForAudit(after),
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  return r
}
