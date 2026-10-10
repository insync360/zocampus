// Billing (Prompt 32): reading issued invoices, their credit notes, payments and notices. Platform console only, as
// platform_app inside withPlatform. Nothing here stores a balance: every figure is the invoice's own totals less the
// credit notes and the payments that stand (shared/billing.ts invoiceBalance).
import { sql, type SQL } from 'drizzle-orm'
import {
  invoiceBalance,
  type CreditNoteView,
  type InvoiceDocument,
  type InvoiceLineView,
  type InvoiceList,
  type InvoiceNoticeView,
  type InvoicePaymentMode,
  type InvoicePaymentView,
  type InvoiceSummary,
  type InvoiceView,
  type MoneyTotals,
  type TaxRegime,
} from '@shared/billing'
import { LIFECYCLE_LABEL, isLifecycleState } from '@shared/lifecycle'
import { istDayOf, monthFirstDay, type UsageChannel } from '@shared/usage'
import type { PlatformTx } from '../db/school-scope'
import { AppError } from '../lib/errors'

type SummaryRow = {
  id: string
  invoice_no: string
  school_id: string
  school_name: string
  month: string
  revision: number
  issued_on: string
  /** The date of the month's first invoice: the earliest day a payment against this one may be dated. */
  payments_from: string
  due_on: string
  grace_days: number
  taxable_paise: string
  tax_paise: string
  total_paise: string
  credited: string
  paid: string
}

/** What stands against an invoice: its credit notes, and its payments that were not reversed. */
const STANDING = sql`
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(c.total_paise), 0) AS credited FROM billing_credit_notes c WHERE c.invoice_id = i.id
  ) cr
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(p.amount_paise), 0) AS paid FROM billing_payments p
     WHERE p.invoice_id = i.id
       AND NOT EXISTS (SELECT 1 FROM billing_payment_reversals r WHERE r.payment_id = p.id)
  ) pd`

const SUMMARY_COLUMNS = sql`
  i.id, i.invoice_no, i.school_id, s.name AS school_name, to_char(i.period_month, 'YYYY-MM') AS month, i.revision,
  (SELECT min(f.issued_on)::text FROM billing_invoices f
    WHERE f.school_id = i.school_id AND f.period_month = i.period_month) AS payments_from,
  i.issued_on::text AS issued_on, i.due_on::text AS due_on, i.grace_days, i.taxable_paise,
  (i.cgst_paise + i.sgst_paise + i.igst_paise) AS tax_paise, i.total_paise, cr.credited, pd.paid`

function toSummary(r: SummaryRow, today: string): InvoiceSummary {
  return {
    id: r.id,
    invoiceNo: r.invoice_no,
    schoolId: r.school_id,
    schoolName: r.school_name,
    month: r.month,
    revision: r.revision,
    issuedOn: r.issued_on,
    dueOn: r.due_on,
    taxablePaise: Number(r.taxable_paise),
    taxPaise: Number(r.tax_paise),
    totalPaise: Number(r.total_paise),
    balance: invoiceBalance({
      totalPaise: Number(r.total_paise),
      creditedPaise: Number(r.credited),
      paidPaise: Number(r.paid),
      dueOn: r.due_on,
      graceDays: r.grace_days,
      today,
    }),
  }
}

/** A month's invoices (every school), or one school's, newest first. */
export async function invoiceSummaries(
  tx: PlatformTx,
  input: { month?: string; schoolId?: string; now: Date },
): Promise<InvoiceSummary[]> {
  const where: SQL[] = [sql`true`]
  if (input.month) where.push(sql`i.period_month = ${monthFirstDay(input.month)}::date`)
  if (input.schoolId) where.push(sql`i.school_id = ${input.schoolId}`)
  const { rows } = await tx.execute<SummaryRow>(sql`
    SELECT ${SUMMARY_COLUMNS}
      FROM billing_invoices i JOIN schools s ON s.id = i.school_id ${STANDING}
     WHERE ${sql.join(where, sql` AND `)}
     ORDER BY i.issued_on DESC, i.financial_year DESC, i.seq DESC
     LIMIT 500`)
  const today = istDayOf(input.now)
  return rows.map((r) => toSummary(r, today))
}

export const INVOICE_LIST_FILTERS = ['all', 'outstanding', 'overdue', 'paid'] as const
export type InvoiceListFilter = (typeof INVOICE_LIST_FILTERS)[number]

/** GET /api/platform/billing/invoices: every issued invoice, newest first, a page at a time. */
export async function invoiceList(
  tx: PlatformTx,
  input: { filter: InvoiceListFilter; schoolId?: string; page: number; pageSize: number; now: Date },
): Promise<InvoiceList> {
  const today = istDayOf(input.now)
  const outstanding = sql`(i.total_paise - cr.credited - pd.paid) > 0`
  const where: SQL[] = [sql`true`]
  if (input.schoolId) where.push(sql`i.school_id = ${input.schoolId}`)
  if (input.filter === 'outstanding') where.push(outstanding)
  if (input.filter === 'overdue') where.push(sql`${outstanding} AND i.due_on < ${today}::date`)
  if (input.filter === 'paid') where.push(sql`NOT ${outstanding} AND i.total_paise > cr.credited`)
  const from = sql`FROM billing_invoices i JOIN schools s ON s.id = i.school_id ${STANDING}`
  const { rows } = await tx.execute<SummaryRow>(sql`
    SELECT ${SUMMARY_COLUMNS} ${from}
     WHERE ${sql.join(where, sql` AND `)}
     ORDER BY i.issued_on DESC, i.financial_year DESC, i.seq DESC
     LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}`)
  const { rows: counts } = await tx.execute<{ total: number }>(
    sql`SELECT count(*)::int AS total ${from} WHERE ${sql.join(where, sql` AND `)}`,
  )
  const { rows: all } = await tx.execute<{ outstanding: string; overdue: number }>(sql`
    SELECT coalesce(sum(greatest(i.total_paise - cr.credited - pd.paid, 0)), 0) AS outstanding,
           (count(*) FILTER (WHERE ${outstanding} AND i.due_on < ${today}::date))::int AS overdue
      ${from}`)
  return {
    invoices: rows.map((r) => toSummary(r, today)),
    total: Number(counts[0]?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
    totals: { outstandingPaise: Number(all[0]?.outstanding ?? 0), overdue: Number(all[0]?.overdue ?? 0) },
  }
}

type Particulars = Pick<
  InvoiceDocument,
  'supplier' | 'bank' | 'buyer' | 'placeOfSupply' | 'paymentTermsDays' | 'notes' | 'trace' | 'replacesInvoiceNo'
>

type LineRow = {
  id: string
  line_no: number
  kind: 'subscription' | 'messaging'
  channel: UsageChannel | null
  description: string
  sac: string
  rate_bp: number
  taxable_paise: string
  cgst_paise: string
  sgst_paise: string
  igst_paise: string
  total_paise: string
  cover_from: string | null
  cover_to: string | null
  detail: Record<string, string | number | null>
  credited_taxable: string
  credited_cgst: string
  credited_sgst: string
  credited_igst: string
  credited_total: string
}

const money = (r: {
  taxable_paise: string
  cgst_paise: string
  sgst_paise: string
  igst_paise: string
  total_paise: string
}): MoneyTotals => ({
  taxablePaise: Number(r.taxable_paise),
  cgstPaise: Number(r.cgst_paise),
  sgstPaise: Number(r.sgst_paise),
  igstPaise: Number(r.igst_paise),
  totalPaise: Number(r.total_paise),
})

/** An invoice's lines with what credit notes have already taken from each. */
export async function invoiceLines(
  tx: PlatformTx,
  invoiceId: string,
): Promise<(InvoiceLineView & { credited: MoneyTotals })[]> {
  const { rows } = await tx.execute<LineRow>(sql`
    SELECT l.id, l.line_no, l.kind, l.channel, l.description, l.sac, l.rate_bp, l.taxable_paise, l.cgst_paise,
           l.sgst_paise, l.igst_paise, l.total_paise, l.cover_from::text AS cover_from, l.cover_to::text AS cover_to,
           l.detail, x.credited_taxable, x.credited_cgst, x.credited_sgst, x.credited_igst, x.credited_total
      FROM billing_invoice_lines l
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(cl.taxable_paise), 0) AS credited_taxable, coalesce(sum(cl.cgst_paise), 0) AS credited_cgst,
               coalesce(sum(cl.sgst_paise), 0) AS credited_sgst, coalesce(sum(cl.igst_paise), 0) AS credited_igst,
               coalesce(sum(cl.total_paise), 0) AS credited_total
          FROM billing_credit_note_lines cl WHERE cl.invoice_line_id = l.id
      ) x
     WHERE l.invoice_id = ${invoiceId}
     ORDER BY l.line_no`)
  return rows.map((r) => ({
    id: r.id,
    lineNo: r.line_no,
    kind: r.kind,
    channel: r.channel,
    description: r.description,
    sac: r.sac,
    rateBp: r.rate_bp,
    coverFrom: r.cover_from,
    coverTo: r.cover_to,
    detail: r.detail,
    ...money(r),
    credited: {
      taxablePaise: Number(r.credited_taxable),
      cgstPaise: Number(r.credited_cgst),
      sgstPaise: Number(r.credited_sgst),
      igstPaise: Number(r.credited_igst),
      totalPaise: Number(r.credited_total),
    },
  }))
}

type HeaderRow = SummaryRow & {
  regime: TaxRegime
  particulars: Particulars
  cgst_paise: string
  sgst_paise: string
  igst_paise: string
  amount_in_words: string
  issued_at: Date
  issued_by_name: string | null
  subdomain: string
  lifecycle_state: string
  billing_email: string | null
}

export async function invoiceHeader(tx: PlatformTx, invoiceId: string): Promise<HeaderRow> {
  const { rows } = await tx.execute<HeaderRow>(sql`
    SELECT ${SUMMARY_COLUMNS}, i.regime, i.particulars, i.cgst_paise, i.sgst_paise, i.igst_paise, i.amount_in_words,
           i.issued_at, (SELECT pu.name FROM platform_users pu WHERE pu.id = i.issued_by) AS issued_by_name,
           s.subdomain, s.lifecycle_state, s.billing_email
      FROM billing_invoices i JOIN schools s ON s.id = i.school_id ${STANDING}
     WHERE i.id = ${invoiceId}`)
  if (!rows[0]) throw new AppError('not_found', 'There is no such invoice.')
  return rows[0]
}

async function creditNotesOf(tx: PlatformTx, where: SQL): Promise<CreditNoteView[]> {
  const { rows } = await tx.execute<{
    id: string
    credit_note_no: string
    invoice_id: string
    invoice_no: string
    invoice_issued_on: string
    issued_on: string
    issued_at: Date
    issued_by_name: string | null
    reason: string
    regime: TaxRegime
    particulars: Particulars
    taxable_paise: string
    cgst_paise: string
    sgst_paise: string
    igst_paise: string
    total_paise: string
    amount_in_words: string
  }>(sql`
    SELECT c.id, c.credit_note_no, c.invoice_id, i.invoice_no, i.issued_on::text AS invoice_issued_on,
           c.issued_on::text AS issued_on, c.issued_at,
           (SELECT pu.name FROM platform_users pu WHERE pu.id = c.issued_by) AS issued_by_name, c.reason, i.regime,
           i.particulars, c.taxable_paise, c.cgst_paise, c.sgst_paise, c.igst_paise, c.total_paise, c.amount_in_words
      FROM billing_credit_notes c JOIN billing_invoices i ON i.id = c.invoice_id
     WHERE ${where}
     ORDER BY c.financial_year, c.seq`)
  if (!rows.length) return []
  const { rows: lines } = await tx.execute<{
    credit_note_id: string
    invoice_line_id: string
    line_no: number
    description: string
    sac: string
    rate_bp: number
    taxable_paise: string
    cgst_paise: string
    sgst_paise: string
    igst_paise: string
    total_paise: string
  }>(sql`
    SELECT cl.credit_note_id, cl.invoice_line_id, l.line_no, l.description, l.sac, l.rate_bp, cl.taxable_paise,
           cl.cgst_paise, cl.sgst_paise, cl.igst_paise, cl.total_paise
      FROM billing_credit_note_lines cl JOIN billing_invoice_lines l ON l.id = cl.invoice_line_id
     WHERE cl.credit_note_id IN (${sql.join(
       rows.map((r) => sql`${r.id}`),
       sql`, `,
     )})
     ORDER BY l.line_no`)
  return rows.map((r) => ({
    id: r.id,
    creditNoteNo: r.credit_note_no,
    invoiceId: r.invoice_id,
    invoiceNo: r.invoice_no,
    invoiceIssuedOn: r.invoice_issued_on,
    issuedOn: r.issued_on,
    issuedAt: new Date(r.issued_at).toISOString(),
    issuedBy: r.issued_by_name,
    reason: r.reason,
    regime: r.regime,
    supplier: r.particulars.supplier,
    buyer: r.particulars.buyer,
    placeOfSupply: {
      state: r.particulars.placeOfSupply.state ?? '',
      code: r.particulars.placeOfSupply.code ?? '',
    },
    lines: lines
      .filter((l) => l.credit_note_id === r.id)
      .map((l) => ({
        invoiceLineId: l.invoice_line_id,
        lineNo: l.line_no,
        description: l.description,
        sac: l.sac,
        rateBp: l.rate_bp,
        ...money(l),
      })),
    totals: money(r),
    amountInWords: r.amount_in_words,
  }))
}

/** GET /api/platform/billing/credit-notes/:id */
export async function creditNoteView(tx: PlatformTx, creditNoteId: string): Promise<CreditNoteView> {
  const [note] = await creditNotesOf(tx, sql`c.id = ${creditNoteId}`)
  if (!note) throw new AppError('not_found', 'There is no such credit note.')
  return note
}

async function paymentsOf(tx: PlatformTx, invoiceId: string): Promise<InvoicePaymentView[]> {
  const { rows } = await tx.execute<{
    id: string
    amount_paise: string
    paid_on: string
    mode: InvoicePaymentMode
    reference: string
    note: string | null
    recorded_at: Date
    recorded_by_name: string | null
    reversal_reason: string | null
    reversed_at: Date | null
    reversed_by_name: string | null
  }>(sql`
    SELECT p.id, p.amount_paise, p.paid_on::text AS paid_on, p.mode, p.reference, p.note, p.recorded_at,
           (SELECT pu.name FROM platform_users pu WHERE pu.id = p.recorded_by) AS recorded_by_name,
           r.reason AS reversal_reason, r.reversed_at,
           (SELECT pu.name FROM platform_users pu WHERE pu.id = r.reversed_by) AS reversed_by_name
      FROM billing_payments p LEFT JOIN billing_payment_reversals r ON r.payment_id = p.id
     WHERE p.invoice_id = ${invoiceId}
     ORDER BY p.paid_on, p.recorded_at, p.id`)
  return rows.map((r) => ({
    id: r.id,
    amountPaise: Number(r.amount_paise),
    paidOn: r.paid_on,
    mode: r.mode,
    reference: r.reference,
    note: r.note,
    recordedAt: new Date(r.recorded_at).toISOString(),
    recordedBy: r.recorded_by_name,
    reversal:
      r.reversal_reason !== null && r.reversed_at
        ? {
            reason: r.reversal_reason,
            reversedAt: new Date(r.reversed_at).toISOString(),
            reversedBy: r.reversed_by_name,
          }
        : null,
  }))
}

async function noticesOf(tx: PlatformTx, invoiceId: string): Promise<InvoiceNoticeView[]> {
  const { rows } = await tx.execute<{
    id: string
    kind: 'invoice' | 'reminder'
    status: string
    live: boolean
    recipient_masked: string
    sent_at: Date
    sent_by_name: string | null
  }>(sql`
    SELECT n.id, n.kind, n.status, n.live, n.recipient_masked, n.sent_at,
           (SELECT pu.name FROM platform_users pu WHERE pu.id = n.sent_by) AS sent_by_name
      FROM billing_notices n WHERE n.invoice_id = ${invoiceId}
     ORDER BY n.sent_at DESC, n.id DESC`)
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    live: r.live,
    recipientMasked: r.recipient_masked,
    sentAt: new Date(r.sent_at).toISOString(),
    sentBy: r.sent_by_name,
  }))
}

/**
 * Why the school can't be suspended for this invoice. The order the prompt gives: reminders, a grace period, then
 * the owner's own decision to suspend. Nothing here ever suspends a school by itself.
 */
export function suspendBlockersOf(input: {
  balance: InvoiceSummary['balance']
  lifecycleState: string
  notices: readonly InvoiceNoticeView[]
  dueOn: string
}): string[] {
  const blockers: string[] = []
  if (input.lifecycleState !== 'live') {
    const label = isLifecycleState(input.lifecycleState) ? LIFECYCLE_LABEL[input.lifecycleState] : input.lifecycleState
    blockers.push(`The school is ${label}, not Live.`)
  }
  if (input.balance.outstandingPaise === 0) blockers.push('Nothing is outstanding on this invoice.')
  else if (!input.balance.graceOver) {
    blockers.push(`The grace period runs until the end of ${input.balance.graceEndsOn}.`)
  }
  // A reminder that went out after the due date, so the school was told it is overdue before anything is suspended.
  if (!remindersSinceDue(input.notices, input.dueOn).length) blockers.push('Send a reminder after the due date first.')
  return blockers
}

/** The reminders the gateway took after the due date. */
function remindersSinceDue(notices: readonly InvoiceNoticeView[], dueOn: string): InvoiceNoticeView[] {
  return notices.filter(
    (n) => n.kind === 'reminder' && n.status === 'delivered' && istDayOf(new Date(n.sentAt)) > dueOn,
  )
}

/**
 * Whether the reminders since the due date were only logged (no email provider is configured), so nothing reached
 * the school by email: the owner must then confirm having contacted the school before suspending it.
 */
export function needsContactConfirmed(notices: readonly InvoiceNoticeView[], dueOn: string): boolean {
  return !remindersSinceDue(notices, dueOn).some((n) => n.live)
}

/** GET /api/platform/billing/invoices/:id: the invoice as issued, and everything recorded against it since. */
export async function invoiceView(tx: PlatformTx, invoiceId: string, now: Date): Promise<InvoiceView> {
  const header = await invoiceHeader(tx, invoiceId)
  const summary = toSummary(header, istDayOf(now))
  const lines = await invoiceLines(tx, invoiceId)
  const notices = await noticesOf(tx, invoiceId)
  const document: InvoiceDocument = {
    schoolId: header.school_id,
    month: header.month,
    revision: header.revision,
    replacesInvoiceNo: header.particulars.replacesInvoiceNo,
    supplier: header.particulars.supplier,
    bank: header.particulars.bank,
    buyer: header.particulars.buyer,
    placeOfSupply: header.particulars.placeOfSupply,
    regime: header.regime,
    lines: lines.map(({ credited: _credited, ...line }) => line),
    totals: {
      taxablePaise: Number(header.taxable_paise),
      cgstPaise: Number(header.cgst_paise),
      sgstPaise: Number(header.sgst_paise),
      igstPaise: Number(header.igst_paise),
      totalPaise: Number(header.total_paise),
    },
    amountInWords: header.amount_in_words,
    paymentTermsDays: header.particulars.paymentTermsDays,
    graceDays: header.grace_days,
    notes: header.particulars.notes,
    trace: header.particulars.trace,
  }
  return {
    summary,
    document,
    issuedAt: new Date(header.issued_at).toISOString(),
    issuedBy: header.issued_by_name,
    creditedByLine: Object.fromEntries(lines.map((l) => [l.id!, l.credited])),
    payments: await paymentsOf(tx, invoiceId),
    creditNotes: await creditNotesOf(tx, sql`c.invoice_id = ${invoiceId}`),
    notices,
    school: {
      id: header.school_id,
      name: header.school_name,
      subdomain: header.subdomain,
      lifecycleState: header.lifecycle_state,
      billingEmail: header.billing_email,
    },
    suspendBlockers: suspendBlockersOf({
      balance: summary.balance,
      lifecycleState: header.lifecycle_state,
      notices,
      dueOn: header.due_on,
    }),
    suspendNeedsContactConfirmed: needsContactConfirmed(notices, header.due_on),
    paymentsFrom: header.payments_from,
  }
}
