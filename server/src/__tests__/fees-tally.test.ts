// The Tally export's XML (Prompt 20; src/fees/tally.ts): every voucher balances to the paisa, text is escaped, and a
// cancelled receipt or one that doesn't add up is refused rather than exported wrong.
import { describe, expect, it } from 'vitest'
import type { ReceiptFact } from '../fees/reports'
import {
  TALLY_BANK_LEDGER,
  TALLY_CASH_LEDGER,
  TALLY_FOOTER,
  tallyHeader,
  tallyLedger,
  tallyMoneyLedger,
  tallyVoucher,
  xmlText,
} from '../fees/tally'

const receipt = (over: Partial<ReceiptFact> = {}): ReceiptFact => ({
  id: 'r1',
  receiptNo: 'AY26-0336',
  financialYear: '2026-27',
  seq: 336,
  issuedOn: '2026-10-10',
  amountPaise: 2_000_050,
  mode: 'cash',
  reference: null,
  bank: null,
  channel: 'counter',
  collectedByName: 'Shalini Kamath',
  head: 'Term 3',
  cancelled: false,
  cancellation: null,
  dayClosedOn: null,
  sectionLabel: '10-A',
  className: '10',
  student: { id: 's1', name: 'Rahul Sharma', admissionNo: 'APS-2017-1012', sectionLabel: '10-A', rollNo: 12 },
  heads: [
    { name: 'Tuition', amountPaise: 1_333_367 },
    { name: 'Transport', amountPaise: 333_342 },
    { name: 'Late fees', amountPaise: 333_341 },
  ],
  ...over,
})

const amounts = (xml: string) => [...xml.matchAll(/<AMOUNT>(-?\d+\.\d\d)<\/AMOUNT>/g)].map((m) => m[1]!)

describe('tallyVoucher', () => {
  it('credits each head and debits the money ledger for the whole receipt: the voucher sums to nothing', () => {
    const xml = tallyVoucher(receipt())
    expect(amounts(xml)).toEqual(['13333.67', '3333.42', '3333.41', '-20000.50'])
    const paise = amounts(xml).map((a) => Math.round(Number(a) * 100))
    expect(paise.reduce((s, a) => s + a, 0)).toBe(0)
    // The receipt's own id: importing the file again alters this voucher instead of adding another.
    expect(xml).toContain('<VOUCHER REMOTEID="zocampus-receipt-r1" VCHTYPE="Receipt" ACTION="Create">')
    expect(xml).toContain('<DATE>20261010</DATE>')
    expect(xml).toContain('<VOUCHERNUMBER>AY26-0336</VOUCHERNUMBER>')
    expect(xml).toContain('<LEDGERNAME>Fees - Tuition</LEDGERNAME>')
    // A debit is deemed positive with a negative amount; a credit the other way round.
    expect(xml).toMatch(
      /<LEDGERNAME>Cash<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>-20000\.50<\/AMOUNT>/,
    )
    expect(xml).toMatch(
      /<LEDGERNAME>Fees - Tuition<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>13333\.67<\/AMOUNT>/,
    )
  })

  it('money by cheque, UPI or card goes to the bank ledger, with its reference in the narration', () => {
    expect(tallyMoneyLedger('cash')).toBe(TALLY_CASH_LEDGER)
    for (const mode of ['cheque', 'dd', 'upi', 'card', 'netbanking'] as const) {
      expect(tallyMoneyLedger(mode)).toBe(TALLY_BANK_LEDGER)
    }
    const xml = tallyVoucher(receipt({ mode: 'cheque', reference: '000123', bank: 'SBI' }))
    expect(xml).toContain(`<PARTYLEDGERNAME>${TALLY_BANK_LEDGER}</PARTYLEDGERNAME>`)
    expect(xml).toContain('Cheque 000123, SBI')
  })

  it('escapes names and never writes characters XML can’t carry', () => {
    const xml = tallyVoucher(
      receipt({
        student: { id: 's', name: 'A & B <Sons> "Q" \u0001', admissionNo: "O'1", sectionLabel: null, rollNo: null },
      }),
    )
    expect(xml).toContain('A &amp; B &lt;Sons&gt; &quot;Q&quot;  (O&apos;1)')
    expect(xml).not.toContain('\u0001')
    expect(xmlText('a\tb\nc')).toBe('a\tb\nc')
  })

  it('refuses a cancelled receipt and one whose heads don’t add up to it', () => {
    expect(() => tallyVoucher(receipt({ cancelled: true }))).toThrow(/cancelled/)
    expect(() => tallyVoucher(receipt({ amountPaise: 2_000_051 }))).toThrow(/balance/)
  })
})

describe('the envelope', () => {
  it('opens and closes one import of vouchers, with ledger masters created under their group', () => {
    const file = tallyHeader('Aarambh & Sons') + tallyLedger('Fees - Tuition', 'Direct Incomes') + TALLY_FOOTER
    expect(file.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE>')).toBe(true)
    expect(file).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>')
    expect(file).toContain('<REPORTNAME>Vouchers</REPORTNAME>')
    expect(file).toContain('<SVCURRENTCOMPANY>Aarambh &amp; Sons</SVCURRENTCOMPANY>')
    expect(file).toContain('<LEDGER NAME="Fees - Tuition" ACTION="Create">')
    expect(file).toContain('<PARENT>Direct Incomes</PARENT>')
    expect(file.trimEnd().endsWith('</ENVELOPE>')).toBe(true)
    for (const tag of [
      'ENVELOPE',
      'HEADER',
      'BODY',
      'IMPORTDATA',
      'REQUESTDESC',
      'REQUESTDATA',
      'TALLYMESSAGE',
      'LEDGER',
    ]) {
      expect(file.split(`</${tag}>`).length - 1, tag).toBe(1)
    }
  })
})
