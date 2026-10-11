// The month's payroll as a Tally journal (Prompt 30; PRD FEE-9's "export to Tally", for payroll), in Tally's XML
// import format, written the way the fee receipts are (src/fees/tally.ts: the same envelope, ledger masters first,
// a debit as a negative amount with ISDEEMEDPOSITIVE "Yes").
//
// One Journal voucher per locked run, dated the month's last day (the month the cost belongs to; salary day is in the
// narration). Debits: salaries, reimbursements, and the employer's PF and ESI contributions. Credits: what is owed:
// PF and ESI payable with BOTH shares, professional tax and TDS payable, other recoveries (loan and advance
// instalments, adjustments), and net pay as salaries payable. shared/statutory.ts payrollJournalEntries refuses a
// journal that doesn't balance. Paying the salaries and the dues are the accountant's own vouchers.
//
// Not validated against a running Tally (none is available to the build): the unit tests check the structure, that
// the voucher balances and that text is escaped. REMOTEID is the run's own id, so importing the file again alters the
// voucher it made the first time instead of adding a second one.
import { paiseToDecimal } from '@shared/fee-reports'
import { monthEnd, monthLabel } from '@shared/payroll'
import { payrollJournalEntries, TALLY_PAYROLL_LEDGERS, type PayrollJournal } from '@shared/statutory'
import { TALLY_FOOTER, tallyHeader, tallyLedger, xmlText } from '../fees/tally'

const tallyDate = (iso: string) => iso.replace(/-/g, '')

function entry(ledger: string, paise: number, debit: boolean): string {
  return (
    `      <ALLLEDGERENTRIES.LIST>\n       <LEDGERNAME>${xmlText(ledger)}</LEDGERNAME>\n` +
    `       <ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>\n` +
    `       <AMOUNT>${debit ? '-' : ''}${paiseToDecimal(paise)}</AMOUNT>\n      </ALLLEDGERENTRIES.LIST>\n`
  )
}

export function payrollTallyXml(run: {
  id: string
  month: string
  payDate: string | null
  company: string
  headcount: number
  journal: PayrollJournal
}): string {
  const entries = payrollJournalEntries(run.journal)
  const used = new Set(entries.map((e) => e.ledger))
  const narration = `Payroll for ${monthLabel(run.month)}: ${run.headcount} staff${run.payDate ? `, salary day ${run.payDate}` : ''}`
  return (
    tallyHeader(run.company) +
    Object.values(TALLY_PAYROLL_LEDGERS)
      .filter((l) => used.has(l.name))
      .map((l) => tallyLedger(l.name, l.parent))
      .join('') +
    `    <TALLYMESSAGE xmlns:UDF="TallyUDF">\n` +
    `     <VOUCHER REMOTEID="zocampus-payroll-${xmlText(run.id)}" VCHTYPE="Journal" ACTION="Create">\n` +
    `      <DATE>${tallyDate(monthEnd(run.month))}</DATE>\n` +
    `      <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>\n` +
    `      <VOUCHERNUMBER>${xmlText(`PAY-${run.month}`)}</VOUCHERNUMBER>\n` +
    `      <NARRATION>${xmlText(narration)}</NARRATION>\n` +
    entries.map((e) => entry(e.ledger, e.paise, e.debit)).join('') +
    `     </VOUCHER>\n    </TALLYMESSAGE>\n` +
    TALLY_FOOTER
  )
}
