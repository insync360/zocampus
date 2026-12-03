// Billing and GST invoices (Prompt 32): the GST split and its rounding, proration, the annual prepay, numbering by
// financial year, the amount in words, credit notes, an invoice's standing and revenue recognition.
import { describe, expect, it } from 'vitest'
import {
  addDays,
  amountInWordsPaise,
  annualPrepay,
  annualTermEnd,
  billableWindow,
  billingDocumentNo,
  creditForLine,
  daysInclusive,
  divideHalfUp,
  financialYearOf,
  formatBillingDay,
  gstStateCode,
  invoiceBalance,
  lineTax,
  messagingLines,
  panOfGstin,
  parseBillingRupees,
  prorateMonthly,
  ratePaise,
  recognisedInMonth,
  standingText,
  subscriptionCharge,
  subscriptionLine,
  sumLines,
  supplierFieldProblems,
  supplierMissing,
  taxLines,
  taxRegimeOf,
  tidySupplier,
  type BillingSchoolFacts,
  type ChargeLine,
  type CreditableLine,
  type SupplierSettings,
} from '../billing'
import { amountInWords } from '../format'
import { emptyChannels } from '../usage'

const school = (over: Partial<BillingSchoolFacts> = {}): BillingSchoolFacts => ({
  isDemo: false,
  isTraining: false,
  plan: 'monthly',
  monthlyPricePaise: 1_000_000,
  annualDiscountPct: 0,
  billingStartsOn: '2026-09-01',
  offboardedOn: null,
  ...over,
})

const supplier = (over: Partial<SupplierSettings> = {}): SupplierSettings => ({
  legalName: 'Example Supplier Private Limited',
  tradeName: null,
  address: '1 Example Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
  gstin: '29ZZZZZ9999Z1Z4',
  email: 'accounts@example.invalid',
  phone: null,
  bankAccountName: 'Example Supplier Private Limited',
  bankName: 'Example Bank',
  bankAccountNumber: '000000000000',
  bankIfsc: 'XXXX0000000',
  bankBranch: null,
  sacSubscription: '998314',
  sacMessaging: '998314',
  paymentTermsDays: 15,
  graceDays: 7,
  ...over,
})

describe('the GST split', () => {
  it('is CGST + SGST when the place of supply is the supplier’s state, IGST otherwise', () => {
    expect(taxRegimeOf('29', '29')).toBe('intra_state')
    expect(taxRegimeOf('29', '27')).toBe('inter_state')
    expect(gstStateCode('Karnataka')).toBe('29')
    expect(gstStateCode('Maharashtra')).toBe('27')
    expect(gstStateCode('Atlantis')).toBeNull()
    expect(gstStateCode(null)).toBeNull()
  })

  it('₹10,000 is ₹900 + ₹900 within the state and ₹1,800 between states', () => {
    expect(lineTax(1_000_000, 'intra_state')).toEqual({ cgstPaise: 90_000, sgstPaise: 90_000, igstPaise: 0 })
    expect(lineTax(1_000_000, 'inter_state')).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 180_000 })
  })

  it('rounds each component half up to the paisa, on its own', () => {
    // 9% of 5 paise is 0.45 (down); 18% of 5 paise is 0.9 (up): the two regimes differ by a paisa, by the rule.
    expect(lineTax(5, 'intra_state')).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0 })
    expect(lineTax(5, 'inter_state')).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 1 })
    // 9% of 50 paise is exactly 4.5: half goes up.
    expect(lineTax(50, 'intra_state')).toEqual({ cgstPaise: 5, sgstPaise: 5, igstPaise: 0 })
    // 18% of 25 paise is exactly 4.5: half goes up.
    expect(lineTax(25, 'inter_state').igstPaise).toBe(5)
    // 9% of 1,234.56 = 111.1104 → 111.11; 18% = 222.2208 → 222.22.
    expect(lineTax(123_456, 'intra_state')).toEqual({ cgstPaise: 11_111, sgstPaise: 11_111, igstPaise: 0 })
    expect(lineTax(123_456, 'inter_state').igstPaise).toBe(22_222)
    expect(ratePaise(0, 1800)).toBe(0)
  })

  it('never loses a paisa on a large amount (whole-number arithmetic)', () => {
    expect(ratePaise(9_999_999_999, 1800)).toBe(1_800_000_000)
    expect(divideHalfUp(1n, 2n)).toBe(1)
    expect(divideHalfUp(49n, 100n)).toBe(0)
    expect(() => divideHalfUp(1n, 0n)).toThrow(RangeError)
    expect(() => ratePaise(-1, 1800)).toThrow(RangeError)
    expect(() => ratePaise(1.5, 1800)).toThrow(RangeError)
  })

  it('taxes each line, and the totals are exactly the sums of the lines', () => {
    const charge: ChargeLine[] = [
      {
        kind: 'subscription',
        channel: null,
        description: 's',
        taxablePaise: 633_333,
        coverFrom: '2026-09-12',
        coverTo: '2026-09-30',
        detail: {},
      },
      {
        kind: 'messaging',
        channel: 'sms',
        description: 'm',
        taxablePaise: 3_335,
        coverFrom: null,
        coverTo: null,
        detail: {},
      },
      {
        kind: 'messaging',
        channel: 'whatsapp',
        description: 'w',
        taxablePaise: 0,
        coverFrom: null,
        coverTo: null,
        detail: {},
      },
      {
        kind: 'messaging',
        channel: 'email',
        description: 'e',
        taxablePaise: 55,
        coverFrom: null,
        coverTo: null,
        detail: {},
      },
    ]
    const lines = taxLines(charge, 'intra_state', { subscription: '998314', messaging: '998413' })
    // A line worth nothing is left out, and the rest are numbered from 1.
    expect(lines.map((l) => [l.lineNo, l.kind, l.sac, l.rateBp])).toEqual([
      [1, 'subscription', '998314', 1800],
      [2, 'messaging', '998413', 1800],
      [3, 'messaging', '998413', 1800],
    ])
    expect(lines.map((l) => [l.cgstPaise, l.sgstPaise, l.igstPaise, l.totalPaise])).toEqual([
      [57_000, 57_000, 0, 747_333],
      [300, 300, 0, 3_935],
      [5, 5, 0, 65],
    ])
    const totals = sumLines(lines)
    expect(totals).toEqual({
      taxablePaise: 636_723,
      cgstPaise: 57_305,
      sgstPaise: 57_305,
      igstPaise: 0,
      totalPaise: 751_333,
    })
    expect(totals.totalPaise).toBe(totals.taxablePaise + totals.cgstPaise + totals.sgstPaise + totals.igstPaise)
    // The sum of the lines' tax, not the tax of the sum: 9% of 6,367.23 would be 573.05 here too, but need not be.
    const inter = taxLines(charge, 'inter_state', { subscription: '998314', messaging: '998413' })
    expect(sumLines(inter)).toEqual({
      taxablePaise: 636_723,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 114_610,
      totalPaise: 751_333,
    })
  })

  it('leaves the tax at zero while the regime is unknown (the supplier’s state is not entered)', () => {
    const [line] = taxLines(
      [
        {
          kind: 'subscription',
          channel: null,
          description: 's',
          taxablePaise: 1_000_000,
          coverFrom: null,
          coverTo: null,
          detail: {},
        },
      ],
      null,
      { subscription: null, messaging: null },
    )
    expect(line).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 1_000_000, sac: null })
  })
})

describe('days, financial years and numbers', () => {
  it('counts days inclusively and adds days across months and leap years', () => {
    expect(daysInclusive('2026-09-01', '2026-09-30')).toBe(30)
    expect(daysInclusive('2026-09-12', '2026-09-12')).toBe(1)
    expect(daysInclusive('2026-09-12', '2026-09-11')).toBe(0)
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
    expect(formatBillingDay('2026-09-01')).toBe('1 Sep 2026')
  })

  it('an annual term ends the day before the same day next year', () => {
    expect(annualTermEnd('2026-09-01')).toBe('2027-08-31')
    expect(annualTermEnd('2026-09-12')).toBe('2027-09-11')
    expect(annualTermEnd('2028-02-29')).toBe('2029-02-28')
    expect(annualTermEnd('2027-03-01')).toBe('2028-02-29')
  })

  it('the financial year runs April to March', () => {
    expect(financialYearOf('2026-04-01')).toBe('2026-27')
    expect(financialYearOf('2026-10-02')).toBe('2026-27')
    expect(financialYearOf('2027-03-31')).toBe('2026-27')
    expect(financialYearOf('2027-04-01')).toBe('2027-28')
    expect(financialYearOf('2099-12-31')).toBe('2099-00')
    expect(() => financialYearOf('2026-02-30')).toThrow(RangeError)
    expect(() => financialYearOf('2026-4-1')).toThrow(RangeError)
  })

  it('numbers carry the series and the year, and fit GST’s 16 characters', () => {
    expect(billingDocumentNo('invoice', '2026-27', 1)).toBe('INV/26-27/00001')
    expect(billingDocumentNo('credit_note', '2026-27', 42)).toBe('CRN/26-27/00042')
    expect(billingDocumentNo('invoice', '2027-28', 1)).toBe('INV/27-28/00001')
    const biggest = billingDocumentNo('credit_note', '2026-27', 999_999)
    expect(biggest).toBe('CRN/26-27/999999')
    expect(biggest.length).toBeLessThanOrEqual(16)
    expect(biggest).toMatch(/^[A-Z0-9/-]+$/)
    expect(() => billingDocumentNo('invoice', '2026-27', 0)).toThrow(RangeError)
    expect(() => billingDocumentNo('invoice', '2026-27', 1_000_000)).toThrow(RangeError)
    expect(() => billingDocumentNo('invoice', '26-27', 1)).toThrow(RangeError)
  })
})

describe('the amount in words', () => {
  it('uses the Indian system, from the whole paise', () => {
    expect(amountInWordsPaise(0)).toBe('Rupees zero only')
    expect(amountInWordsPaise(1_180_000)).toBe('Rupees eleven thousand eight hundred only')
    expect(amountInWordsPaise(1_180_050)).toBe('Rupees eleven thousand eight hundred and paise fifty only')
    expect(amountInWordsPaise(1)).toBe('Rupees zero and paise one only')
    expect(amountInWordsPaise(14_160_000)).toBe('Rupees one lakh forty-one thousand six hundred only')
    expect(amountInWordsPaise(1_234_567_899)).toBe(
      'Rupees one crore twenty-three lakh forty-five thousand six hundred seventy-eight and paise ninety-nine only',
    )
    expect(() => amountInWordsPaise(10.5)).toThrow(RangeError)
    expect(() => amountInWordsPaise(-1)).toThrow(RangeError)
  })

  it('agrees with the receipts’ wording for whole rupees', () => {
    for (const paise of [100, 1_180_000, 2_000_000, 99_999_900]) {
      expect(amountInWordsPaise(paise), String(paise)).toBe(amountInWords(paise / 100))
    }
  })
})

describe('who is invoiced for a month', () => {
  it('never the demo school, a training sandbox, or a school whose billing has not started', () => {
    expect(billableWindow('2026-09', school({ isDemo: true }))).toEqual({ reason: 'demo' })
    expect(billableWindow('2026-09', school({ isTraining: true }))).toEqual({ reason: 'training' })
    expect(billableWindow('2026-09', school({ billingStartsOn: null }))).toEqual({ reason: 'not_started' })
    expect(billableWindow('2026-09', school({ billingStartsOn: '2026-10-01' }))).toEqual({ reason: 'not_started' })
    expect(billableWindow('2026-09', school({ plan: null }))).toEqual({ reason: 'no_plan' })
    expect(billableWindow('2026-09', school({ monthlyPricePaise: null }))).toEqual({ reason: 'no_plan' })
  })

  it('a school is billed from its billing start to the day it was offboarded, both included', () => {
    expect(billableWindow('2026-09', school())).toEqual({ from: '2026-09-01', to: '2026-09-30' })
    expect(billableWindow('2026-09', school({ billingStartsOn: '2026-09-12' }))).toEqual({
      from: '2026-09-12',
      to: '2026-09-30',
    })
    expect(billableWindow('2026-09', school({ billingStartsOn: '2026-09-30' }))).toEqual({
      from: '2026-09-30',
      to: '2026-09-30',
    })
    expect(billableWindow('2026-10', school({ billingStartsOn: '2026-09-12' }))).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    })
    expect(billableWindow('2026-09', school({ offboardedOn: '2026-09-10' }))).toEqual({
      from: '2026-09-01',
      to: '2026-09-10',
    })
    expect(billableWindow('2026-10', school({ offboardedOn: '2026-09-10' }))).toEqual({ reason: 'offboarded' })
    expect(billableWindow('2026-09', school({ billingStartsOn: '2026-09-20', offboardedOn: '2026-09-10' }))).toEqual({
      reason: 'offboarded',
    })
  })
})

describe('proration', () => {
  it('a full month is exactly the price, whatever the month’s length', () => {
    for (const days of [28, 29, 30, 31]) expect(prorateMonthly(1_000_000, days, days)).toBe(1_000_000)
  })

  it('a part month is price × days ÷ days in the month, rounded half up', () => {
    // 19 of 30 days of ₹10,000 = 6,333.333… → 6,333.33
    expect(prorateMonthly(1_000_000, 19, 30)).toBe(633_333)
    // 20 of 30 = 6,666.666… → 6,666.67
    expect(prorateMonthly(1_000_000, 20, 30)).toBe(666_667)
    // 1 of 31 = 322.5806… → 322.58
    expect(prorateMonthly(1_000_000, 1, 31)).toBe(32_258)
    // Exactly half a paisa goes up: 1 paisa × 14 ÷ 28 = 0.5.
    expect(prorateMonthly(1, 14, 28)).toBe(1)
    expect(prorateMonthly(1_000_000, 0, 30)).toBe(0)
    expect(() => prorateMonthly(1_000_000, 31, 30)).toThrow(RangeError)
    expect(() => prorateMonthly(1_000_000, 1.5, 30)).toThrow(RangeError)
    expect(() => prorateMonthly(1_000_000, 1, 32)).toThrow(RangeError)
  })

  it('the first and the last part months of a monthly plan', () => {
    const first = subscriptionCharge('2026-09', { from: '2026-09-12', to: '2026-09-30' }, school(), [])
    expect(first).toEqual({
      kind: 'monthly',
      from: '2026-09-12',
      to: '2026-09-30',
      billedDays: 19,
      daysInMonth: 30,
      monthlyPricePaise: 1_000_000,
      amountPaise: 633_333,
    })
    const last = subscriptionCharge('2026-10', { from: '2026-10-01', to: '2026-10-10' }, school(), [])
    expect(last).toMatchObject({ kind: 'monthly', billedDays: 10, daysInMonth: 31, amountPaise: 322_581 })
    const full = subscriptionCharge('2026-09', { from: '2026-09-01', to: '2026-09-30' }, school(), [])
    expect(full).toMatchObject({ kind: 'monthly', billedDays: 30, amountPaise: 1_000_000 })
    expect(subscriptionLine('2026-09', full as never).description).toBe(
      'ZoCampus subscription, September 2026 (1 Sep 2026 to 30 Sep 2026)',
    )
    expect(subscriptionLine('2026-09', first as never)).toMatchObject({
      description:
        'ZoCampus subscription, 12 Sep 2026 to 30 Sep 2026: 19 of 30 days of September 2026 at ₹10,000.00 a month',
      taxablePaise: 633_333,
      coverFrom: '2026-09-12',
      coverTo: '2026-09-30',
    })
  })

  it('days an earlier invoice already covers are not billed again', () => {
    const window = { from: '2026-09-01', to: '2026-09-30' }
    expect(subscriptionCharge('2026-09', window, school(), [{ from: '2026-09-01', to: '2026-09-30' }])).toEqual({
      kind: 'covered',
    })
    expect(subscriptionCharge('2026-09', window, school(), [{ from: '2025-09-15', to: '2026-09-14' }])).toMatchObject({
      kind: 'monthly',
      from: '2026-09-15',
      to: '2026-09-30',
      billedDays: 16,
      amountPaise: 533_333,
    })
  })
})

describe('annual prepay', () => {
  it('is 12 months less the discount, rounded half up', () => {
    expect(annualPrepay(1_000_000, 0)).toEqual({ grossPaise: 12_000_000, amountPaise: 12_000_000 })
    expect(annualPrepay(1_000_000, 10)).toEqual({ grossPaise: 12_000_000, amountPaise: 10_800_000 })
    // 12 × 833.33 = 9,999.96, less 15% = 8,499.966 → 8,499.97
    expect(annualPrepay(83_333, 15)).toEqual({ grossPaise: 999_996, amountPaise: 849_997 })
    expect(() => annualPrepay(1_000_000, 51)).toThrow(RangeError)
    expect(() => annualPrepay(1_000_000, 2.5)).toThrow(RangeError)
  })

  it('is invoiced once per 12-month term, from the first day not yet covered', () => {
    const annual = school({ plan: 'annual', annualDiscountPct: 10, billingStartsOn: '2026-09-12' })
    const term = subscriptionCharge('2026-09', { from: '2026-09-12', to: '2026-09-30' }, annual, [])
    expect(term).toEqual({
      kind: 'annual',
      from: '2026-09-12',
      to: '2027-09-11',
      monthlyPricePaise: 1_000_000,
      grossPaise: 12_000_000,
      discountPct: 10,
      amountPaise: 10_800_000,
    })
    expect(subscriptionLine('2026-09', term as never).description).toBe(
      'ZoCampus subscription, annual prepay, 12 Sep 2026 to 11 Sep 2027: 12 months at ₹10,000.00 a month, less 10% annual prepay discount (₹12,000.00)',
    )
    const covered = [{ from: '2026-09-12', to: '2027-09-11' }]
    // The months inside the term carry no subscription.
    expect(subscriptionCharge('2026-10', { from: '2026-10-01', to: '2026-10-31' }, annual, covered)).toEqual({
      kind: 'covered',
    })
    expect(subscriptionCharge('2027-08', { from: '2027-08-01', to: '2027-08-31' }, annual, covered)).toEqual({
      kind: 'covered',
    })
    // Months issued out of order: a later invoice already covers part of what would be this term. Never twice.
    expect(
      subscriptionCharge('2026-09', { from: '2026-09-12', to: '2026-09-30' }, annual, [
        { from: '2026-10-01', to: '2027-09-30' },
      ]),
    ).toEqual({
      kind: 'conflict',
      from: '2026-09-12',
      to: '2027-09-11',
      coveredFrom: '2026-10-01',
      coveredTo: '2027-09-30',
    })
    // The month the term ends in starts the next one, the day after.
    expect(subscriptionCharge('2027-09', { from: '2027-09-01', to: '2027-09-30' }, annual, covered)).toMatchObject({
      kind: 'annual',
      from: '2027-09-12',
      to: '2028-09-11',
    })
  })
})

describe('messaging lines', () => {
  it('one line per channel that billed something, for exactly what the closed month billed', () => {
    const channels = emptyChannels()
    channels.sms = { messages: 1_240, costPaise: 24_800, billedPaise: 29_760 }
    channels.whatsapp = { messages: 300, costPaise: 3_900, billedPaise: 4_800 }
    channels.push = { messages: 5_000, costPaise: 0, billedPaise: 0 }
    const lines = messagingLines('2026-09', channels)
    expect(lines.map((l) => [l.channel, l.taxablePaise])).toEqual([
      ['sms', 29_760],
      ['whatsapp', 4_800],
    ])
    expect(lines[0]!.description).toBe(
      'SMS messages sent in September 2026: 1,240 sent, billed at provider cost plus markup',
    )
    expect(messagingLines('2026-09', emptyChannels())).toEqual([])
    // Billing began mid-month: the line says which days it bills.
    expect(messagingLines('2026-09', channels, '2026-09-12')[0]!.description).toBe(
      'SMS messages sent from 12 Sep 2026 to 30 Sep 2026: 1,240 sent, billed at provider cost plus markup',
    )
    expect(messagingLines('2026-09', channels, '2026-09-01')[0]!.description).toMatch(/sent in September 2026/)
  })
})

describe('credit notes', () => {
  const line = (over: Partial<CreditableLine> = {}): CreditableLine => ({
    taxablePaise: 633_333,
    cgstPaise: 57_000,
    sgstPaise: 57_000,
    igstPaise: 0,
    totalPaise: 747_333,
    rateBp: 1800,
    credited: { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 },
    ...over,
  })

  it('a full credit reverses the line to the paisa', () => {
    expect(creditForLine(line(), 633_333, 'intra_state')).toEqual({
      taxablePaise: 633_333,
      cgstPaise: 57_000,
      sgstPaise: 57_000,
      igstPaise: 0,
      totalPaise: 747_333,
    })
  })

  it('a part credit is taxed at the line’s rate with the same rounding', () => {
    expect(creditForLine(line(), 100_000, 'intra_state')).toEqual({
      taxablePaise: 100_000,
      cgstPaise: 9_000,
      sgstPaise: 9_000,
      igstPaise: 0,
      totalPaise: 118_000,
    })
  })

  it('part credits never add up to more tax than the line carried, and the last one takes exactly what is left', () => {
    // Three lines of 5 paise each would round to 0 tax each; the invoice line of 15 paise carried 1 paisa of each.
    const small = line({ taxablePaise: 15, cgstPaise: 1, sgstPaise: 1, totalPaise: 17 })
    const first = creditForLine(small, 5, 'intra_state')
    expect(first).toEqual({ taxablePaise: 5, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 5 })
    const second = creditForLine({ ...small, credited: first }, 5, 'intra_state')
    const third = creditForLine({ ...small, credited: sumLines([first, second]) }, 5, 'intra_state')
    expect(third).toEqual({ taxablePaise: 5, cgstPaise: 1, sgstPaise: 1, igstPaise: 0, totalPaise: 7 })
    expect(sumLines([first, second, third])).toEqual({
      taxablePaise: 15,
      cgstPaise: 1,
      sgstPaise: 1,
      igstPaise: 0,
      totalPaise: 17,
    })
    // A part credit whose own rounding would exceed what is left is capped at what is left.
    const odd = line({
      taxablePaise: 100,
      cgstPaise: 9,
      sgstPaise: 9,
      totalPaise: 118,
      credited: { taxablePaise: 45, cgstPaise: 4, sgstPaise: 4, igstPaise: 0, totalPaise: 53 },
    })
    expect(creditForLine(odd, 50, 'intra_state')).toMatchObject({ cgstPaise: 5, sgstPaise: 5 })
    const tight = line({
      taxablePaise: 100,
      cgstPaise: 9,
      sgstPaise: 9,
      totalPaise: 118,
      credited: { taxablePaise: 50, cgstPaise: 5, sgstPaise: 5, igstPaise: 0, totalPaise: 60 },
    })
    expect(creditForLine(tight, 49, 'intra_state')).toMatchObject({ cgstPaise: 4, sgstPaise: 4 })
    expect(
      creditForLine(
        { ...tight, credited: { taxablePaise: 99, cgstPaise: 9, sgstPaise: 9, igstPaise: 0, totalPaise: 117 } },
        1,
        'intra_state',
      ),
    ).toEqual({
      taxablePaise: 1,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      totalPaise: 1,
    })
  })

  it('refuses nothing, and more than is left', () => {
    expect(() => creditForLine(line(), 0, 'intra_state')).toThrow(RangeError)
    expect(() => creditForLine(line(), 633_334, 'intra_state')).toThrow(RangeError)
    const half = line({
      credited: { taxablePaise: 600_000, cgstPaise: 54_000, sgstPaise: 54_000, igstPaise: 0, totalPaise: 708_000 },
    })
    expect(() => creditForLine(half, 33_334, 'intra_state')).toThrow(RangeError)
    expect(creditForLine(half, 33_333, 'intra_state')).toMatchObject({
      cgstPaise: 3_000,
      sgstPaise: 3_000,
      totalPaise: 39_333,
    })
  })

  it('IGST lines credit IGST', () => {
    const inter = line({ cgstPaise: 0, sgstPaise: 0, igstPaise: 114_000 })
    expect(creditForLine(inter, 100_000, 'inter_state')).toMatchObject({
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 18_000,
      totalPaise: 118_000,
    })
    expect(creditForLine(inter, 633_333, 'inter_state')).toMatchObject({ igstPaise: 114_000, totalPaise: 747_333 })
  })
})

describe('where an invoice stands', () => {
  const base = { totalPaise: 1_180_000, creditedPaise: 0, paidPaise: 0, dueOn: '2026-10-17', graceDays: 7 }

  it('is derived from the total, the credit notes and the payments', () => {
    expect(invoiceBalance({ ...base, today: '2026-10-02' })).toMatchObject({
      standing: 'unpaid',
      netPaise: 1_180_000,
      outstandingPaise: 1_180_000,
      creditDuePaise: 0,
      graceEndsOn: '2026-10-24',
      daysOverdue: 0,
      graceOver: false,
    })
    expect(invoiceBalance({ ...base, paidPaise: 500_000, today: '2026-10-17' })).toMatchObject({
      standing: 'part_paid',
      outstandingPaise: 680_000,
    })
    expect(invoiceBalance({ ...base, paidPaise: 1_180_000, today: '2026-12-01' })).toMatchObject({
      standing: 'paid',
      outstandingPaise: 0,
      graceOver: false,
    })
    expect(
      invoiceBalance({ ...base, creditedPaise: 180_000, paidPaise: 1_000_000, today: '2026-12-01' }),
    ).toMatchObject({ standing: 'paid', netPaise: 1_000_000 })
    expect(invoiceBalance({ ...base, creditedPaise: 1_180_000, today: '2026-12-01' })).toMatchObject({
      standing: 'credited',
      outstandingPaise: 0,
    })
  })

  it('is overdue the day after the due date, and the grace period ends a set number of days later', () => {
    expect(invoiceBalance({ ...base, today: '2026-10-17' }).standing).toBe('unpaid')
    const late = invoiceBalance({ ...base, today: '2026-10-18' })
    expect(late).toMatchObject({ standing: 'overdue', daysOverdue: 1, graceOver: false })
    expect(invoiceBalance({ ...base, today: '2026-10-24' }).graceOver).toBe(false)
    expect(invoiceBalance({ ...base, today: '2026-10-25' })).toMatchObject({
      standing: 'overdue',
      daysOverdue: 8,
      graceOver: true,
    })
    const part = invoiceBalance({ ...base, paidPaise: 1, today: '2026-10-25' })
    expect(standingText(part)).toBe('Overdue · part paid')
    expect(standingText(late)).toBe('Overdue')
    expect(standingText(invoiceBalance({ ...base, paidPaise: 1, today: '2026-10-02' }))).toBe('Part paid')
  })

  it('a credit note after payment leaves a credit due to the school, never a negative balance', () => {
    expect(
      invoiceBalance({ ...base, paidPaise: 1_180_000, creditedPaise: 118_000, today: '2026-11-01' }),
    ).toMatchObject({
      standing: 'paid',
      outstandingPaise: 0,
      creditDuePaise: 118_000,
    })
    expect(
      invoiceBalance({ ...base, paidPaise: 500_000, creditedPaise: 1_180_000, today: '2026-11-01' }),
    ).toMatchObject({
      standing: 'credited',
      creditDuePaise: 500_000,
    })
  })
})

describe('revenue by month', () => {
  it('a monthly line belongs to its month in full', () => {
    const line = { netTaxablePaise: 633_333, coverFrom: '2026-09-12', coverTo: '2026-09-30' }
    expect(recognisedInMonth(line, '2026-09')).toBe(633_333)
    expect(recognisedInMonth(line, '2026-08')).toBe(0)
    expect(recognisedInMonth(line, '2026-10')).toBe(0)
  })

  it('an annual line is spread by days, and its months add up to it exactly', () => {
    const line = { netTaxablePaise: 10_800_001, coverFrom: '2026-09-12', coverTo: '2027-09-11' }
    const months = [
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
      '2027-03',
      '2027-04',
      '2027-05',
      '2027-06',
      '2027-07',
      '2027-08',
      '2027-09',
      '2027-10',
    ]
    const parts = months.map((m) => recognisedInMonth(line, m))
    expect(parts[0]).toBe(0)
    expect(parts.at(-1)).toBe(0)
    expect(parts.reduce((a, b) => a + b, 0)).toBe(10_800_001)
    // September 2026 has 19 of the 365 days.
    expect(parts[1]).toBe(divideHalfUp(10_800_001n * 19n, 365n))
    expect(recognisedInMonth({ ...line, netTaxablePaise: 0 }, '2026-10')).toBe(0)
  })
})

describe('supplier settings', () => {
  it('nothing can be issued until the required details are in', () => {
    expect(supplierMissing(null)).toContain('GSTIN')
    expect(supplierMissing(supplier())).toEqual([])
    expect(supplierMissing(supplier({ gstin: null, bankIfsc: null }))).toEqual(['GSTIN', 'IFSC'])
    // Optional: trade name, phone, branch.
    expect(supplierMissing(supplier({ tradeName: null, phone: null, bankBranch: null }))).toEqual([])
  })

  it('checks the GSTIN’s format, check digit and state, and the other formats', () => {
    expect(supplierFieldProblems(supplier())).toEqual({})
    expect(supplierFieldProblems(supplier({ gstin: '29ZZZZZ9999Z1Z5' })).gstin).toMatch(/check digit/)
    expect(supplierFieldProblems(supplier({ gstin: '29ZZZZZ9999Z1Z' })).gstin).toMatch(/15 characters/)
    expect(supplierFieldProblems(supplier({ gstin: '27ZZZZZ9999Z1Z8' })).gstin).toMatch(
      /registered in Maharashtra \(27\), not Karnataka \(29\)/,
    )
    expect(supplierFieldProblems(supplier({ state: 'Atlantis' })).state).toBeDefined()
    expect(supplierFieldProblems(supplier({ pincode: '56001' })).pincode).toBeDefined()
    expect(supplierFieldProblems(supplier({ bankIfsc: 'XXXX1000000' })).bankIfsc).toBeDefined()
    expect(supplierFieldProblems(supplier({ bankAccountNumber: '12AB' })).bankAccountNumber).toBeDefined()
    expect(supplierFieldProblems(supplier({ sacSubscription: '123456' })).sacSubscription).toBeDefined()
    expect(supplierFieldProblems(supplier({ sacMessaging: '9983' })).sacMessaging).toBeDefined()
    expect(supplierFieldProblems(supplier({ email: 'accounts' })).email).toBeDefined()
    expect(supplierFieldProblems(supplier({ paymentTermsDays: 91 })).paymentTermsDays).toBeDefined()
    expect(supplierFieldProblems(supplier({ graceDays: -1 })).graceDays).toBeDefined()
    expect(supplierMissing(supplier({ gstin: '29ZZZZZ9999Z1Z5' }))[0]).toMatch(/^GSTIN: /)
  })

  it('tidies what was typed', () => {
    const tidy = tidySupplier(
      supplier({
        gstin: ' 29zzzzz9999z1z4 ',
        tradeName: '  ',
        bankIfsc: 'xxxx0000000',
        bankAccountNumber: '0000 0000 0000',
        email: 'Accounts@Example.Invalid',
      }),
    )
    expect(tidy).toMatchObject({
      gstin: '29ZZZZZ9999Z1Z4',
      tradeName: null,
      bankIfsc: 'XXXX0000000',
      bankAccountNumber: '000000000000',
      email: 'accounts@example.invalid',
    })
    expect(panOfGstin('29ZZZZZ9999Z1Z4')).toBe('ZZZZZ9999Z')
  })
})

describe('amounts typed in the console', () => {
  it('parses rupees with at most two decimals', () => {
    expect(parseBillingRupees('11,800')).toBe(1_180_000)
    expect(parseBillingRupees('₹11,800.5')).toBe(1_180_050)
    expect(parseBillingRupees('0.01')).toBe(1)
    expect(parseBillingRupees('1.234')).toBeNull()
    expect(parseBillingRupees('-5')).toBeNull()
    expect(parseBillingRupees('abc')).toBeNull()
    expect(parseBillingRupees('999999999')).toBeNull()
  })
})
