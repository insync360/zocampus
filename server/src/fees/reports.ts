// Fee reports (Prompt 20; PRD FEE-9): the dashboards' summary, collections by day, mode, class and head, concessions,
// cancelled receipts, cheques and refunds. Every function takes a SchoolScope.
//
// Receipts are the counter's and, since Prompt 19, online payments' (the same fee_receipts, through the one
// postPayment): both are counted, under the mode the money came by (UPI, card, net banking for online).
//
// Collections count the receipts that stand (issued, not cancelled), exactly as day-end does (shared/fee-counter.ts
// dayTotals), so a day in a report is that day's day-end total. A receipt's money by head comes from the receipt's own
// ledger entries (one per due it paid when it was taken): a part that paid a term is split over the account's heads,
// late fees, a balance brought forward and an advance are heads of their own, and an extra charge is reported under its
// own name, "Hostel fee" (shared/fee-reports.ts headSplit).
// Dues are never read here: they come from the ledger readings in ./defaulters.ts.
//
// Receipts are read a page at a time (keyed on the day and the receipt's number), never the whole range in one query.
import { sql } from 'drizzle-orm'
import { accountHeads, type FeeFrequency, type FeeHeadCategory } from '@shared/fee-ledger'
import type { ApiFeeStudent } from '@shared/fee-concessions'
import {
  collectionAccumulator,
  headSplit,
  partKindOf,
  REPORT_LIMITS,
  type ApiCancelledReceiptsReport,
  type ApiCheque,
  type ApiChequeReport,
  type ApiCollectionReport,
  type ApiConcessionReport,
  type ApiFeeSummary,
  type ApiRefundReport,
  type CollectedReceipt,
  type ReportRange,
} from '@shared/fee-reports'
import type { PaymentMode } from '@shared/types/fees'
import type { SchoolScope } from '../db/school-scope'
import { addDays } from '@shared/fee-adjustments'
import { schoolDues } from './readings'
import type { FeeYear } from './setup'

/** Rows a report answers with (its export has them all). */
export const REPORT_ROWS = 1_000

/** A receipt as the reports and exports read it. */
export interface ReceiptFact extends CollectedReceipt {
  id: string
  receiptNo: string
  financialYear: string
  seq: number
  reference: string | null
  bank: string | null
  /** counter, or online (Prompt 19: paid by a parent through the school's gateway; its reference is the gateway's payment id). */
  channel: 'counter' | 'online'
  /** Who took it at the counter; "Online payment" for a payment the gateway confirmed. */
  collectedByName: string
  /** What it paid, as issued: "Term 2, Term 3 (part)". */
  head: string
  student: ApiFeeStudent
  cancellation: { reason: string; on: string; byName: string } | null
  /** The day its counter day was closed, if it has been. */
  dayClosedOn: string | null
}

export interface ReceiptCursor {
  issuedOn: string
  financialYear: string
  seq: number
}

type HeadRow = { name: string; category: FeeHeadCategory; amountPaise: number; frequency: FeeFrequency }

/** The heads of these structure versions (a page of receipts names a handful). */
async function structureHeads({ tx }: SchoolScope, structureIds: readonly string[]): Promise<Map<string, HeadRow[]>> {
  const ids = [...new Set(structureIds)]
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<{
    structure_id: string
    name: string
    category: FeeHeadCategory
    amount_paise: string
    frequency: FeeFrequency
  }>(sql`
    SELECT structure_id, name, category, amount_paise, frequency FROM fee_heads
     WHERE structure_id = ANY(${sql.param(ids)}::uuid[]) ORDER BY structure_id, position`)
  const out = new Map<string, HeadRow[]>()
  for (const r of rows) {
    const list = out.get(r.structure_id) ?? []
    list.push({ name: r.name, category: r.category, amountPaise: Number(r.amount_paise), frequency: r.frequency })
    out.set(r.structure_id, list)
  }
  return out
}

/** The part of a payment entry's description the counter wrote as the receipt's line ("Term 3 (part)"). */
const lineOf = (description: string) => description.split(' · receipt ')[0]!

/**
 * A page of the receipts issued in a range, oldest first, after a cursor: each with its student, its cancellation and
 * its money by head. `where` narrows them further (cheques only).
 */
export async function receiptPage(
  scope: SchoolScope,
  range: ReportRange,
  after: ReceiptCursor | null,
  limit: number,
  where = sql`TRUE`,
  /** Oldest first (the exports), or newest first (the cheque register). */
  order: 'asc' | 'desc' = 'asc',
): Promise<ReceiptFact[]> {
  const { rows } = await scope.tx.execute<{
    id: string
    receipt_no: string
    financial_year: string
    seq: string
    issued_on: string
    amount_paise: string
    mode: PaymentMode
    reference: string | null
    bank: string | null
    channel: 'counter' | 'online'
    collected_by_name: string
    head: string
    student_id: string
    first_name: string
    last_name: string | null
    admission_no: string
    structure_id: string
    transport_paise: string | null
    class_name: string | null
    section_name: string | null
    roll_no: number | null
    cancel_reason: string | null
    cancelled_on: string | null
    cancelled_by_name: string | null
    day_closed_on: string | null
    cancelled_after_close: boolean
    parts: { description: string; amount: number | string; instalment: string | null; charge: string | null }[]
  }>(sql`
    SELECT r.id, r.receipt_no, r.financial_year, r.seq, r.issued_on::text AS issued_on, p.amount_paise, p.mode,
           p.reference, p.bank, p.channel, p.collected_by_name, r.head,
           s.id AS student_id, s.first_name, s.last_name, s.admission_no, a.structure_id, a.transport_paise,
           e.class_name, e.section_name, e.roll_no,
           x.reason AS cancel_reason, x.cancelled_on::text AS cancelled_on, x.cancelled_by_name,
           (SELECT d.closed_on::text FROM day_closings d WHERE d.closed_on = r.issued_on) AS day_closed_on,
           coalesce(x.cancelled_at > (SELECT d.closed_at FROM day_closings d WHERE d.closed_on = r.issued_on), false)
             AS cancelled_after_close,
           (SELECT coalesce(json_agg(json_build_object('description', le.description, 'amount', -le.amount_paise,
                                                       'instalment', i.name, 'charge', le.charge_name)
                                     ORDER BY le.entry_no), '[]'::json)
              FROM ledger_entries le LEFT JOIN instalments i ON i.id = le.instalment_id
             WHERE le.payment_id = p.id AND le.account_id = p.account_id AND le.entry_type = 'payment') AS parts
      FROM fee_receipts r
      JOIN fee_payments p ON p.id = r.payment_id
      JOIN fee_accounts a ON a.id = p.account_id
      JOIN students s ON s.id = a.student_id
      LEFT JOIN fee_receipt_cancellations x ON x.receipt_id = r.id
      LEFT JOIN LATERAL (
        SELECT c.name AS class_name, sec.name AS section_name, en.roll_no
          FROM enrolments en JOIN sections sec ON sec.id = en.section_id JOIN classes c ON c.id = sec.class_id
         WHERE en.student_id = s.id AND en.academic_year_id = a.academic_year_id
         ORDER BY (en.status = 'active') DESC, en.starts_on DESC LIMIT 1
      ) e ON true
     WHERE r.issued_on BETWEEN ${range.from}::date AND ${range.to}::date AND ${where}
       ${
         after
           ? sql`AND (r.issued_on, r.financial_year, r.seq) ${order === 'asc' ? sql`>` : sql`<`} (${after.issuedOn}::date, ${after.financialYear}, ${after.seq}::bigint)`
           : sql``
       }
     ORDER BY ${order === 'asc' ? sql`r.issued_on, r.financial_year, r.seq` : sql`r.issued_on DESC, r.financial_year DESC, r.seq DESC`}
     LIMIT ${limit}`)
  const heads = await structureHeads(
    scope,
    rows.map((r) => r.structure_id),
  )
  return rows.map((r): ReceiptFact => {
    const amountPaise = Number(r.amount_paise)
    const parts = r.parts.map((p) => ({
      kind: partKindOf(lineOf(p.description), p.instalment, p.charge),
      amountPaise: Number(p.amount),
      ...(p.charge ? { name: p.charge } : {}),
    }))
    if (parts.reduce((sum, p) => sum + p.amountPaise, 0) !== amountPaise) {
      throw new Error(`receipt ${r.receipt_no}: its ledger entries don’t add up to the payment`)
    }
    const transport = r.transport_paise === null ? null : Number(r.transport_paise)
    const sectionLabel = r.class_name && r.section_name ? `${r.class_name}-${r.section_name}` : null
    return {
      id: r.id,
      receiptNo: r.receipt_no,
      financialYear: r.financial_year,
      seq: Number(r.seq),
      issuedOn: r.issued_on,
      amountPaise,
      mode: r.mode,
      reference: r.reference,
      bank: r.bank,
      channel: r.channel,
      collectedByName: r.collected_by_name,
      head: r.head,
      cancelled: r.cancel_reason !== null,
      cancellation:
        r.cancel_reason === null
          ? null
          : { reason: r.cancel_reason, on: r.cancelled_on!, byName: r.cancelled_by_name ?? '' },
      dayClosedOn: r.day_closed_on,
      cancelledAfterClose: r.cancelled_after_close,
      sectionLabel,
      className: r.class_name,
      student: {
        id: r.student_id,
        name: [r.first_name, r.last_name].filter(Boolean).join(' '),
        admissionNo: r.admission_no,
        sectionLabel,
        rollNo: r.roll_no,
      },
      heads: headSplit(parts, accountHeads(heads.get(r.structure_id) ?? [], transport)),
    }
  })
}

export const cursorOf = (r: ReceiptFact): ReceiptCursor => ({
  issuedOn: r.issuedOn,
  financialYear: r.financialYear,
  seq: r.seq,
})

/** How many receipts were issued in a range (cancelled ones included). */
export async function receiptCount({ tx }: SchoolScope, range: ReportRange, where = sql`TRUE`): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id
     WHERE r.issued_on BETWEEN ${range.from}::date AND ${range.to}::date AND ${where}`)
  return rows[0]?.n ?? 0
}

/** Refunds approved in a range, in all. */
async function refundedIn({ tx }: SchoolScope, range: ReportRange): Promise<number> {
  const { rows } = await tx.execute<{ paise: string }>(sql`
    SELECT coalesce(sum(f.amount_paise), 0) AS paise
      FROM fee_refunds f JOIN fee_refund_decisions d ON d.refund_id = f.id AND d.decision = 'approved'
     WHERE d.decided_on BETWEEN ${range.from}::date AND ${range.to}::date`)
  return Number(rows[0]?.paise ?? 0)
}

/** Collections in a range by day, mode, class, section and head (see the header). */
export async function collectionReport(scope: SchoolScope, range: ReportRange): Promise<ApiCollectionReport> {
  // Each page is added up and dropped: only the totals are kept.
  const totals = collectionAccumulator()
  let after: ReceiptCursor | null = null
  for (;;) {
    const page = await receiptPage(scope, range, after, REPORT_LIMITS.exportPage)
    totals.add(page)
    if (page.length < REPORT_LIMITS.exportPage) break
    after = cursorOf(page[page.length - 1]!)
  }
  return { ...range, ...totals.totals(), refundedPaise: await refundedIn(scope, range) }
}

/** The dashboards' fee tiles and the daily series (see ApiFeeSummary). */
export async function feeSummary(scope: SchoolScope, year: FeeYear, today: string): Promise<Required<ApiFeeSummary>> {
  const seriesFrom = addDays(today, -59)
  const from = year.startsOn < seriesFrom ? year.startsOn : seriesFrom
  const { rows } = await scope.tx.execute<{ day: string; n: number; paise: string }>(sql`
    SELECT r.issued_on::text AS day, count(*)::int AS n, sum(p.amount_paise) AS paise
      FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id
     WHERE r.issued_on BETWEEN ${from}::date AND ${today}::date
       AND NOT EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id)
     GROUP BY r.issued_on ORDER BY r.issued_on`)
  const byDay = new Map(rows.map((r) => [r.day, { amountPaise: Number(r.paise), count: r.n }]))
  const month = today.slice(0, 7)
  let monthPaise = 0
  let yearPaise = 0
  const monthly = new Map<string, { amountPaise: number; count: number }>()
  for (const [day, d] of byDay) {
    if (day.startsWith(month)) monthPaise += d.amountPaise
    if (day < year.startsOn) continue
    yearPaise += d.amountPaise
    const was = monthly.get(day.slice(0, 7)) ?? { amountPaise: 0, count: 0 }
    was.amountPaise += d.amountPaise
    was.count += d.count
    monthly.set(day.slice(0, 7), was)
  }
  const daily = Array.from({ length: 60 }, (_, i) => {
    const date = addDays(seriesFrom, i)
    return { date, amountPaise: byDay.get(date)?.amountPaise ?? 0, count: byDay.get(date)?.count ?? 0 }
  })
  const dues = await schoolDues(scope, year.id, today)
  let outstanding = 0
  let outstandingStudents = 0
  let due = 0
  let dueStudents = 0
  let billed = 0
  let paidOfBilled = 0
  for (const r of dues.rows) {
    outstanding += r.dues.overduePaise
    if (r.dues.overduePaise > 0) outstandingStudents++
    due += r.dues.duePaise
    if (r.dues.duePaise > 0) dueStudents++
    billed += r.dues.billedSoFarPaise
    paidOfBilled += r.dues.paidOfBilledPaise
  }
  return {
    today,
    yearLabel: year.label,
    collectedTodayPaise: byDay.get(today)?.amountPaise ?? 0,
    receiptsToday: byDay.get(today)?.count ?? 0,
    collectedThisMonthPaise: monthPaise,
    collectedThisYearPaise: yearPaise,
    outstandingPaise: outstanding,
    outstandingStudents,
    duePaise: due,
    dueStudents,
    collectionRate: billed > 0 ? paidOfBilled / billed : null,
    daily,
    monthly: [...monthly].map(([m, v]) => ({ month: m, ...v })).sort((a, b) => a.month.localeCompare(b.month)),
  }
}

type StudentColumns = {
  student_id: string
  first_name: string
  last_name: string | null
  admission_no: string
  class_name: string | null
  section_name: string | null
  roll_no: number | null
}

/** The student columns every row report selects (aliases: s students, a fee_accounts). */
const STUDENT_COLUMNS = sql`s.id AS student_id, s.first_name, s.last_name, s.admission_no, e.class_name, e.section_name,
  e.roll_no`
const STUDENT_SECTION = sql`
  LEFT JOIN LATERAL (
    SELECT c.name AS class_name, sec.name AS section_name, en.roll_no
      FROM enrolments en JOIN sections sec ON sec.id = en.section_id JOIN classes c ON c.id = sec.class_id
     WHERE en.student_id = s.id AND en.academic_year_id = a.academic_year_id
     ORDER BY (en.status = 'active') DESC, en.starts_on DESC LIMIT 1
  ) e ON true`

const studentOf = (r: StudentColumns): ApiFeeStudent => ({
  id: r.student_id,
  name: [r.first_name, r.last_name].filter(Boolean).join(' '),
  admissionNo: r.admission_no,
  sectionLabel: r.class_name && r.section_name ? `${r.class_name}-${r.section_name}` : null,
  rollNo: r.roll_no,
})

/**
 * Concessions that stand (not reversed), entered in the range, newest first: an account's concession under one rule on
 * one day is one row (its instalments' shares added up). `offset`/`limit` page it for the export.
 */
export async function concessionRows({ tx }: SchoolScope, range: ReportRange, page: { offset: number; limit: number }) {
  const { rows } = await tx.execute<StudentColumns & { rule: string | null; paise: string; on: string }>(sql`
    SELECT ${STUDENT_COLUMNS}, x.rule, x.paise, x.on
      FROM (
        SELECT le.account_id, coalesce(cr.name, 'Concession') AS rule, le.effective_on::text AS on,
               sum(-le.amount_paise) AS paise
          FROM ledger_entries le
          LEFT JOIN concession_rules cr ON cr.id = le.concession_rule_id
         WHERE le.entry_type = 'concession'
           AND le.effective_on BETWEEN ${range.from}::date AND ${range.to}::date
           AND NOT EXISTS (SELECT 1 FROM ledger_entries rv WHERE rv.reverses_entry_id = le.id)
         GROUP BY le.account_id, coalesce(cr.name, 'Concession'), le.effective_on
      ) x
      JOIN fee_accounts a ON a.id = x.account_id
      JOIN students s ON s.id = a.student_id
      ${STUDENT_SECTION}
     ORDER BY x.on DESC, s.admission_no, x.rule
     LIMIT ${page.limit} OFFSET ${page.offset}`)
  return rows.map((r) => ({
    student: studentOf(r),
    rule: r.rule ?? 'Concession',
    amountPaise: Number(r.paise),
    on: r.on,
  }))
}

export async function concessionReport(scope: SchoolScope, range: ReportRange): Promise<ApiConcessionReport> {
  const rows = await concessionRows(scope, range, { offset: 0, limit: REPORT_ROWS + 1 })
  const { rows: byRule } = await scope.tx.execute<{ rule: string; n: number; paise: string }>(sql`
    SELECT coalesce(cr.name, 'Concession') AS rule, count(DISTINCT le.account_id)::int AS n,
           sum(-le.amount_paise) AS paise
      FROM ledger_entries le LEFT JOIN concession_rules cr ON cr.id = le.concession_rule_id
     WHERE le.entry_type = 'concession'
       AND le.effective_on BETWEEN ${range.from}::date AND ${range.to}::date
       AND NOT EXISTS (SELECT 1 FROM ledger_entries rv WHERE rv.reverses_entry_id = le.id)
     GROUP BY 1 ORDER BY 3 DESC, 1`)
  const slices = byRule.map((r) => ({ key: r.rule, count: r.n, amountPaise: Number(r.paise) }))
  return {
    ...range,
    rows: rows.slice(0, REPORT_ROWS),
    byRule: slices,
    totalPaise: slices.reduce((s, r) => s + r.amountPaise, 0),
    truncated: rows.length > REPORT_ROWS,
  }
}

/** Receipts cancelled in the range, newest cancellation first. */
export async function cancelledRows({ tx }: SchoolScope, range: ReportRange, page: { offset: number; limit: number }) {
  const { rows } = await tx.execute<
    StudentColumns & {
      id: string
      receipt_no: string
      issued_on: string
      cancelled_on: string
      amount_paise: string
      mode: PaymentMode
      reason: string
      cancelled_by_name: string
    }
  >(sql`
    SELECT r.id, r.receipt_no, r.issued_on::text AS issued_on, x.cancelled_on::text AS cancelled_on, p.amount_paise,
           p.mode, x.reason, x.cancelled_by_name, ${STUDENT_COLUMNS}
      FROM fee_receipt_cancellations x
      JOIN fee_receipts r ON r.id = x.receipt_id
      JOIN fee_payments p ON p.id = r.payment_id
      JOIN fee_accounts a ON a.id = p.account_id
      JOIN students s ON s.id = a.student_id
      ${STUDENT_SECTION}
     WHERE x.cancelled_on BETWEEN ${range.from}::date AND ${range.to}::date
     ORDER BY x.cancelled_at DESC, r.id
     LIMIT ${page.limit} OFFSET ${page.offset}`)
  return rows.map((r) => ({
    id: r.id,
    receiptNo: r.receipt_no,
    issuedOn: r.issued_on,
    cancelledOn: r.cancelled_on,
    student: studentOf(r),
    amountPaise: Number(r.amount_paise),
    mode: r.mode,
    reason: r.reason,
    cancelledByName: r.cancelled_by_name,
  }))
}

export async function cancelledReport(scope: SchoolScope, range: ReportRange): Promise<ApiCancelledReceiptsReport> {
  const rows = await cancelledRows(scope, range, { offset: 0, limit: REPORT_ROWS + 1 })
  const { rows: total } = await scope.tx.execute<{ paise: string }>(sql`
    SELECT coalesce(sum(p.amount_paise), 0) AS paise
      FROM fee_receipt_cancellations x JOIN fee_receipts r ON r.id = x.receipt_id
      JOIN fee_payments p ON p.id = r.payment_id
     WHERE x.cancelled_on BETWEEN ${range.from}::date AND ${range.to}::date`)
  return {
    ...range,
    rows: rows.slice(0, REPORT_ROWS),
    totalPaise: Number(total[0]?.paise ?? 0),
    truncated: rows.length > REPORT_ROWS,
  }
}

/** Cheques and DDs only (receiptPage's `where`). */
export const CHEQUES_ONLY = sql`p.mode IN ('cheque', 'dd')`

/** A cheque or DD receipt as the register lists it. */
export function chequeOf(r: ReceiptFact): ApiCheque {
  return {
    id: r.id,
    receiptNo: r.receiptNo,
    kind: r.mode === 'dd' ? 'dd' : 'cheque',
    number: r.reference ?? '',
    bank: r.bank ?? '',
    student: r.student,
    amountPaise: r.amountPaise,
    receivedOn: r.issuedOn,
    // A cancelled cheque receipt is a bounce (or a mistake undone): either way it never became money.
    status: r.cancelled ? 'bounced' : r.dayClosedOn ? 'in_clearing' : 'received',
    closedOn: r.dayClosedOn,
    note: r.cancellation?.reason ?? null,
  }
}

/** Cheques and DDs received in the range, newest first. */
export async function chequeReport(scope: SchoolScope, range: ReportRange): Promise<ApiChequeReport> {
  // Newest first, so a register longer than the report holds keeps the latest cheques (the ones still in play).
  const out: ApiCheque[] = []
  let before: ReceiptCursor | null = null
  for (;;) {
    const page = await receiptPage(scope, range, before, REPORT_LIMITS.exportPage, CHEQUES_ONLY, 'desc')
    out.push(...page.map(chequeOf))
    if (page.length < REPORT_LIMITS.exportPage || out.length > REPORT_ROWS) break
    before = cursorOf(page[page.length - 1]!)
  }
  return { ...range, rows: out.slice(0, REPORT_ROWS), truncated: out.length > REPORT_ROWS }
}

/** Refunds approved in the range, newest first. */
export async function refundRows({ tx }: SchoolScope, range: ReportRange, page: { offset: number; limit: number }) {
  const { rows } = await tx.execute<
    StudentColumns & {
      id: string
      receipt_no: string
      amount_paise: string
      mode: PaymentMode
      approved_on: string
      reason: string
    }
  >(sql`
    SELECT f.id, r.receipt_no, f.amount_paise, f.mode, d.decided_on::text AS approved_on, f.reason, ${STUDENT_COLUMNS}
      FROM fee_refunds f
      JOIN fee_refund_decisions d ON d.refund_id = f.id AND d.decision = 'approved'
      JOIN fee_receipts r ON r.id = f.receipt_id
      JOIN fee_accounts a ON a.id = f.account_id
      JOIN students s ON s.id = a.student_id
      ${STUDENT_SECTION}
     WHERE d.decided_on BETWEEN ${range.from}::date AND ${range.to}::date
     ORDER BY d.decided_at DESC, f.id
     LIMIT ${page.limit} OFFSET ${page.offset}`)
  return rows.map((r) => ({
    id: r.id,
    receiptNo: r.receipt_no,
    student: studentOf(r),
    amountPaise: Number(r.amount_paise),
    mode: r.mode,
    approvedOn: r.approved_on,
    reason: r.reason,
  }))
}

export async function refundReport(scope: SchoolScope, range: ReportRange): Promise<ApiRefundReport> {
  const rows = await refundRows(scope, range, { offset: 0, limit: REPORT_ROWS + 1 })
  return {
    ...range,
    rows: rows.slice(0, REPORT_ROWS),
    totalPaise: await refundedIn(scope, range),
    truncated: rows.length > REPORT_ROWS,
  }
}
