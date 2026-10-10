// The Tally export (Prompt 20; PRD FEE-9): the receipts of a date range as Tally's XML import format ("Import Data" →
// Vouchers, or All Masters first), written from Tally's published XML structure:
//
//   <ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
//     <BODY><IMPORTDATA>
//       <REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>…</REQUESTDESC>
//       <REQUESTDATA>
//         <TALLYMESSAGE><LEDGER NAME=… ACTION="Create">…   the ledgers the vouchers name, first (as Tally's own
//                                                           export does with "dependent masters"; creating a ledger
//                                                           the company already has changes nothing)
//         <TALLYMESSAGE><VOUCHER VCHTYPE="Receipt" ACTION="Create">…
//
// One Receipt voucher per receipt that stands (cancelled receipts are left out), numbered with the receipt's own
// number and dated the day it was issued. The money comes in to "Cash" (cash) or the school's bank ledger (every other
// mode) as the debit, and is credited to one income ledger per fee head ("Fees - Tuition"), split as the reports split
// it (shared/fee-reports.ts headSplit), so each voucher balances to the paisa. Tally writes a debit as a negative
// amount with ISDEEMEDPOSITIVE "Yes" and a credit as a positive amount with "No".
//
// Not validated against a running Tally (none is available to the build): the unit tests check the structure, that
// every voucher balances and that the text is escaped. Refunds are not exported (a payment voucher is a decision for
// the school's accountant: which ledger a refund goes against), and a receipt cancelled after it was exported is simply
// absent from the next export: the cancelled-receipts report for the same dates lists what to reverse in Tally.
// Each voucher carries REMOTEID (the receipt's own id), so importing a file or an overlapping period again alters the
// voucher it made the first time instead of adding a second one.
import { paiseToDecimal } from '@shared/fee-reports'
import type { PaymentMode } from '@shared/types/fees'
import type { ReceiptFact } from './reports'

export const TALLY_CASH_LEDGER = 'Cash'
export const TALLY_BANK_LEDGER = 'School Bank Account'

/** The income ledger a fee head is credited to. */
export const tallyHeadLedger = (head: string) => `Fees - ${head}`

/** XML text: the five entities, and no characters XML 1.0 can't carry. */
export function xmlText(value: string): string {
  return [...value]
    .filter((ch) => {
      const c = ch.codePointAt(0)!
      return c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c !== 0xfffe && c !== 0xffff)
    })
    .join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const MODE_NARRATION: Record<PaymentMode, string> = {
  cash: 'Cash',
  cheque: 'Cheque',
  dd: 'DD',
  upi: 'UPI',
  card: 'Card',
  netbanking: 'Net banking',
}

/** "20261010": Tally's date. */
const tallyDate = (iso: string) => iso.replace(/-/g, '')

export function tallyHeader(company: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE>\n <HEADER>\n  <TALLYREQUEST>Import Data</TALLYREQUEST>\n </HEADER>\n` +
    ` <BODY>\n  <IMPORTDATA>\n   <REQUESTDESC>\n    <REPORTNAME>Vouchers</REPORTNAME>\n    <STATICVARIABLES>\n` +
    `     <SVCURRENTCOMPANY>${xmlText(company)}</SVCURRENTCOMPANY>\n    </STATICVARIABLES>\n   </REQUESTDESC>\n   <REQUESTDATA>\n`
  )
}

export const TALLY_FOOTER = `   </REQUESTDATA>\n  </IMPORTDATA>\n </BODY>\n</ENVELOPE>\n`

/** A ledger master: created under its group if the company doesn't have it yet. */
export function tallyLedger(name: string, parent: string): string {
  return (
    `    <TALLYMESSAGE xmlns:UDF="TallyUDF">\n     <LEDGER NAME="${xmlText(name)}" ACTION="Create">\n` +
    `      <NAME.LIST><NAME>${xmlText(name)}</NAME></NAME.LIST>\n      <PARENT>${xmlText(parent)}</PARENT>\n` +
    `     </LEDGER>\n    </TALLYMESSAGE>\n`
  )
}

function entry(ledger: string, paise: number, debit: boolean): string {
  return (
    `      <ALLLEDGERENTRIES.LIST>\n       <LEDGERNAME>${xmlText(ledger)}</LEDGERNAME>\n` +
    `       <ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>\n` +
    `       <AMOUNT>${debit ? '-' : ''}${paiseToDecimal(paise)}</AMOUNT>\n      </ALLLEDGERENTRIES.LIST>\n`
  )
}

/** The ledger a receipt's money came in to. */
export const tallyMoneyLedger = (mode: PaymentMode) => (mode === 'cash' ? TALLY_CASH_LEDGER : TALLY_BANK_LEDGER)

/** One receipt as a Receipt voucher (see the header). Refuses a receipt whose heads don't add up to it. */
export function tallyVoucher(r: ReceiptFact): string {
  if (r.cancelled) throw new Error('tallyVoucher: a cancelled receipt is not exported')
  const credited = r.heads.reduce((s, h) => s + h.amountPaise, 0)
  if (credited !== r.amountPaise) throw new Error(`tallyVoucher: receipt ${r.receiptNo} doesn’t balance`)
  const money = tallyMoneyLedger(r.mode)
  const narration = [
    `Fees received from ${r.student.name} (${r.student.admissionNo}${r.student.sectionLabel ? `, ${r.student.sectionLabel}` : ''})`,
    r.head,
    `${r.channel === 'online' ? 'Online ' : ''}${MODE_NARRATION[r.mode]}${r.reference ? ` ${r.reference}` : ''}${r.bank ? `, ${r.bank}` : ''}`,
  ].join(' · ')
  return (
    `    <TALLYMESSAGE xmlns:UDF="TallyUDF">\n` +
    `     <VOUCHER REMOTEID="zocampus-receipt-${xmlText(r.id)}" VCHTYPE="Receipt" ACTION="Create">\n` +
    `      <DATE>${tallyDate(r.issuedOn)}</DATE>\n` +
    `      <VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>\n` +
    `      <VOUCHERNUMBER>${xmlText(r.receiptNo)}</VOUCHERNUMBER>\n` +
    `      <PARTYLEDGERNAME>${xmlText(money)}</PARTYLEDGERNAME>\n` +
    `      <NARRATION>${xmlText(narration)}</NARRATION>\n` +
    r.heads
      .filter((h) => h.amountPaise > 0)
      .map((h) => entry(tallyHeadLedger(h.name), h.amountPaise, false))
      .join('') +
    entry(money, r.amountPaise, true) +
    `     </VOUCHER>\n    </TALLYMESSAGE>\n`
  )
}
