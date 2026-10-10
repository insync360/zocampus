// Refunds (Prompt 18; PRD FEE-7): money handed back to a family, asked for against the receipt it came in on, then
// approved (Finance approve) or rejected, each a row of its own (append-only; nothing is ever deleted). Every function
// takes a SchoolScope; the routes audit in the same transaction.
//
// - Asking (Finance edit): the receipt must stand (not cancelled) and be for cash, UPI or card (a cheque or DD may
//   still bounce, and a bounce cancels the receipt, which a refund would block), and what is asked for, with every other refund on
//   it that isn't rejected, must not be more than the receipt took. Checked under the account's lock (lockAccounts),
//   which a cancellation takes too, so a receipt is never both cancelled and refunded. The request's Idempotency-Key is
//   kept on the row.
// - Approving writes one 'refund' ledger entry (positive: money given back is owed again, or comes out of the
//   family's credit; shared/fee-ledger.ts allocateLedger), naming the refund and through it the receipt, with the
//   reason. Checked again under the lock. A refund is decided once (a unique key).
// - This is how cash, UPI or card money is handed back after its day was closed (a receipt can't be cancelled then),
//   and how an advance held as credit is paid back.
import { eq, sql } from 'drizzle-orm'
import type { ApiFeeStudent, ApiRefund, RefundMode } from '@shared/fee-concessions'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { PAYMENT_MODE_LABEL } from '@shared/fees'
import { feeRefundDecisions, feeRefunds, ledgerEntries } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockAccounts } from './accounts'
import type { FeeActor } from './setup'
import { feeStudents, unknownStudent } from './students'
import { yearOrThrow } from './concessions'

type RefundRow = {
  id: string
  receipt_id: string
  receipt_no: string
  student_id: string
  year_id: string
  amount_paise: string
  mode: RefundMode
  reference: string | null
  reason: string
  requested_by_name: string
  requested_on: string
  decision: 'approved' | 'rejected' | null
  note: string | null
  decided_on: string | null
  decided_at: Date | string | null
  decided_by_name: string | null
}

async function refundRows({ tx }: SchoolScope, where: ReturnType<typeof sql>): Promise<RefundRow[]> {
  const { rows } = await tx.execute<RefundRow>(sql`
    SELECT f.id, f.receipt_id, r.receipt_no, a.student_id, a.academic_year_id AS year_id, f.amount_paise, f.mode,
           f.reference, f.reason, f.requested_by_name, f.requested_on::text AS requested_on,
           d.decision, d.note, d.decided_on::text AS decided_on, d.decided_at, d.decided_by_name
      FROM fee_refunds f
      JOIN fee_receipts r ON r.id = f.receipt_id
      JOIN fee_accounts a ON a.id = f.account_id
      LEFT JOIN fee_refund_decisions d ON d.refund_id = f.id
     WHERE ${where}
     ORDER BY (d.id IS NULL) DESC, f.requested_at DESC, f.id
     LIMIT 500`)
  return rows
}

async function toRefunds(scope: SchoolScope, rows: RefundRow[]): Promise<ApiRefund[]> {
  const byYear = new Map<string, string[]>()
  for (const r of rows) byYear.set(r.year_id, [...(byYear.get(r.year_id) ?? []), r.student_id])
  const students = new Map<string, ApiFeeStudent>()
  for (const [yearId, ids] of byYear) for (const [id, s] of await feeStudents(scope, ids, yearId)) students.set(id, s)
  return rows.map((r): ApiRefund => ({
    id: r.id,
    receiptId: r.receipt_id,
    receiptNo: r.receipt_no,
    student: students.get(r.student_id) ?? unknownStudent(r.student_id),
    amountPaise: Number(r.amount_paise),
    mode: r.mode,
    reference: r.reference,
    reason: r.reason,
    requestedByName: r.requested_by_name,
    requestedOn: r.requested_on,
    status: r.decision ?? 'pending',
    decision: r.decision
      ? {
          byName: r.decided_by_name ?? '',
          on: r.decided_on ?? '',
          at: new Date(r.decided_at!).toISOString(),
          note: r.note,
        }
      : null,
  }))
}

export async function readRefund(scope: SchoolScope, id: string): Promise<ApiRefund | null> {
  const [refund] = await toRefunds(scope, await refundRows(scope, sql`f.id = ${id}`))
  return refund ?? null
}

/**
 * Refunds this year, and every refund still waiting whatever its year (one asked for against last year's receipt must
 * not drop out of the queue), waiting ones first (then the newest); only one status when asked.
 */
export async function listRefunds(scope: SchoolScope, status?: 'pending' | 'approved' | 'rejected') {
  const year = await yearOrThrow(scope)
  const filter = status === 'pending' ? sql`d.id IS NULL` : status ? sql`d.decision = ${status}` : sql`true`
  return toRefunds(scope, await refundRows(scope, sql`(a.academic_year_id = ${year.id} OR d.id IS NULL) AND ${filter}`))
}

/** A receipt as a refund needs it: its payment, account, amount, and whether it stands. */
async function receiptFacts({ tx }: SchoolScope, receiptId: string) {
  const { rows } = await tx.execute<{
    receipt_no: string
    payment_id: string
    account_id: string
    amount_paise: string
    mode: string
    cancelled: boolean
  }>(sql`
    SELECT r.receipt_no, p.id AS payment_id, p.account_id, p.amount_paise, p.mode,
           EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id) AS cancelled
      FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id
     WHERE r.id = ${receiptId}`)
  const row = rows[0]
  return row ? { ...row, amountPaise: Number(row.amount_paise) } : null
}

/** What else is being, or has been, handed back from a receipt (refunds not rejected), except one. */
async function heldBack({ tx }: SchoolScope, receiptId: string, except: string | null): Promise<number> {
  const { rows } = await tx.execute<{ s: string }>(sql`
    SELECT coalesce(sum(f.amount_paise), 0) AS s FROM fee_refunds f
     WHERE f.receipt_id = ${receiptId} AND f.id IS DISTINCT FROM ${except}::uuid
       AND NOT EXISTS (SELECT 1 FROM fee_refund_decisions d WHERE d.refund_id = f.id AND d.decision = 'rejected')`)
  return Number(rows[0]!.s)
}

export interface RefundInput {
  receiptId: string
  amountPaise: number
  mode: RefundMode
  reference?: string | null
  reason: string
  actor: FeeActor
  idempotencyKey: string | null
  now: Date
}

/** Asks for a refund (see the file header). Returns it and whether it was already asked for under this key. */
export async function requestRefund(
  scope: SchoolScope,
  input: RefundInput,
): Promise<{ refund: ApiRefund; replayed: boolean }> {
  const { tx, schoolId } = scope
  const reason = input.reason.trim()
  const reference = input.reference?.trim() || null
  if (input.idempotencyKey) {
    const [earlier] = await tx.select().from(feeRefunds).where(eq(feeRefunds.idempotencyKey, input.idempotencyKey))
    if (earlier) {
      if (
        earlier.receiptId !== input.receiptId ||
        earlier.amountPaise !== input.amountPaise ||
        earlier.mode !== input.mode ||
        earlier.reference !== reference ||
        earlier.reason !== reason
      ) {
        throw new AppError('idempotency_key_reused', 'This Idempotency-Key was already used for a different refund.')
      }
      return { refund: (await readRefund(scope, earlier.id))!, replayed: true }
    }
  }
  if (reason.length < 5) throw new AppError('bad_request', 'Say why the money is handed back.')
  const receipt = await receiptFacts(scope, input.receiptId)
  if (!receipt) throw new AppError('not_found', 'No such receipt.')
  await lockAccounts(scope, [receipt.account_id])
  // Under the account's lock (a cancellation takes it too).
  const now = await receiptFacts(scope, input.receiptId)
  if (now!.cancelled) {
    throw new AppError('conflict', `Receipt ${receipt.receipt_no} is cancelled: there is nothing to hand back.`)
  }
  // A cheque or DD may still bounce (clearing isn't recorded yet): a bounce cancels the receipt, which a refund would
  // block, and money would be handed back that the school never got. So refunds are for cash, UPI and card receipts.
  if (receipt.mode === 'cheque' || receipt.mode === 'dd') {
    throw new AppError(
      'conflict',
      `Receipt ${receipt.receipt_no} was paid by ${receipt.mode === 'dd' ? 'DD' : 'cheque'}, which may still bounce: a refund can't be given against it yet.`,
    )
  }
  const left = receipt.amountPaise - (await heldBack(scope, input.receiptId, null))
  if (input.amountPaise > left) {
    throw new AppError(
      'conflict',
      left > 0
        ? `Only ${rupeesOfPaise(left)} of receipt ${receipt.receipt_no} can still be refunded.`
        : `Receipt ${receipt.receipt_no} has been refunded in full (or a refund for it is waiting for approval).`,
    )
  }
  const id = uuidv7(input.now.getTime())
  await tx.insert(feeRefunds).values({
    id,
    schoolId,
    accountId: receipt.account_id,
    receiptId: input.receiptId,
    paymentId: receipt.payment_id,
    amountPaise: input.amountPaise,
    mode: input.mode,
    reference,
    reason,
    requestedOn: istDateOf(input.now),
    requestedAt: input.now,
    requestedBy: input.actor.userId,
    requestedByName: input.actor.name,
    idempotencyKey: input.idempotencyKey,
  })
  return { refund: (await readRefund(scope, id))!, replayed: false }
}

/** Approves or rejects a refund (see the file header). 404 for no such refund, 409 when already decided. */
export async function decideRefund(
  scope: SchoolScope,
  input: { refundId: string; decision: 'approved' | 'rejected'; note?: string | null; actor: FeeActor; now: Date },
): Promise<{ before: ApiRefund; after: ApiRefund }> {
  const { tx, schoolId } = scope
  const [refund] = await tx.select().from(feeRefunds).where(eq(feeRefunds.id, input.refundId))
  const before = refund ? await readRefund(scope, refund.id) : null
  if (!refund || !before) throw new AppError('not_found', 'No such refund.')
  await lockAccounts(scope, [refund.accountId])
  const [done] = await tx
    .select({ decision: feeRefundDecisions.decision, by: feeRefundDecisions.decidedByName })
    .from(feeRefundDecisions)
    .where(eq(feeRefundDecisions.refundId, refund.id))
  if (done) throw new AppError('conflict', `This refund was already ${done.decision} by ${done.by}.`)
  const today = istDateOf(input.now)
  if (input.decision === 'approved') {
    const receipt = (await receiptFacts(scope, refund.receiptId))!
    // Can't happen through the API (a cancellation refuses a receipt with a refund), but money rules are checked twice.
    if (receipt.cancelled) throw new AppError('conflict', `Receipt ${receipt.receipt_no} is cancelled.`)
    if (receipt.mode === 'cheque' || receipt.mode === 'dd') {
      throw new AppError('conflict', `Receipt ${receipt.receipt_no} was paid by cheque or DD, which may still bounce.`)
    }
    if (refund.amountPaise + (await heldBack(scope, refund.receiptId, refund.id)) > receipt.amountPaise) {
      throw new AppError('conflict', `Receipt ${receipt.receipt_no} can't be refunded more than it took.`)
    }
  }
  await tx.insert(feeRefundDecisions).values({
    id: uuidv7(input.now.getTime()),
    schoolId,
    refundId: refund.id,
    decision: input.decision,
    note: input.note?.trim() || null,
    decidedOn: today,
    decidedAt: input.now,
    decidedBy: input.actor.userId,
    decidedByName: input.actor.name,
  })
  if (input.decision === 'approved') {
    await tx.insert(ledgerEntries).values({
      id: uuidv7(input.now.getTime()),
      schoolId,
      accountId: refund.accountId,
      entryType: 'refund',
      amountPaise: refund.amountPaise,
      refundId: refund.id,
      effectiveOn: today,
      description:
        `Refund of ${before.receiptNo} · ${PAYMENT_MODE_LABEL[refund.mode]}${refund.reference ? ` ${refund.reference}` : ''}`.slice(
          0,
          200,
        ),
      note: refund.reason.slice(0, 500),
      createdBy: input.actor.userId,
      createdByName: input.actor.name,
    })
  }
  return { before, after: (await readRefund(scope, refund.id))! }
}
