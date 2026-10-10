// The fee counter, receipts and day-end (Prompt 17; PRD FEE-2, FEE-3, FEE-4, FEE-5). The contract is
// shared/fee-counter.ts; the money rules shared/fee-ledger.ts; queries src/fees/counter.ts and src/fees/day-end.ts.
//
//   POST /fees/counter/collect               finance.edit, whole school     a payment, its ledger entries and a gapless
//                                                                           receipt, one transaction (201)
//   GET  /fees/receipts/:id                  finance.view (a parent: own    a receipt (the balance after it needs the
//                                            children)                      fee_dues field rule)
//   POST /fees/receipts/:id/cancel           finance.approve, whole school  { reason }: reversal entries; the receipt
//                                                                           stays, cancelled
//   GET  /fees/day-end?date=                 finance.view, whole school     the day's receipts and totals
//   POST /fees/day-end/close                 finance.edit, whole school     { date? }: closes today's counter (or an
//                                                                           earlier day nobody closed), totals frozen
//   GET  /fees/day-closings?before=&limit=   finance.view, whole school     past closings with their deposits
//   POST /fees/day-closings/:id/deposits     finance.edit, whole school     a bank deposit matched to a closing
//
// Every write is idempotent (Idempotency-Key), one transaction, and audited in it. The day is always the server's IST
// date: money records never take a date from the browser.
import { Hono, type Context } from 'hono'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { cancelReceipt, collectPayment, readReceipt, receiptStudent } from '../fees/counter'
import { closeDay, listClosings, readDayEnd, recordDeposit } from '../fees/day-end'
import { feeActor, type FeeActor } from '../fees/setup'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, hideFields, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import type { ApiReceipt } from '@shared/fee-counter'
import { rupeesOfPaise } from '@shared/fee-ledger'
import type { Principal } from '@shared/permissions'
import {
  cancelBody,
  closingParam,
  closeBody,
  closingsQuery,
  collectBody,
  dayQuery,
  depositBody,
  receiptParam,
} from './fees-schemas'
import { readSchool } from './students'

/**
 * The person writing, as the fee records name them. Their account's name is read before the transaction opens (on
 * its own pooled connection): a transaction that waited for a second connection while holding the receipt counter's
 * lock could starve the pool under a rush at the counter.
 */
async function actorFor(c: Context<AppEnv>): Promise<(scope: SchoolScope) => Promise<FeeActor>> {
  const ctx = auditContextOf(c)
  const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
  return (scope) => feeActor(scope, ctx.actorId, accountName)
}

/** A receipt as the audit log records it (rupees, as the office reads them; no personal data). */
const receiptForAudit = (r: ApiReceipt) => ({
  receiptNo: r.receiptNo,
  amount: rupeesOfPaise(r.amountPaise),
  mode: r.mode,
  head: r.head,
  status: r.status,
  ...(r.payerName ? { payer: r.payerName } : {}),
  ...(r.cancellation ? { reason: r.cancellation.reason } : {}),
})

const RECEIPT_FIELDS = { balanceAfterPaise: 'fee_dues' } as const

/**
 * A receipt as a family reads it: its refunds' amounts, modes, days and status, not the office's reasons and notes or
 * who asked and approved, nor which guardian paid (Prompt 18); nor the cashier's name and remarks, nor why and by whom
 * a receipt was cancelled (Prompt 20): that it is cancelled, and when, is all a family is told.
 */
function forFamily(principal: Principal, receipt: ApiReceipt): ApiReceipt {
  if (principal.scope === 'school') return receipt
  return {
    ...receipt,
    payerName: null,
    remarks: null,
    // Never a member of staff's name. An online payment says it was one (also when the office posted a held one).
    collectedByName: receipt.channel === 'online' ? 'Online payment' : '',
    cancellation: receipt.cancellation ? { reason: '', byName: '', at: receipt.cancellation.at } : null,
    refunds: receipt.refunds.map((f) => ({ ...f, reason: '', note: null, requestedByName: '', decidedByName: null })),
  }
}

export function feeCounterRoutes() {
  const r = new Hono<AppEnv>()

  r.post(
    '/fees/counter/collect',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', collectBody),
    async (c) => {
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const key = c.req.header('idempotency-key')?.toLowerCase() ?? null
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { receipt, replayed } = await collectPayment(scope, {
          ...input,
          actor: await actorOf(scope),
          idempotencyKey: key,
          now: c.var.deps.clock.now(),
        })
        if (!replayed) {
          await audit(
            scope,
            ctx,
            'fee_payment.collect',
            { type: 'fee_receipt', id: receipt.id, key: receipt.receiptNo },
            null,
            receiptForAudit(receipt),
          )
        }
        // What the role may see is what is stored for a replay, too.
        const shown = hideFields(await principalOf(c), receipt, RECEIPT_FIELDS)
        await completeIdempotentIn(c, scope.tx, 201, shown)
        return shown
      })
      return c.json(body, 201)
    },
  )

  r.get('/fees/receipts/:id', permission('finance.view'), validate('param', receiptParam), async (c) => {
    const { id } = c.req.valid('param')
    const receipt = await readSchool(c, async (scope) => {
      const studentId = await receiptStudent(scope, id)
      if (!studentId) {
        // Nothing to check against: the gate's action, for the record's scope (a parent gets the same 404).
        await authorize(c, 'finance.view', { studentId: null })
        return null
      }
      await authorize(c, 'finance.view', { studentId })
      return readReceipt(scope, id)
    }).catch((error: unknown) => {
      // A role limited to its own records gets 404, not 403, for someone else's receipt: no hint that it exists.
      if (error instanceof AppError && error.code === 'forbidden') return null
      throw error
    })
    if (!receipt) throw new AppError('not_found', 'No such receipt.')
    const principal = await principalOf(c)
    return c.json(hideFields(principal, forFamily(principal, receipt), RECEIPT_FIELDS))
  })

  r.post(
    '/fees/receipts/:id/cancel',
    permission('finance.approve', { scope: 'school-only' }),
    idempotent(),
    validate('param', receiptParam),
    validate('json', cancelBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { reason } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await cancelReceipt(scope, {
          receiptId: id,
          reason,
          actor: await actorOf(scope),
          now: c.var.deps.clock.now(),
        })
        await audit(
          scope,
          ctx,
          'fee_receipt.cancel',
          { type: 'fee_receipt', id, key: after.receiptNo },
          receiptForAudit(before),
          receiptForAudit(after),
        )
        // What the role may see is what is stored for a replay, too.
        const shown = hideFields(await principalOf(c), after, RECEIPT_FIELDS)
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  r.get(
    '/fees/day-end',
    permission('finance.view', { scope: 'school-only' }),
    validate('query', dayQuery),
    async (c) => {
      const today = c.var.deps.clock.todayIST()
      const { date = today } = c.req.valid('query')
      const day = await readSchool(c, (scope) => readDayEnd(scope, date, today))
      return c.json(hideFields(await principalOf(c), day, RECEIPT_FIELDS))
    },
  )

  r.post(
    '/fees/day-end/close',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', closeBody),
    async (c) => {
      const { date } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const day = await closeDay(scope, { actor: await actorOf(scope), now: c.var.deps.clock.now(), date })
        const closing = day.closing!
        await audit(scope, ctx, 'day.close', { type: 'day_closing', id: closing.id, key: closing.slipNo }, null, {
          date: day.date,
          receipts: closing.totals.count,
          total: rupeesOfPaise(closing.totals.totalPaise),
          cash: rupeesOfPaise(closing.totals.cashPaise),
          chequesAndDds: rupeesOfPaise(closing.totals.instrumentsPaise),
          digital: rupeesOfPaise(closing.totals.digitalPaise),
        })
        // What the role may see is what is stored for a replay, too.
        const shown = hideFields(await principalOf(c), day, RECEIPT_FIELDS)
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  r.get(
    '/fees/day-closings',
    permission('finance.view', { scope: 'school-only' }),
    validate('query', closingsQuery),
    async (c) => {
      const query = c.req.valid('query')
      return c.json(await readSchool(c, (scope) => listClosings(scope, query)))
    },
  )

  r.post(
    '/fees/day-closings/:id/deposits',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', closingParam),
    validate('json', depositBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await actorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await recordDeposit(scope, id, {
          ...input,
          actor: await actorOf(scope),
          now: c.var.deps.clock.now(),
        })
        await audit(
          scope,
          ctx,
          'bank_deposit.record',
          { type: 'day_closing', id, key: after.slipNo },
          { deposited: rupeesOfPaise(before.depositedPaise) },
          {
            deposited: rupeesOfPaise(after.depositedPaise),
            toDeposit: rupeesOfPaise(after.toDepositPaise),
            depositedOn: input.depositedOn,
            reference: input.reference,
          },
        )
        await completeIdempotentIn(c, scope.tx, 201, after)
        return after
      })
      return c.json(body, 201)
    },
  )

  return r
}
