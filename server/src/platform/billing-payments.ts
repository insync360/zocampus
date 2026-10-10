// Billing (Prompt 32; PRD BILL-3, BILL-4): what is recorded against an issued invoice. Platform console only, as
// platform_app inside withPlatform; owners only; each a single transaction under the invoice's lock, audited.
//
//   recordPayment      a payment the owner saw arrive (date, mode, reference), by hand: there is no payment gateway and
//                      no bank feed here. Part payments are fine; never more than is outstanding.
//   reversePayment     a payment recorded by mistake is reversed with a reason: the row stays, and stops counting.
//   issueCreditNote    the only correction of an invoice: credits part or all of named lines (or everything left),
//                      numbered from its own gapless series, with the tax shared/billing.ts creditForLine gives.
//
// Nothing is edited or deleted, and no balance is stored: it is always the invoice's total less its credit notes and
// its standing payments (billing-read.ts). The request's Idempotency-Key is kept on the payment and the credit note
// (unique), so a retry after the key store has forgotten the key still finds the first one instead of a second.
import { sql } from 'drizzle-orm'
import {
  amountInWordsPaise,
  creditForLine,
  financialYearOf,
  INVOICE_PAYMENT_MODES,
  isBillingDay,
  MAX_CREDIT_REASON,
  MIN_CREDIT_REASON,
  sumLines,
  type CreditNoteRequest,
  type InvoiceView,
  type MoneyTotals,
  type RecordPaymentRequest,
} from '@shared/billing'
import { formatPaise, istDayOf } from '@shared/usage'
import type { PlatformTx } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { billingDbError, lockInvoice, takeBillingNumber } from './billing-invoices'
import { invoiceHeader, invoiceLines, invoiceView } from './billing-read'
import { auditBilling, invalidBilling, type BillingWriteContext } from './billing-settings'
import { requireOwner } from './onboarding'

/** POST /api/platform/billing/invoices/:id/payments */
export async function recordPayment(
  tx: PlatformTx,
  input: BillingWriteContext & { invoiceId: string; request: RecordPaymentRequest; idempotencyKey: string },
): Promise<InvoiceView> {
  const { invoiceId, request, now } = input
  await requireOwner(tx, input.platformUserId, 'record a payment')
  await lockInvoice(tx, invoiceId)
  const header = await invoiceHeader(tx, invoiceId)
  // The same request again (its key outlived the key store): the payment is already there.
  const { rows: same } = await tx.execute<{ invoice_id: string }>(
    sql`SELECT invoice_id FROM billing_payments WHERE idempotency_key = ${input.idempotencyKey}`,
  )
  if (same[0]) {
    if (same[0].invoice_id !== invoiceId) {
      throw new AppError('idempotency_key_reused', 'That Idempotency-Key was used for another payment.')
    }
    return invoiceView(tx, invoiceId, now)
  }
  if (!Number.isSafeInteger(request.amountPaise) || request.amountPaise < 1) {
    throw invalidBilling('amountPaise', 'Give the amount in whole paise, more than zero.')
  }
  if (!INVOICE_PAYMENT_MODES.includes(request.mode)) throw invalidBilling('mode', 'Choose how it was paid.')
  const reference = request.reference.trim()
  if (!reference) throw invalidBilling('reference', 'Give the bank reference (UTR), UPI id, cheque or receipt number.')
  if (reference.length > 60) throw invalidBilling('reference', 'At most 60 characters.')
  const note = request.note?.trim() || null
  if (note && note.length > 300) throw invalidBilling('note', 'At most 300 characters.')
  const today = istDayOf(now)
  if (!isBillingDay(request.paidOn)) throw invalidBilling('paidOn', 'Give the date as YYYY-MM-DD.')
  if (request.paidOn > today) throw invalidBilling('paidOn', 'A payment can’t be dated in the future.')
  // For a replacement: from the date of the month's first invoice, so a payment the school made against the invoice
  // it replaces can be recorded here with the day the money really arrived.
  if (request.paidOn < header.payments_from) {
    throw invalidBilling('paidOn', `A payment can’t be dated before the invoice (${header.payments_from}).`)
  }
  const outstanding = Number(header.total_paise) - Number(header.credited) - Number(header.paid)
  if (outstanding <= 0) throw new AppError('conflict', `Nothing is outstanding on ${header.invoice_no}.`)
  if (request.amountPaise > outstanding) {
    throw invalidBilling(
      'amountPaise',
      `Only ${formatPaise(outstanding)} is outstanding on ${header.invoice_no}. Record what was paid against this invoice.`,
    )
  }
  const paymentId = uuidv7(now.getTime())
  try {
    await tx.execute(sql`
      INSERT INTO billing_payments (id, invoice_id, amount_paise, paid_on, mode, reference, note, recorded_at,
                                    recorded_by, idempotency_key)
      VALUES (${paymentId}, ${invoiceId}, ${request.amountPaise}, ${request.paidOn}::date, ${request.mode},
              ${reference}, ${note}, ${now.toISOString()}::timestamptz, ${input.platformUserId},
              ${input.idempotencyKey})`)
  } catch (error) {
    throw billingDbError(error) ?? error
  }
  await auditBilling(tx, input, {
    action: 'billing.payment_recorded',
    entityType: 'billing_payment',
    entityId: paymentId,
    schoolId: header.school_id,
    before: { invoiceNo: header.invoice_no, outstandingPaise: outstanding },
    after: {
      invoiceNo: header.invoice_no,
      amountPaise: request.amountPaise,
      paidOn: request.paidOn,
      mode: request.mode,
      reference,
      outstandingPaise: outstanding - request.amountPaise,
    },
  })
  return invoiceView(tx, invoiceId, now)
}

function checkReason(reason: string): string {
  const text = reason.trim()
  if (text.length < MIN_CREDIT_REASON) throw invalidBilling('reason', 'Give the reason: it is kept on the record.')
  if (text.length > MAX_CREDIT_REASON) throw invalidBilling('reason', `At most ${MAX_CREDIT_REASON} characters.`)
  return text
}

/** POST /api/platform/billing/payments/:id/reversal */
export async function reversePayment(
  tx: PlatformTx,
  input: BillingWriteContext & { paymentId: string; reason: string },
): Promise<InvoiceView> {
  const { now } = input
  await requireOwner(tx, input.platformUserId, 'reverse a payment')
  const reason = checkReason(input.reason)
  const { rows } = await tx.execute<{ invoice_id: string; amount_paise: string; reference: string }>(
    sql`SELECT invoice_id, amount_paise, reference FROM billing_payments WHERE id = ${input.paymentId}`,
  )
  const payment = rows[0]
  if (!payment) throw new AppError('not_found', 'There is no such payment.')
  await lockInvoice(tx, payment.invoice_id)
  const header = await invoiceHeader(tx, payment.invoice_id)
  const { rows: done } = await tx.execute(
    sql`SELECT 1 FROM billing_payment_reversals WHERE payment_id = ${input.paymentId}`,
  )
  // Already reversed (a repeated request, or two people): nothing more to do.
  if (done.length) return invoiceView(tx, payment.invoice_id, now)
  const reversalId = uuidv7(now.getTime())
  await tx.execute(sql`
    INSERT INTO billing_payment_reversals (id, payment_id, reason, reversed_at, reversed_by)
    VALUES (${reversalId}, ${input.paymentId}, ${reason}, ${now.toISOString()}::timestamptz, ${input.platformUserId})`)
  await auditBilling(tx, input, {
    action: 'billing.payment_reversed',
    entityType: 'billing_payment',
    entityId: input.paymentId,
    schoolId: header.school_id,
    after: { invoiceNo: header.invoice_no, amountPaise: Number(payment.amount_paise), reference: payment.reference },
    reason,
  })
  return invoiceView(tx, payment.invoice_id, now)
}

/** POST /api/platform/billing/invoices/:id/credit-notes */
export async function issueCreditNote(
  tx: PlatformTx,
  input: BillingWriteContext & { invoiceId: string; request: CreditNoteRequest; idempotencyKey: string },
): Promise<InvoiceView> {
  const { invoiceId, request, now } = input
  await requireOwner(tx, input.platformUserId, 'issue a credit note')
  await lockInvoice(tx, invoiceId)
  const header = await invoiceHeader(tx, invoiceId)
  const { rows: same } = await tx.execute<{ invoice_id: string }>(
    sql`SELECT invoice_id FROM billing_credit_notes WHERE idempotency_key = ${input.idempotencyKey}`,
  )
  if (same[0]) {
    if (same[0].invoice_id !== invoiceId) {
      throw new AppError('idempotency_key_reused', 'That Idempotency-Key was used for another credit note.')
    }
    return invoiceView(tx, invoiceId, now)
  }
  const reason = checkReason(request.reason)
  const lines = await invoiceLines(tx, invoiceId)
  const left = (l: (typeof lines)[number]) => l.taxablePaise - l.credited.taxablePaise
  // Named lines, or everything left on every line (a full credit).
  const asked = request.lines ?? lines.filter((l) => left(l) > 0).map((l) => ({ lineId: l.id!, taxablePaise: left(l) }))
  if (!asked.length) throw new AppError('conflict', `${header.invoice_no} is already credited in full.`)
  if (new Set(asked.map((a) => a.lineId)).size !== asked.length) {
    throw invalidBilling('lines', 'Name each line once.')
  }
  const credits: { lineId: string; lineNo: number; amounts: MoneyTotals }[] = []
  for (const [index, ask] of asked.entries()) {
    const line = lines.find((l) => l.id === ask.lineId)
    if (!line) throw invalidBilling(`lines.${index}.lineId`, 'That line is not on this invoice.')
    if (!Number.isSafeInteger(ask.taxablePaise) || ask.taxablePaise < 1) {
      throw invalidBilling(`lines.${index}.taxablePaise`, 'Give the amount to credit in whole paise, more than zero.')
    }
    if (ask.taxablePaise > left(line)) {
      throw invalidBilling(
        `lines.${index}.taxablePaise`,
        `Only ${formatPaise(left(line))} of line ${line.lineNo} is left to credit.`,
      )
    }
    credits.push({
      lineId: line.id!,
      lineNo: line.lineNo,
      amounts: creditForLine(line, ask.taxablePaise, header.regime),
    })
  }
  const totals = sumLines(credits.map((c) => c.amounts))
  const issuedOn = istDayOf(now)
  const financialYear = financialYearOf(issuedOn)
  const creditNoteId = uuidv7(now.getTime())
  let creditNoteNo: string
  try {
    const { seq, no } = await takeBillingNumber(tx, 'credit_note', financialYear)
    creditNoteNo = no
    await tx.execute(sql`
      INSERT INTO billing_credit_notes (id, invoice_id, financial_year, seq, credit_note_no, issued_on, issued_at,
                                        issued_by, reason, taxable_paise, cgst_paise, sgst_paise, igst_paise,
                                        total_paise, amount_in_words, idempotency_key)
      VALUES (${creditNoteId}, ${invoiceId}, ${financialYear}, ${seq}, ${no}, ${issuedOn}::date,
              ${now.toISOString()}::timestamptz, ${input.platformUserId}, ${reason}, ${totals.taxablePaise},
              ${totals.cgstPaise}, ${totals.sgstPaise}, ${totals.igstPaise}, ${totals.totalPaise},
              ${amountInWordsPaise(totals.totalPaise)}, ${input.idempotencyKey})`)
    for (const credit of credits) {
      await tx.execute(sql`
        INSERT INTO billing_credit_note_lines (id, credit_note_id, invoice_line_id, taxable_paise, cgst_paise,
                                               sgst_paise, igst_paise, total_paise)
        VALUES (${uuidv7(now.getTime())}, ${creditNoteId}, ${credit.lineId}, ${credit.amounts.taxablePaise},
                ${credit.amounts.cgstPaise}, ${credit.amounts.sgstPaise}, ${credit.amounts.igstPaise},
                ${credit.amounts.totalPaise})`)
    }
    await tx.execute(sql`SET CONSTRAINTS billing_credit_notes_totals, billing_credit_note_lines_totals IMMEDIATE`)
    await tx.execute(sql`SET CONSTRAINTS billing_credit_notes_totals, billing_credit_note_lines_totals DEFERRED`)
  } catch (error) {
    throw billingDbError(error) ?? error
  }
  const creditedBefore = Number(header.credited)
  await auditBilling(tx, input, {
    action: 'billing.credit_note_issued',
    entityType: 'billing_credit_note',
    entityId: creditNoteId,
    schoolId: header.school_id,
    before: { invoiceNo: header.invoice_no, creditedPaise: creditedBefore },
    after: {
      creditNoteNo,
      invoiceNo: header.invoice_no,
      issuedOn,
      lines: credits.map((c) => ({ lineNo: c.lineNo, taxablePaise: c.amounts.taxablePaise })),
      taxablePaise: totals.taxablePaise,
      cgstPaise: totals.cgstPaise,
      sgstPaise: totals.sgstPaise,
      igstPaise: totals.igstPaise,
      totalPaise: totals.totalPaise,
      creditedPaise: creditedBefore + totals.totalPaise,
      full: creditedBefore + totals.totalPaise === Number(header.total_paise),
    },
    reason,
  })
  return invoiceView(tx, invoiceId, now)
}
