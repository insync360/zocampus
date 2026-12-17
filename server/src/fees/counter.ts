// The fee counter (Prompt 17; PRD FEE-2, FEE-3, FEE-4): taking a payment and issuing its receipt, cancelling a
// receipt, and reading receipts back. Every function takes a SchoolScope (one transaction, one school).
//
// collectPayment, in the caller's one transaction:
//   1. a replayed Idempotency-Key finds its first payment (and nothing else happens);
//   2. the counter day: a shared advisory lock on (school, today) that closeDay takes exclusively, then "is today
//      closed?": a collection either commits before the day closes (and is in its totals) or sees the closing and is
//      refused;
//   3. the student's account this year, locked (lockAccounts), read from its ledger (allocateLedger) and the payment
//      split over the oldest dues first (allocatePayment); more than is owed is held as credit, an advance part
//      (Prompt 18), which the next charge uses up;
//   4. the receipt number, last, from number_series under SELECT ... FOR UPDATE: the row stays locked until commit,
//      so two collections never get the same number, and a collection that fails after taking one rolls the
//      increment back with everything else: numbers are gapless;
//   5. the payment, its receipt and one ledger entry per due it paid. The caller audits and stores the idempotent
//      response in the same transaction.
//
// Cancelling a receipt appends a cancellation row and one reversal entry per payment entry (same transaction, the
// account locked): the balance is back where it was, the receipt stays (shown as cancelled) and its number is spent.
// A receipt with a refund asked for or given (Prompt 18) can't be cancelled: that money is already being handed back.
//
// Who paid (Prompt 18): a payment may name one of the student's guardians (checked here), kept on the payment with the
// name as it was, so two guardians paying parts of one instalment each show on the account.
import { and, eq, sql } from 'drizzle-orm'
import { allocatePayment, FeeRuleError, MAX_AMOUNT_PAISE, paymentPartLabel, rupeesOfPaise } from '@shared/fee-ledger'
import {
  COUNTER_MODE_NEEDS,
  type ApiReceipt,
  type ApiReceiptRefund,
  type CounterMode,
  type InstrumentStatus,
} from '@shared/fee-counter'
import { formatSeriesNumber, DEFAULT_NUMBER_FORMATS } from '@shared/onboarding'
import type { PaymentMode } from '@shared/types/fees'
import { feeAccounts, feePayments, feeReceiptCancellations, feeReceipts, ledgerEntries } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { academicYearOf, istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { accountReading, liveAccountId, lockAccounts } from './accounts'
import { feeYear, type FeeActor } from './setup'

export interface CollectInput {
  /** The API's student id. */
  studentId: string
  amountPaise: number
  mode: CounterMode
  reference?: string | null
  bank?: string | null
  remarks?: string | null
  /** One of the student's guardians, who paid (Prompt 18). */
  payerGuardianId?: string | null
  actor: FeeActor
  /** The request's Idempotency-Key (kept on the payment). */
  idempotencyKey: string | null
  now: Date
}

/** The counter's day lock: collections share it, closing the day takes it alone. */
export async function lockCounterDay({ tx, schoolId }: SchoolScope, day: string, exclusive: boolean): Promise<void> {
  const fn = exclusive ? sql`pg_advisory_xact_lock` : sql`pg_advisory_xact_lock_shared`
  await tx.execute(sql`SELECT ${fn}(hashtext(${`fees.counter-day:${schoolId}`}), hashtext(${day}))`)
}

/** The day's closing, if the counter has closed it. */
export async function closingOn({ tx, schoolId }: SchoolScope, day: string) {
  const { rows } = await tx.execute<{ id: string; closed_at: Date | string; closed_by_name: string }>(
    sql`SELECT id, closed_at, closed_by_name FROM day_closings WHERE school_id = ${schoolId} AND closed_on = ${day}`,
  )
  return rows[0] ?? null
}

const blankToNull = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null)

/** Checks what the mode must carry, as the database's CHECKs do (a clear message instead of a constraint error). */
function checkMode(mode: CounterMode, reference: string | null, bank: string | null) {
  const needs = COUNTER_MODE_NEEDS[mode]
  if (needs.reference && !reference) {
    const what = { cheque: 'cheque number', dd: 'DD number', upi: 'UPI transaction ID', card: 'card approval code' }
    throw new AppError('bad_request', `Enter the ${what[mode as Exclude<CounterMode, 'cash'>]}.`)
  }
  if (needs.bank && !bank) throw new AppError('bad_request', 'Enter the bank name.')
  if (!needs.bank && bank) throw new AppError('bad_request', 'Only cheques and DDs carry a bank.')
  if (mode === 'cash' && reference) throw new AppError('bad_request', 'A cash payment has no reference.')
}

/** Takes the next number of the school's receipt series for a financial year (the row stays locked until commit). */
async function takeReceiptNumber(
  { tx, schoolId }: SchoolScope,
  financialYear: string,
): Promise<{ seq: number; no: string }> {
  // The first receipt of a financial year opens its series (concurrent openers: one inserts, the rest find it).
  await tx.execute(sql`
    INSERT INTO number_series (id, school_id, kind, financial_year, next_value)
    VALUES (${uuidv7()}, ${schoolId}, 'receipt', ${financialYear}, 1)
    ON CONFLICT (school_id, kind, financial_year) DO NOTHING`)
  const { rows } = await tx.execute<{ id: string; next_value: string }>(sql`
    SELECT id, next_value FROM number_series
     WHERE school_id = ${schoolId} AND kind = 'receipt' AND financial_year = ${financialYear} FOR UPDATE`)
  const series = rows[0]
  if (!series) throw new Error('takeReceiptNumber: the series row is missing after its insert')
  await tx.execute(sql`UPDATE number_series SET next_value = next_value + 1 WHERE id = ${series.id}`)
  const { rows: formats } = await tx.execute<{ format: string | null }>(
    sql`SELECT number_formats ->> 'receipt' AS format FROM schools WHERE id = ${schoolId}`,
  )
  const seq = Number(series.next_value)
  return { seq, no: formatSeriesNumber(formats[0]?.format ?? DEFAULT_NUMBER_FORMATS.receipt, financialYear, seq) }
}

/** A payment's receipt, by the payment's Idempotency-Key. */
async function receiptOfKey({ tx, schoolId }: SchoolScope, key: string) {
  const { rows } = await tx.execute<{
    receipt_id: string
    student_id: string
    amount_paise: string
    mode: PaymentMode
    reference: string | null
    bank: string | null
    payer_guardian_id: string | null
    cancelled: boolean
  }>(sql`
    SELECT r.id AS receipt_id, a.student_id, p.amount_paise, p.mode, p.reference, p.bank, p.payer_guardian_id,
           EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id) AS cancelled
      FROM fee_payments p JOIN fee_receipts r ON r.payment_id = p.id JOIN fee_accounts a ON a.id = p.account_id
     WHERE p.school_id = ${schoolId} AND p.idempotency_key = ${key}`)
  return rows[0] ?? null
}

export interface PostPaymentInput {
  account: Pick<typeof feeAccounts.$inferSelect, 'id' | 'structureId' | 'academicYearId'>
  /**
   * The counter day the payment belongs to (its receipt's date, its day-end and the financial year that numbers it).
   * The caller holds that day's shared lock, has seen it open, and holds the account's lock.
   */
  day: string
  amountPaise: number
  mode: PaymentMode
  channel: 'counter' | 'online'
  reference: string | null
  bank: string | null
  remarks: string | null
  actor: FeeActor
  idempotencyKey: string | null
  payerGuardianId: string | null
  payerName: string | null
  /** An online payment's gateway payment (src/payments/record.ts); null at the counter. */
  gatewayPaymentId: string | null
  now: Date
}

/**
 * Writes a payment: the fee payment, one ledger entry per due it pays (oldest dues first; what is more than is owed is
 * held as credit) and its receipt, numbered last from the school's gapless series. The one place a receipt is issued:
 * the counter (collectPayment) and online payments (src/payments/record.ts) both come through here, each inside its own
 * single transaction, with the counter day's shared lock and the account's lock already held.
 */
export async function postPayment(
  scope: SchoolScope,
  input: PostPaymentInput,
): Promise<{ paymentId: string; receiptId: string; receiptNo: string }> {
  const { tx, schoolId } = scope
  const { account, day } = input
  const { reading, structure } = await accountReading(scope, account, account.academicYearId, day)
  let parts
  try {
    parts = allocatePayment(reading, input.amountPaise)
  } catch (error) {
    if (error instanceof FeeRuleError) throw new AppError('bad_request', error.message)
    throw error
  }

  // Last: the number, held under the series row's lock until this transaction ends.
  const financialYear = academicYearOf(day)
  const number = await takeReceiptNumber(scope, financialYear)

  // The receipt's balance after (a credit when the payment is more than is owed) has the ledger's bounds.
  if (Math.abs(reading.balancePaise - input.amountPaise) > MAX_AMOUNT_PAISE) {
    throw new AppError('bad_request', 'That would hold more credit than an account can.')
  }
  const paymentId = uuidv7(input.now.getTime())
  const receiptId = uuidv7(input.now.getTime())
  await tx.insert(feePayments).values({
    id: paymentId,
    schoolId,
    accountId: account.id,
    amountPaise: input.amountPaise,
    mode: input.mode,
    channel: input.channel,
    reference: input.reference,
    bank: input.bank,
    remarks: input.remarks,
    paidOn: day,
    collectedAt: input.now,
    collectedBy: input.actor.userId,
    collectedByName: input.actor.name,
    idempotencyKey: input.idempotencyKey,
    payerGuardianId: input.payerGuardianId,
    payerName: input.payerName,
    gatewayPaymentId: input.gatewayPaymentId,
  })
  const lines = parts.map((p) => ({ label: paymentPartLabel(p), amountPaise: p.amountPaise }))
  const head = lines.map((l) => l.label).join(', ')
  await tx.insert(feeReceipts).values({
    id: receiptId,
    schoolId,
    paymentId,
    financialYear,
    seq: number.seq,
    receiptNo: number.no,
    issuedOn: day,
    lines,
    head: head.slice(0, 200),
    balanceAfterPaise: reading.balancePaise - input.amountPaise,
  })
  await tx.insert(ledgerEntries).values(
    parts.map((p) => ({
      id: uuidv7(input.now.getTime()),
      schoolId,
      accountId: account.id,
      entryType: 'payment' as const,
      amountPaise: -p.amountPaise,
      instalmentId: p.instalmentId,
      structureId: p.instalmentId ? structure.id : null,
      // A part that pays an extra charge names it, so the reports put the money under its name ("Hostel fee").
      chargeName: p.kind === 'extra_charge' ? p.name : null,
      effectiveOn: day,
      description: `${paymentPartLabel(p)} · receipt ${number.no}`.slice(0, 200),
      paymentId,
      createdBy: input.actor.userId,
      createdByName: input.actor.name,
    })),
  )
  return { paymentId, receiptId, receiptNo: number.no }
}

/**
 * Takes a payment at the counter and issues its receipt (see the file header). Returns the receipt, and whether it
 * was already taken under this Idempotency-Key (nothing new written).
 */
export async function collectPayment(
  scope: SchoolScope,
  input: CollectInput,
): Promise<{ receipt: ApiReceipt; replayed: boolean }> {
  const { tx } = scope
  const reference = blankToNull(input.reference)
  const bank = blankToNull(input.bank)
  const payerGuardianId = input.payerGuardianId ?? null
  if (input.idempotencyKey) {
    const earlier = await receiptOfKey(scope, input.idempotencyKey)
    if (earlier) {
      if (
        earlier.student_id !== input.studentId ||
        Number(earlier.amount_paise) !== input.amountPaise ||
        earlier.mode !== input.mode ||
        earlier.reference !== reference ||
        earlier.bank !== bank ||
        earlier.payer_guardian_id !== payerGuardianId
      ) {
        throw new AppError('idempotency_key_reused', 'This Idempotency-Key was already used for a different payment.')
      }
      if (earlier.cancelled) {
        throw new AppError(
          'conflict',
          'This payment was taken and its receipt has since been cancelled. Collect it again.',
        )
      }
      return { receipt: (await readReceipt(scope, earlier.receipt_id))!, replayed: true }
    }
  }
  const remarks = blankToNull(input.remarks)
  checkMode(input.mode, reference, bank)

  const today = istDateOf(input.now)
  await lockCounterDay(scope, today, false)
  const closed = await closingOn(scope, today)
  if (closed) {
    throw new AppError(
      'counter_closed',
      `Today’s counter was closed by ${closed.closed_by_name}. Collections resume tomorrow.`,
    )
  }

  const year = await feeYear(scope)
  if (!year) throw new AppError('not_found', 'Set up the current year first.')
  const [account] = await tx
    .select()
    .from(feeAccounts)
    .where(and(eq(feeAccounts.studentId, input.studentId), eq(feeAccounts.academicYearId, year.id)))
  if (!account) throw new AppError('not_found', 'This student has no fee account this year.')
  let payerName: string | null = null
  if (payerGuardianId) {
    const { rows } = await tx.execute<{ name: string }>(sql`
      SELECT g.name FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
       WHERE sg.student_id = ${input.studentId} AND sg.guardian_id = ${payerGuardianId}`)
    if (!rows[0]) throw new AppError('bad_request', 'The payer must be one of this student’s guardians.')
    payerName = rows[0].name.trim().slice(0, 200)
  }
  await lockAccounts(scope, [account.id])
  const { receiptId } = await postPayment(scope, {
    account,
    day: today,
    amountPaise: input.amountPaise,
    mode: input.mode,
    channel: 'counter',
    reference,
    bank,
    remarks,
    actor: input.actor,
    idempotencyKey: input.idempotencyKey,
    payerGuardianId,
    payerName,
    gatewayPaymentId: null,
    now: input.now,
  })
  return { receipt: (await readReceipt(scope, receiptId))!, replayed: false }
}

export interface CancelInput {
  receiptId: string
  reason: string
  actor: FeeActor
  now: Date
}

/** Cancels a receipt (see the file header). 404 for no such receipt, 409 when it is already cancelled. */
export async function cancelReceipt(
  scope: SchoolScope,
  input: CancelInput,
): Promise<{ before: ApiReceipt; after: ApiReceipt }> {
  const { tx, schoolId } = scope
  const reason = input.reason.trim()
  if (reason.length < 5) throw new AppError('bad_request', 'Say why the receipt is cancelled.')
  const before = await readReceipt(scope, input.receiptId)
  if (!before) throw new AppError('not_found', 'No such receipt.')
  const { rows } = await tx.execute<{ payment_id: string; account_id: string }>(sql`
    SELECT p.id AS payment_id, p.account_id FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id
     WHERE r.id = ${input.receiptId}`)
  const { payment_id: paymentId, account_id: accountId } = rows[0]!
  // An online payment's money is with the gateway, not in the drawer: undoing the receipt would leave the family's
  // money taken and nothing on the account. Money handed back is a refund.
  if (before.channel === 'online') {
    throw new AppError(
      'conflict',
      `Receipt ${before.receiptNo} is an online payment: its money is with the payment gateway, so it can’t be cancelled. Refund it instead.`,
    )
  }
  // The receipt's counter day, shared (as a collection holds it): a cancellation never slips in while that day closes.
  await lockCounterDay(scope, before.issuedOn, false)
  // Once its day is closed the day's money is counted and banked: only a cheque or DD can still be cancelled (it
  // bounced). Cash, UPI and card handed back after the close are a refund (Prompt 18).
  if ((await closingOn(scope, before.issuedOn)) && before.mode !== 'cheque' && before.mode !== 'dd') {
    throw new AppError(
      'conflict',
      `Receipt ${before.receiptNo}'s day is closed and its money counted. Only a bounced cheque or DD can be cancelled now; money given back is a refund.`,
    )
  }
  await lockAccounts(scope, [accountId])
  // Under the account's lock: a cancellation that committed meanwhile is seen here.
  const { rows: done } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM fee_receipt_cancellations WHERE receipt_id = ${input.receiptId}`,
  )
  if (done[0]!.n > 0) throw new AppError('conflict', `Receipt ${before.receiptNo} is already cancelled.`)
  // Refunds take the account's lock too: one asked for or given meanwhile is seen here.
  const { rows: refunds } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM fee_refunds f
     WHERE f.receipt_id = ${input.receiptId}
       AND NOT EXISTS (SELECT 1 FROM fee_refund_decisions d WHERE d.refund_id = f.id AND d.decision = 'rejected')`)
  if (refunds[0]!.n > 0) {
    throw new AppError(
      'conflict',
      `Receipt ${before.receiptNo} has a refund asked for or given, so it can’t be cancelled as well.`,
    )
  }
  const today = istDateOf(input.now)
  await tx.insert(feeReceiptCancellations).values({
    id: uuidv7(input.now.getTime()),
    schoolId,
    receiptId: input.receiptId,
    reason,
    cancelledOn: today,
    cancelledAt: input.now,
    cancelledBy: input.actor.userId,
    cancelledByName: input.actor.name,
  })
  const entries = await tx
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.paymentId, paymentId), eq(ledgerEntries.entryType, 'payment')))
  if (!entries.length) throw new Error(`cancelReceipt: receipt ${input.receiptId} has no payment entries`)
  // Prompt 34: the receipt's year has been rolled over since (a cheque that bounced after the rollover). Its ledger
  // is closed and its balance was carried forward counting this money as paid, so the amount is owed again where the
  // balance now is: one brought-forward entry on the student's account this year. The old ledger is not written to;
  // the receipt reads as cancelled from its cancellation row, as always.
  const liveId = await liveAccountId(scope, accountId, input.actor)
  if (liveId !== accountId) {
    // Only what can still bounce: any other receipt of a closed year stands as the year was closed with it.
    if (before.mode !== 'cheque' && before.mode !== 'dd') {
      throw new AppError(
        'year_archived',
        `Receipt ${before.receiptNo} belongs to a year that is archived. Only a bounced cheque or DD can still be cancelled.`,
      )
    }
    await lockAccounts(scope, [liveId])
    const owedAgain = entries.reduce((sum, e) => sum - e.amountPaise, 0)
    await tx.insert(ledgerEntries).values({
      id: uuidv7(input.now.getTime()),
      schoolId,
      accountId: liveId,
      entryType: 'opening_balance' as const,
      amountPaise: owedAgain,
      effectiveOn: today,
      description: `Receipt ${before.receiptNo} cancelled: owed again (${rupeesOfPaise(owedAgain)})`.slice(0, 200),
      note: reason.slice(0, 500),
      createdBy: input.actor.userId,
      createdByName: input.actor.name,
    })
    return { before, after: (await readReceipt(scope, input.receiptId))! }
  }
  await tx.insert(ledgerEntries).values(
    entries.map((e) => ({
      id: uuidv7(input.now.getTime()),
      schoolId,
      accountId,
      entryType: 'reversal' as const,
      amountPaise: -e.amountPaise,
      effectiveOn: today,
      description: `Receipt ${before.receiptNo} cancelled (${rupeesOfPaise(-e.amountPaise)})`.slice(0, 200),
      reversesEntryId: e.id,
      reversedAmountPaise: e.amountPaise,
      reversedEntryType: 'payment' as const,
      reason: reason.slice(0, 500),
      createdBy: input.actor.userId,
      createdByName: input.actor.name,
    })),
  )
  return { before, after: (await readReceipt(scope, input.receiptId))! }
}

type ReceiptRow = {
  id: string
  receipt_no: string
  financial_year: string
  issued_on: string
  lines: { label: string; amountPaise: number }[]
  head: string
  balance_after_paise: string
  amount_paise: string
  mode: PaymentMode
  reference: string | null
  bank: string | null
  remarks: string | null
  collected_at: Date | string
  collected_by_name: string
  payer_name: string | null
  channel: 'counter' | 'online'
  refunds: {
    id: string
    amount_paise: number | string
    mode: PaymentMode
    reference: string | null
    reason: string
    requested_by_name: string
    requested_on: string
    decision: 'approved' | 'rejected' | null
    decided_by_name: string | null
    decided_on: string | null
    note: string | null
  }[]
  student_id: string
  first_name: string
  last_name: string | null
  admission_no: string
  section_label: string | null
  roll_no: number | null
  guardian_name: string | null
  cancel_reason: string | null
  cancelled_by_name: string | null
  cancelled_at: Date | string | null
  day_closed: boolean
}

/** Receipts with everything the dialog and the print page show. `where` picks them. */
async function receiptRows({ tx }: SchoolScope, where: ReturnType<typeof sql>): Promise<ReceiptRow[]> {
  const { rows } = await tx.execute<ReceiptRow>(sql`
    SELECT r.id, r.receipt_no, r.financial_year, r.issued_on::text AS issued_on, r.lines, r.head,
           r.balance_after_paise, p.amount_paise, p.mode, p.reference, p.bank, p.remarks, p.collected_at,
           p.collected_by_name, p.payer_name, p.channel,
           (SELECT coalesce(json_agg(json_build_object(
                     'id', f.id, 'amount_paise', f.amount_paise, 'mode', f.mode, 'reference', f.reference,
                     'reason', f.reason, 'requested_by_name', f.requested_by_name,
                     'requested_on', f.requested_on::text, 'decision', d.decision,
                     'decided_by_name', d.decided_by_name, 'decided_on', d.decided_on::text, 'note', d.note)
                   ORDER BY f.requested_at, f.id), '[]'::json)
              FROM fee_refunds f LEFT JOIN fee_refund_decisions d ON d.refund_id = f.id
             WHERE f.receipt_id = r.id) AS refunds,
           s.id AS student_id, s.first_name, s.last_name, s.admission_no,
           (SELECT c.name || '-' || sec.name FROM enrolments e JOIN sections sec ON sec.id = e.section_id
              JOIN classes c ON c.id = sec.class_id
             WHERE e.student_id = s.id AND e.academic_year_id = a.academic_year_id
             ORDER BY (e.status = 'active') DESC, e.starts_on DESC LIMIT 1) AS section_label,
           (SELECT e.roll_no FROM enrolments e
             WHERE e.student_id = s.id AND e.academic_year_id = a.academic_year_id
             ORDER BY (e.status = 'active') DESC, e.starts_on DESC LIMIT 1) AS roll_no,
           (SELECT g.name FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
             WHERE sg.student_id = s.id ORDER BY sg.is_primary DESC, g.name LIMIT 1) AS guardian_name,
           x.reason AS cancel_reason, x.cancelled_by_name, x.cancelled_at,
           EXISTS (SELECT 1 FROM day_closings d WHERE d.closed_on = p.paid_on) AS day_closed
      FROM fee_receipts r
      JOIN fee_payments p ON p.id = r.payment_id
      JOIN fee_accounts a ON a.id = p.account_id
      JOIN students s ON s.id = a.student_id
      LEFT JOIN fee_receipt_cancellations x ON x.receipt_id = r.id
     WHERE ${where}
     ORDER BY p.collected_at DESC, r.seq DESC`)
  return rows
}

function toApiReceipt(r: ReceiptRow): ApiReceipt {
  const instrument = r.mode === 'cheque' || r.mode === 'dd'
  const refunds = r.refunds.map((f): ApiReceiptRefund => ({
    id: f.id,
    amountPaise: Number(f.amount_paise),
    mode: f.mode,
    reference: f.reference,
    reason: f.reason,
    requestedByName: f.requested_by_name,
    requestedOn: f.requested_on,
    status: f.decision ?? 'pending',
    decidedByName: f.decided_by_name,
    decidedOn: f.decided_on,
    note: f.note,
  }))
  return {
    id: r.id,
    receiptNo: r.receipt_no,
    financialYear: r.financial_year,
    issuedOn: r.issued_on,
    issuedAt: new Date(r.collected_at).toISOString(),
    student: {
      id: r.student_id,
      name: [r.first_name, r.last_name].filter(Boolean).join(' '),
      admissionNo: r.admission_no,
      sectionLabel: r.section_label,
      rollNo: r.roll_no,
      guardianName: r.guardian_name,
    },
    amountPaise: Number(r.amount_paise),
    mode: r.mode,
    channel: r.channel,
    reference: r.reference,
    bank: r.bank,
    remarks: r.remarks,
    collectedByName: r.collected_by_name,
    payerName: r.payer_name,
    head: r.head,
    lines: r.lines.map((l) => ({ label: l.label, amountPaise: Number(l.amountPaise) })),
    balanceAfterPaise: Number(r.balance_after_paise),
    refundedPaise: refunds.filter((f) => f.status === 'approved').reduce((sum, f) => sum + f.amountPaise, 0),
    refunds,
    status: r.cancel_reason === null ? 'issued' : 'cancelled',
    cancellation:
      r.cancel_reason === null
        ? null
        : {
            reason: r.cancel_reason,
            byName: r.cancelled_by_name ?? '',
            at: new Date(r.cancelled_at!).toISOString(),
          },
    instrumentStatus: instrument ? ((r.day_closed ? 'in_clearing' : 'received') satisfies InstrumentStatus) : null,
  }
}

/** One receipt; null when there is none. */
export async function readReceipt(scope: SchoolScope, id: string): Promise<ApiReceipt | null> {
  const rows = await receiptRows(scope, sql`r.id = ${id}`)
  return rows[0] ? toApiReceipt(rows[0]) : null
}

/** Every receipt issued on a day, newest first (cancelled ones included). */
export async function receiptsOn(scope: SchoolScope, day: string): Promise<ApiReceipt[]> {
  return (await receiptRows(scope, sql`r.issued_on = ${day}`)).map(toApiReceipt)
}

/** The student a receipt is for (the scope check of a parent reading one). */
export async function receiptStudent({ tx }: SchoolScope, id: string): Promise<string | null> {
  const { rows } = await tx.execute<{ student_id: string }>(sql`
    SELECT a.student_id FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id
      JOIN fee_accounts a ON a.id = p.account_id WHERE r.id = ${id}`)
  return rows[0]?.student_id ?? null
}
