// The fee receipt and the payment record as a PDF page (expo-print renders the HTML on the device). Built only from what
// the server returned: the receipt (GET /v1/fees/receipts/:id) or, for a payment made before ZoCampus, the account's
// payment row. Like the web print receipt, the document is an office paper: its labels stay English and the amount in
// words is English in every language. Every value is data, so every value is escaped.
import type { ApiReceipt } from '@shared/fee-counter'
import type { ApiAccountPayment } from '@shared/fee-setup'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { PAYMENT_MODE_LABEL } from '@shared/fees'
import { amountInWords, formatDate, formatTime, parseISODate } from '@shared/format'

/** "2026-07-10T05:35:00Z" → "11:05", the IST clock time (the receipt's time, whatever the phone's zone). */
export function istClock(iso: string): string {
  return new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(11, 16)
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Who the document is for, as the app already has it from the server (/v1/me and the fee account). */
export interface PdfContext {
  schoolName: string | null
}

export interface RecordContext extends PdfContext {
  studentName: string | null
  className: string | null
}

/** A safe file name: "Receipt-AY26-0001.pdf", "Payment-record-2026-06-10-le1.pdf" (date and payment id). */
export function pdfFileName(kind: 'receipt' | 'record', key: string): string {
  const safe = key.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'document'
  return kind === 'receipt' ? `Receipt-${safe}.pdf` : `Payment-record-${safe}.pdf`
}

const day = (iso: string) => formatDate(parseISODate(iso), { year: true, lang: 'en' })
const words = (paise: number) => amountInWords(paise / 100)

type Row = [label: string, value: string | null | undefined]

function rows(list: Row[]): string {
  return list
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([l, v]) => `<tr><th>${escapeHtml(l)}</th><td>${escapeHtml(v as string)}</td></tr>`)
    .join('')
}

function page(title: string, school: string | null, body: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
@page { size: A5; margin: 12mm; }
* { box-sizing: border-box; }
body { font-family: 'Noto Sans', 'Roboto', 'Helvetica', sans-serif; color: #1b1c1e; font-size: 11pt; margin: 0; }
.head { border-bottom: 2px solid #1b1c1e; padding-bottom: 8px; margin-bottom: 12px; }
.school { font-size: 15pt; font-weight: 700; margin: 0; }
.doc { font-size: 12pt; letter-spacing: 0.08em; text-transform: uppercase; margin: 4px 0 0; color: #45474c; }
table { width: 100%; border-collapse: collapse; margin: 8px 0; }
th, td { text-align: left; padding: 5px 4px; vertical-align: top; border-bottom: 1px solid #d9d9de; }
th { width: 40%; font-weight: 600; color: #45474c; }
.amt { text-align: right; font-variant-numeric: tabular-nums; }
.total td, .total th { font-weight: 700; border-top: 2px solid #1b1c1e; }
.words { font-style: italic; margin: 6px 0 12px; }
.cancelled { border: 2px solid #b3261e; color: #b3261e; padding: 8px; font-weight: 700; margin-bottom: 12px; }
.note { border: 1px solid #d9d9de; padding: 8px; margin-bottom: 12px; }
.foot { margin-top: 18px; font-size: 9pt; color: #6b6d72; }
</style></head><body>
<div class="head">${school ? `<p class="school">${escapeHtml(school)}</p>` : ''}<p class="doc">${escapeHtml(title)}</p></div>
${body}
<p class="foot">This is a computer-generated document from ZoCampus.</p>
</body></html>`
}

function particulars(lines: { label: string; amountPaise: number }[], totalLabel: string, totalPaise: number): string {
  const body = lines
    .map(
      (l) => `<tr><td>${escapeHtml(l.label)}</td><td class="amt">${escapeHtml(rupeesOfPaise(l.amountPaise))}</td></tr>`,
    )
    .join('')
  return `<table><thead><tr><th>Particulars</th><th class="amt">Amount</th></tr></thead><tbody>${body}
<tr class="total"><th>${escapeHtml(totalLabel)}</th><td class="amt">${escapeHtml(rupeesOfPaise(totalPaise))}</td></tr>
</tbody></table><p class="words">${escapeHtml(words(totalPaise))}</p>`
}

/** The fee receipt the school issued. */
export function receiptHtml(r: ApiReceipt, ctx: PdfContext): string {
  const cancelled =
    r.status === 'cancelled'
      ? `<div class="cancelled">CANCELLED · this receipt is not valid${
          r.cancellation ? `<br>${escapeHtml(r.cancellation.reason)}` : ''
        }</div>`
      : ''
  const lines = r.lines.length ? r.lines : [{ label: r.head, amountPaise: r.amountPaise }]
  const body = `${cancelled}<table>${rows([
    ['Receipt no.', r.receiptNo],
    ['Date', `${day(r.issuedOn)}, ${formatTime(istClock(r.issuedAt))} IST`],
    ['Student', r.student.name],
    ['Admission no.', r.student.admissionNo],
    ['Class', r.student.sectionLabel],
    ['Parent / guardian', r.payerName ?? r.student.guardianName],
  ])}</table>
${particulars(lines, 'Total received', r.amountPaise)}
<table>${rows([
    ['Towards', r.head],
    ['Mode', PAYMENT_MODE_LABEL[r.mode] ?? r.mode],
    ['Reference', r.reference],
    ['Bank', r.bank],
    ['Refunded', r.refundedPaise > 0 ? rupeesOfPaise(r.refundedPaise) : null],
    // Negative: the account holds credit after this payment.
    [
      'Balance due',
      r.balanceAfterPaise !== undefined && r.balanceAfterPaise >= 0 ? rupeesOfPaise(r.balanceAfterPaise) : null,
    ],
    [
      'Credit',
      r.balanceAfterPaise !== undefined && r.balanceAfterPaise < 0 ? rupeesOfPaise(-r.balanceAfterPaise) : null,
    ],
    ['Received by', r.collectedByName],
    ['Remarks', r.remarks],
  ])}</table>`
  return page('Fee receipt', ctx.schoolName, body)
}

/** A payment the account shows without a ZoCampus receipt (paid before ZoCampus): a record, never a receipt. */
export function paymentRecordHtml(p: ApiAccountPayment, ctx: RecordContext): string {
  const note =
    p.kind === 'imported'
      ? '<div class="note">Paid before ZoCampus. This is a record of the payment from the school’s earlier books, not a receipt.</div>'
      : ''
  const body = `${note}<table>${rows([
    ['Date', p.time ? `${day(p.date)}, ${formatTime(p.time)} IST` : day(p.date)],
    ['Student', ctx.studentName],
    ['Class', ctx.className],
    ['Parent / guardian', p.payerName],
  ])}</table>
${particulars([{ label: p.head, amountPaise: p.amountPaise }], 'Total paid', p.amountPaise)}
<table>${rows([
    ['Mode', p.mode ? (PAYMENT_MODE_LABEL[p.mode] ?? p.mode) : null],
    ['Reference', p.reference],
    ['Refunded', p.refundedPaise > 0 ? rupeesOfPaise(p.refundedPaise) : null],
    ['Received by', p.collectedByName],
    ['Remarks', p.remarks],
  ])}</table>`
  return page('Payment record', ctx.schoolName, body)
}
