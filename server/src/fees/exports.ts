// Fee exports (Prompt 20; PRD FEE-9): each report as a CSV file, and the receipts as Tally XML. An export is planned
// first (how many rows it has; refused when over REPORT_LIMITS.exportMaxRows, so nothing is ever cut short silently),
// audited by the route, then written a page at a time: each page is read in its own short transaction and handed to
// the response before the next is read, so no export holds a range's rows in memory or a connection for its length.
//
// The dues exports (defaulters, outstanding, dues by student) are the ledger readings of ./defaulters.ts, made once
// for the export (a few numbers per account), then written out in pages.
//
// CSV: UTF-8 with a byte-order mark (Excel then reads names in Indian scripts), CRLF lines, amounts as plain rupees
// with two decimals (no ₹, no commas), text cells guarded against spreadsheet formulas (shared/fee-reports.ts csvCell).
import { sql } from 'drizzle-orm'
import {
  ADVANCE_HEAD,
  AGEING_BUCKETS,
  AGEING_LABEL,
  BROUGHT_FORWARD_HEAD,
  csvRow,
  exportFileName,
  LATE_FEE_HEAD,
  OTHER_DUES_HEAD,
  paiseToDecimal,
  REPORT_LIMITS,
  REPORT_MODES,
  type Ageing,
  type ExportKind,
  type ReportRange,
} from '@shared/fee-reports'
import type { PaymentMode } from '@shared/types/fees'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import {
  defaulterRows,
  firstGuardians,
  lastReminders,
  outstandingReport,
  type DefaulterFilter,
  type DefaulterRow,
} from './defaulters'
import { accountStudents, schoolDues } from './readings'
import {
  cancelledRows,
  CHEQUES_ONLY,
  chequeOf,
  collectionReport,
  concessionRows,
  cursorOf,
  receiptCount,
  receiptPage,
  refundRows,
  type ReceiptCursor,
  type ReceiptFact,
} from './reports'
import type { FeeYear } from './setup'
import { TALLY_BANK_LEDGER, TALLY_FOOTER, tallyHeadLedger, tallyHeader, tallyLedger, tallyVoucher } from './tally'

/** Runs one short transaction in the export's school. */
export type Transaction = <T>(fn: (scope: SchoolScope) => Promise<T>) => Promise<T>

export interface ExportInput {
  kind: ExportKind
  /** Ranged kinds only. */
  range: ReportRange | null
  filter: DefaulterFilter
  year: FeeYear
  today: string
  /** The caller may see guardian phone numbers (the guardian_phones field rule). */
  showPhones: boolean
}

export interface ExportPlan {
  fileName: string
  contentType: string
  /** Data rows (receipts, accounts …), for the audit entry. */
  rows: number
  body: AsyncGenerator<string>
}

const BOM = '﻿'
const PAGE = REPORT_LIMITS.exportPage

const MODE_LABEL: Record<PaymentMode, string> = {
  cash: 'Cash',
  cheque: 'Cheque',
  dd: 'DD',
  upi: 'UPI',
  card: 'Card',
  netbanking: 'Net banking',
}

const money = paiseToDecimal
const ageingCells = (a: Ageing) => AGEING_BUCKETS.map((b) => money(a[b]))
const AGEING_HEADERS = AGEING_BUCKETS.map((b) => `Overdue ${AGEING_LABEL[b]}`)

function tooMany(rows: number): never {
  throw new AppError(
    'bad_request',
    `That is ${rows.toLocaleString('en-IN')} rows, more than one export holds (${REPORT_LIMITS.exportMaxRows.toLocaleString('en-IN')}). Choose a shorter period.`,
  )
}

/** Pages of receipts, each read in its own transaction. */
async function* receiptPages(
  run: Transaction,
  range: ReportRange,
  where?: ReturnType<typeof sql>,
): AsyncGenerator<ReceiptFact[]> {
  let after: ReceiptCursor | null = null
  for (;;) {
    const cursor: ReceiptCursor | null = after
    const page: ReceiptFact[] = await run((scope) => receiptPage(scope, range, cursor, PAGE, where))
    if (page.length) yield page
    if (page.length < PAGE) return
    after = cursorOf(page[page.length - 1]!)
  }
}

/** Pages of an offset-paged row report, each read in its own transaction. */
async function* offsetPages<T>(
  run: Transaction,
  read: (scope: SchoolScope, page: { offset: number; limit: number }) => Promise<T[]>,
): AsyncGenerator<T[]> {
  for (let offset = 0; ; offset += PAGE) {
    const page = await run((scope) => read(scope, { offset, limit: PAGE }))
    if (page.length) yield page
    if (page.length < PAGE) return
  }
}

async function countOf(run: Transaction, query: ReturnType<typeof sql>): Promise<number> {
  return run(async ({ tx }) => (await tx.execute<{ n: number }>(query)).rows[0]?.n ?? 0)
}

const studentCells = (s: { name: string; admissionNo: string; sectionLabel: string | null }) => [
  s.name,
  s.admissionNo,
  s.sectionLabel ?? '',
]

async function* receiptsCsv(run: Transaction, range: ReportRange): AsyncGenerator<string> {
  yield BOM +
    csvRow([
      'Receipt no',
      'Date',
      'Student',
      'Admission no',
      'Class',
      'Mode',
      'Channel',
      'Reference',
      'Bank',
      'Amount',
      'Paid towards',
      'Status',
      'Cancelled on',
      'Reason',
      'Collected by',
    ])
  let total = 0
  let count = 0
  for await (const page of receiptPages(run, range)) {
    let out = ''
    for (const r of page) {
      if (!r.cancelled) {
        total += r.amountPaise
        count++
      }
      out += csvRow([
        r.receiptNo,
        r.issuedOn,
        ...studentCells(r.student),
        MODE_LABEL[r.mode],
        r.channel === 'online' ? 'Online' : 'Counter',
        r.reference,
        r.bank,
        money(r.amountPaise),
        r.head,
        r.cancelled ? 'Cancelled' : 'Issued',
        r.cancellation?.on,
        r.cancellation?.reason,
        r.collectedByName,
      ])
    }
    yield out
  }
  yield csvRow([`Total of ${count} receipts that stand`, '', '', '', '', '', '', '', '', money(total)])
}

async function* chequesCsv(run: Transaction, range: ReportRange): AsyncGenerator<string> {
  yield BOM +
    csvRow([
      'Cheque / DD no',
      'Kind',
      'Bank',
      'Receipt no',
      'Received',
      'Student',
      'Admission no',
      'Class',
      'Amount',
      'Status',
      'Note',
    ])
  const status = { received: 'To deposit', in_clearing: 'In clearing', bounced: 'Bounced' } as const
  for await (const page of receiptPages(run, range, CHEQUES_ONLY)) {
    yield page
      .map(chequeOf)
      .map((c) =>
        csvRow([
          c.number,
          c.kind === 'dd' ? 'Demand draft' : 'Cheque',
          c.bank,
          c.receiptNo,
          c.receivedOn,
          ...studentCells(c.student),
          money(c.amountPaise),
          status[c.status],
          c.note,
        ]),
      )
      .join('')
  }
}

async function* tallyXml(run: Transaction, range: ReportRange): AsyncGenerator<string> {
  const { school, heads } = await run(async ({ tx, schoolId }) => {
    const { rows } = await tx.execute<{ name: string }>(sql`SELECT name FROM schools WHERE id = ${schoolId}`)
    const { rows: names } = await tx.execute<{ name: string }>(sql`SELECT DISTINCT name FROM fee_heads ORDER BY name`)
    return { school: rows[0]?.name ?? 'School', heads: names.map((h) => h.name) }
  })
  // Every ledger a voucher may name, first: the bank, each fee head (a bus user's "Transport" when the class's
  // structure has none), and the heads for money that isn't a term's fee.
  const income = [...new Set([...heads, 'Transport', LATE_FEE_HEAD, BROUGHT_FORWARD_HEAD, OTHER_DUES_HEAD])]
  yield tallyHeader(school) +
    tallyLedger(TALLY_BANK_LEDGER, 'Bank Accounts') +
    income.map((h) => tallyLedger(tallyHeadLedger(h), 'Direct Incomes')).join('') +
    // An advance is money held for the family, not income yet.
    tallyLedger(tallyHeadLedger(ADVANCE_HEAD), 'Current Liabilities')
  for await (const page of receiptPages(run, range)) {
    yield page
      .filter((r) => !r.cancelled)
      .map(tallyVoucher)
      .join('')
  }
  yield TALLY_FOOTER
}

const duesHeader = ['Due', 'Overdue', 'Credit held', 'Balance', 'Overdue since', 'Days overdue', ...AGEING_HEADERS]
const duesCells = (r: DefaulterRow['dues']) => [
  money(r.duePaise),
  money(r.overduePaise),
  money(r.creditPaise),
  money(r.balancePaise),
  r.since ?? '',
  r.daysOverdue || '',
  ...ageingCells(r.ageing),
]

/** Plans an export (see the header). Throws 400 when it would be longer than one export holds. */
export async function planExport(run: Transaction, input: ExportInput): Promise<ExportPlan> {
  const { kind, range, year, today } = input
  const csv = (rows: number, body: AsyncGenerator<string>): ExportPlan => {
    if (rows > REPORT_LIMITS.exportMaxRows) tooMany(rows)
    return { fileName: exportFileName(kind, range, today), contentType: 'text/csv; charset=utf-8', rows, body }
  }
  switch (kind) {
    case 'receipts':
      return csv(await run((s) => receiptCount(s, range!)), receiptsCsv(run, range!))
    case 'cheques':
      return csv(await run((s) => receiptCount(s, range!, CHEQUES_ONLY)), chequesCsv(run, range!))
    case 'tally': {
      const rows = await run((s) => receiptCount(s, range!))
      if (rows > REPORT_LIMITS.exportMaxRows) tooMany(rows)
      return {
        fileName: exportFileName(kind, range, today),
        contentType: 'application/xml; charset=utf-8',
        rows,
        body: tallyXml(run, range!),
      }
    }
    case 'collections_by_day': {
      // A handful of numbers per day: the report itself, in one read.
      const report = await run((s) => collectionReport(s, range!))
      return csv(
        report.days.length,
        (async function* () {
          // The receipts that stand, and beside them what was cancelled of the day. A day closed at the counter keeps
          // its frozen total: Total + "Cancelled after day-end" (a cheque that bounced after the close).
          yield BOM +
            csvRow([
              'Date',
              'Receipts',
              ...REPORT_MODES.map((m) => MODE_LABEL[m]),
              'Total',
              'Cancelled receipts',
              'Cancelled amount',
              'Cancelled after day-end',
            ])
          yield report.days
            .map((d) =>
              csvRow([
                d.date,
                d.count,
                ...REPORT_MODES.map((m) => money(d.byMode[m])),
                money(d.totalPaise),
                d.cancelledCount,
                money(d.cancelledPaise),
                money(d.cancelledAfterClosePaise),
              ]),
            )
            .join('')
          const sum = (m: PaymentMode) => report.days.reduce((s, d) => s + d.byMode[m], 0)
          yield csvRow([
            'Total',
            report.count,
            ...REPORT_MODES.map((m) => money(sum(m))),
            money(report.totalPaise),
            report.cancelledCount,
            money(report.cancelledPaise),
            money(report.days.reduce((s, d) => s + d.cancelledAfterClosePaise, 0)),
          ])
        })(),
      )
    }
    case 'concessions':
      return csv(
        await countOf(
          run,
          sql`SELECT count(*)::int AS n FROM (
                SELECT 1 FROM ledger_entries le LEFT JOIN concession_rules cr ON cr.id = le.concession_rule_id
                 WHERE le.entry_type = 'concession'
                   AND le.effective_on BETWEEN ${range!.from}::date AND ${range!.to}::date
                   AND NOT EXISTS (SELECT 1 FROM ledger_entries rv WHERE rv.reverses_entry_id = le.id)
                 GROUP BY le.account_id, coalesce(cr.name, 'Concession'), le.effective_on) x`,
        ),
        (async function* () {
          yield BOM + csvRow(['Date', 'Student', 'Admission no', 'Class', 'Concession', 'Amount'])
          let total = 0
          for await (const page of offsetPages(run, (s, p) => concessionRows(s, range!, p))) {
            total += page.reduce((s, r) => s + r.amountPaise, 0)
            yield page.map((r) => csvRow([r.on, ...studentCells(r.student), r.rule, money(r.amountPaise)])).join('')
          }
          yield csvRow(['Total', '', '', '', '', money(total)])
        })(),
      )
    case 'cancelled_receipts':
      return csv(
        await countOf(
          run,
          sql`SELECT count(*)::int AS n FROM fee_receipt_cancellations x
               WHERE x.cancelled_on BETWEEN ${range!.from}::date AND ${range!.to}::date`,
        ),
        (async function* () {
          yield BOM +
            csvRow([
              'Receipt no',
              'Issued on',
              'Cancelled on',
              'Student',
              'Admission no',
              'Class',
              'Mode',
              'Amount',
              'Reason',
              'Cancelled by',
            ])
          for await (const page of offsetPages(run, (s, p) => cancelledRows(s, range!, p))) {
            yield page
              .map((r) =>
                csvRow([
                  r.receiptNo,
                  r.issuedOn,
                  r.cancelledOn,
                  ...studentCells(r.student),
                  MODE_LABEL[r.mode],
                  money(r.amountPaise),
                  r.reason,
                  r.cancelledByName,
                ]),
              )
              .join('')
          }
        })(),
      )
    case 'refunds':
      return csv(
        await countOf(
          run,
          sql`SELECT count(*)::int AS n FROM fee_refund_decisions d
               WHERE d.decision = 'approved' AND d.decided_on BETWEEN ${range!.from}::date AND ${range!.to}::date`,
        ),
        (async function* () {
          yield BOM +
            csvRow(['Approved on', 'Receipt no', 'Student', 'Admission no', 'Class', 'Mode', 'Amount', 'Reason'])
          let total = 0
          for await (const page of offsetPages(run, (s, p) => refundRows(s, range!, p))) {
            total += page.reduce((s, r) => s + r.amountPaise, 0)
            yield page
              .map((r) =>
                csvRow([
                  r.approvedOn,
                  r.receiptNo,
                  ...studentCells(r.student),
                  MODE_LABEL[r.mode],
                  money(r.amountPaise),
                  r.reason,
                ]),
              )
              .join('')
          }
          yield csvRow(['Total', '', '', '', '', '', money(total)])
        })(),
      )
    case 'outstanding': {
      const report = await run((s) => outstandingReport(s, year, today))
      return csv(
        report.rows.length,
        (async function* () {
          const cells = (r: (typeof report)['totals']) => [
            r.students,
            r.dueStudents,
            r.overdueStudents,
            money(r.duePaise),
            money(r.overduePaise),
            money(r.creditPaise),
            ...ageingCells(r.ageing),
          ]
          yield BOM +
            csvRow([
              'Class',
              'Students',
              'Students with dues',
              'Students overdue',
              'Due',
              'Overdue',
              'Credit held',
              ...AGEING_HEADERS,
            ])
          yield report.rows.map((r) => csvRow([r.sectionLabel, ...cells(r)])).join('')
          yield csvRow(['Total', ...cells(report.totals)])
          if (report.unreadable) yield csvRow([`${report.unreadable} accounts could not be read and are left out`])
        })(),
      )
    }
    case 'defaulters': {
      const { rows } = await run((s) => defaulterRows(s, year, today, input.filter))
      return csv(
        rows.length,
        (async function* () {
          yield BOM +
            csvRow([
              'Student',
              'Admission no',
              'Class',
              'Guardian',
              ...(input.showPhones ? ['Guardian phone'] : []),
              ...duesHeader,
              'Last reminder',
            ])
          for (let i = 0; i < rows.length; i += PAGE) {
            const page = rows.slice(i, i + PAGE)
            const { guardians, reminders } = await run(async (s) => ({
              guardians: await firstGuardians(
                s,
                page.map((r) => r.student.id),
              ),
              reminders: await lastReminders(
                s,
                page.map((r) => r.account.id),
              ),
            }))
            yield page
              .map((r) => {
                const g = guardians.get(r.student.id)
                return csvRow([
                  ...studentCells(r.student),
                  g?.name,
                  ...(input.showPhones ? [g?.phone] : []),
                  ...duesCells(r.dues),
                  reminders.get(r.account.id)?.sentOn,
                ])
              })
              .join('')
          }
          const sum = (pick: (r: DefaulterRow) => number) => rows.reduce((s, r) => s + pick(r), 0)
          yield csvRow([
            `Total of ${rows.length} students`,
            '',
            '',
            '',
            ...(input.showPhones ? [''] : []),
            money(sum((r) => r.dues.duePaise)),
            money(sum((r) => r.dues.overduePaise)),
          ])
        })(),
      )
    }
    case 'dues_by_student': {
      const { rows, students, unreadable } = await run(async (s) => ({
        ...(await schoolDues(s, year.id, today)),
        students: await accountStudents(s, year.id),
      }))
      const listed = rows
        .map((r) => ({ ...r, student: students.get(r.account.studentId) }))
        .sort(
          (a, b) =>
            (a.student?.sectionLabel ?? '~').localeCompare(b.student?.sectionLabel ?? '~', 'en', { numeric: true }) ||
            (a.student?.rollNo ?? 1e9) - (b.student?.rollNo ?? 1e9) ||
            (a.student?.admissionNo ?? '').localeCompare(b.student?.admissionNo ?? ''),
        )
      return csv(
        listed.length,
        (async function* () {
          yield BOM + csvRow(['Student', 'Admission no', 'Class', ...duesHeader])
          for (let i = 0; i < listed.length; i += PAGE) {
            yield listed
              .slice(i, i + PAGE)
              .map((r) =>
                csvRow([
                  r.student?.name ?? 'Student',
                  r.student?.admissionNo ?? '',
                  r.student?.sectionLabel ?? '',
                  ...duesCells(r.dues),
                ]),
              )
              .join('')
          }
          const sum = (pick: (r: (typeof listed)[number]) => number) => listed.reduce((s, r) => s + pick(r), 0)
          yield csvRow([
            `Total of ${listed.length} students`,
            '',
            '',
            money(sum((r) => r.dues.duePaise)),
            money(sum((r) => r.dues.overduePaise)),
            money(sum((r) => r.dues.creditPaise)),
            money(sum((r) => r.dues.balancePaise)),
          ])
          if (unreadable) yield csvRow([`${unreadable} accounts could not be read and are left out`])
        })(),
      )
    }
  }
}
