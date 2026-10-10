// Prompt 18's money rules (PRD FEE-6, FEE-7), written before the rules: an approved concession comes off the unpaid
// instalments latest first; a late fee from the school's rule (per day or per week, after a grace period, skipping
// holidays, never twice for one instalment and period, up to a cap); an overpayment held as credit and used up by the
// next charge; a refund that gives money back; and the ledger still reading back to the sum of its entries.
import { describe, expect, it } from 'vitest'
import { allocateConcession, lateFeeCharges, type LateFeeRuleTerms } from '../fee-adjustments'
import {
  allocateLedger,
  allocatePayment,
  FeeRuleError,
  ledgerBalance,
  paymentPartLabel,
  type LedgerLine,
  type PlanInstalment,
} from '../fee-ledger'

const r = (rupees: number) => rupees * 100
const TERMS: PlanInstalment[] = [
  { id: 'i1', seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
  { id: 'i2', seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
  { id: 'i3', seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
]
const today = '2026-10-03'
let ids = 0
const entry = (over: Partial<LedgerLine> & Pick<LedgerLine, 'type' | 'amountPaise'>): LedgerLine => ({
  id: `e${String(++ids).padStart(4, '0')}`,
  instalmentId: null,
  effectiveOn: '2026-06-01',
  reversesEntryId: null,
  ruleId: null,
  ...over,
})
/** ₹10,000 a term. */
const terms = () => TERMS.map((t) => entry({ type: 'charge', amountPaise: r(10_000), instalmentId: t.id }))
const paid = (rupees: number, on = '2026-06-10') => entry({ type: 'payment', amountPaise: -r(rupees), effectiveOn: on })
const read = (ledger: LedgerLine[], on = today) => allocateLedger(TERMS, ledger, on)

describe('allocateConcession: off the unpaid instalments, latest first', () => {
  it('a Merit ₹5,000 on an account with every term unpaid comes off Term 3 alone', () => {
    expect(allocateConcession(read(terms()), r(5_000))).toEqual([
      { instalmentId: 'i3', seq: 3, name: 'Term 3', amountPaise: r(5_000) },
    ])
  })

  it('more than the last term owes runs back into the term before', () => {
    expect(allocateConcession(read(terms()), r(15_000))).toEqual([
      { instalmentId: 'i3', seq: 3, name: 'Term 3', amountPaise: r(10_000) },
      { instalmentId: 'i2', seq: 2, name: 'Term 2', amountPaise: r(5_000) },
    ])
  })

  it('a paid term is skipped, and a part-paid term gives only what is still unpaid', () => {
    // ₹10,000 pays Term 1, ₹14,000 more pays Term 2 and ₹4,000 of Term 3: Term 3 has ₹6,000 unpaid.
    const ledger = [...terms(), paid(10_000), paid(14_000, '2026-07-10')]
    expect(allocateConcession(read(ledger), r(8_000))).toEqual([
      { instalmentId: 'i3', seq: 3, name: 'Term 3', amountPaise: r(6_000) },
    ])
  })

  it('never more than is unpaid in all; nothing unpaid is refused', () => {
    const ledger = [...terms(), paid(25_000)]
    const parts = allocateConcession(read(ledger), r(8_000))
    expect(parts.reduce((s, p) => s + p.amountPaise, 0)).toBe(r(5_000))
    expect(() => allocateConcession(read([...terms(), paid(30_000)]), r(1_000))).toThrow(/Nothing is unpaid/)
  })

  it('a brought-forward balance and late fees are not instalments: a concession never comes off them', () => {
    const ledger = [
      ...terms(),
      paid(32_000),
      entry({ type: 'opening_balance', amountPaise: r(2_000), effectiveOn: '2026-04-01' }),
      entry({ type: 'late_fee', amountPaise: r(50), instalmentId: 'i3', effectiveOn: '2026-09-23' }),
    ]
    expect(() => allocateConcession(read(ledger), r(1_000))).toThrow(/Nothing is unpaid/)
  })

  it('refuses nothing, and part paise', () => {
    expect(() => allocateConcession(read(terms()), 0)).toThrow(FeeRuleError)
    expect(() => allocateConcession(read(terms()), 10.5)).toThrow(FeeRuleError)
  })

  it('the concession entries it gives leave the balance the sum of the ledger, lower by exactly what was applied', () => {
    const ledger = [...terms(), paid(12_000)]
    const parts = allocateConcession(read(ledger), r(15_000))
    const after = [
      ...ledger,
      ...parts.map((p) =>
        entry({ type: 'concession', amountPaise: -p.amountPaise, instalmentId: p.instalmentId, ruleId: 'merit' }),
      ),
    ]
    const reading = read(after)
    expect(reading.balancePaise).toBe(ledgerBalance(after))
    expect(reading.balancePaise).toBe(r(30_000 - 12_000 - 15_000))
    expect(reading.instalments.map((i) => [i.name, i.amountPaise, i.remainingPaise])).toEqual([
      ['Term 1', r(10_000), 0],
      ['Term 2', r(5_000), r(3_000)],
      ['Term 3', 0, 0],
    ])
  })
})

describe('overpayment held as credit (advance), used up by the next charge', () => {
  it('more than is owed: the dues are paid and the rest is an advance part', () => {
    const parts = allocatePayment(read([...terms(), paid(20_000)]), r(12_500))
    expect(parts).toEqual([
      { instalmentId: 'i3', kind: 'instalment', seq: 3, name: 'Term 3', amountPaise: r(10_000), part: false },
      { instalmentId: null, kind: 'advance', seq: 0, name: 'Advance (credit)', amountPaise: r(2_500), part: false },
    ])
    expect(parts.map(paymentPartLabel)).toEqual(['Term 3', 'Advance (credit)'])
  })

  it('nothing owed: the whole payment is an advance', () => {
    expect(allocatePayment(read([...terms(), paid(30_000)]), r(1_000))).toEqual([
      { instalmentId: null, kind: 'advance', seq: 0, name: 'Advance (credit)', amountPaise: r(1_000), part: false },
    ])
  })

  it('the credit shows on the account, and a later late fee is paid from it automatically', () => {
    const ledger = [...terms(), paid(32_000, '2026-09-01')]
    expect(read(ledger)).toMatchObject({ advancePaise: r(2_000), balancePaise: -r(2_000) })
    const later = [
      ...ledger,
      entry({ type: 'late_fee', amountPaise: r(500), instalmentId: 'i3', effectiveOn: '2026-09-23' }),
    ]
    const reading = read(later)
    expect(reading.advancePaise).toBe(r(1_500))
    expect(reading.balancePaise).toBe(-r(1_500))
    expect(reading.instalments.at(-1)).toMatchObject({
      kind: 'late_fee',
      name: 'Term 3 late fee',
      amountPaise: r(500),
      status: 'paid',
      remainingPaise: 0,
    })
  })
})

describe('late fees in the ledger read back', () => {
  it('a late fee is a due of its own after its instalment, paid oldest dues first', () => {
    const ledger = [
      ...terms(),
      entry({ type: 'late_fee', amountPaise: r(50), instalmentId: 'i1', effectiveOn: '2026-06-18' }),
      entry({ type: 'late_fee', amountPaise: r(50), instalmentId: 'i1', effectiveOn: '2026-06-19' }),
      paid(10_050, '2026-06-20'),
    ]
    const reading = read(ledger)
    expect(reading.instalments.map((i) => [i.kind, i.name, i.amountPaise, i.paidPaise])).toEqual([
      ['instalment', 'Term 1', r(10_000), r(10_000)],
      ['late_fee', 'Term 1 late fee', r(100), r(50)],
      ['instalment', 'Term 2', r(10_000), 0],
      ['instalment', 'Term 3', r(10_000), 0],
    ])
    expect(reading.annualFeePaise).toBe(r(30_000))
    expect(reading.lateFeePaise).toBe(r(100))
    expect(reading.balancePaise).toBe(ledgerBalance(ledger))
  })

  it('a reversed (waived) late fee is gone', () => {
    const fee = entry({ type: 'late_fee', amountPaise: r(50), instalmentId: 'i3', effectiveOn: '2026-09-23' })
    const ledger = [...terms(), fee, entry({ type: 'reversal', amountPaise: -r(50), reversesEntryId: fee.id })]
    expect(read(ledger).instalments.map((i) => i.name)).toEqual(['Term 1', 'Term 2', 'Term 3'])
    expect(read(ledger).lateFeePaise).toBe(0)
  })

  it('refuses a late fee for an instalment outside the plan, or a negative one', () => {
    expect(() => read([entry({ type: 'late_fee', amountPaise: 5, instalmentId: 'x' })])).toThrow(FeeRuleError)
    expect(() => read([...terms(), entry({ type: 'late_fee', amountPaise: -5, instalmentId: 'i1' })])).toThrow(
      FeeRuleError,
    )
  })
})

describe('refunds in the ledger read back', () => {
  it('refunding an advance takes the credit back to nothing', () => {
    const ledger = [...terms(), paid(32_000), entry({ type: 'refund', amountPaise: r(2_000), effectiveOn: today })]
    expect(read(ledger)).toMatchObject({ advancePaise: 0, balancePaise: 0, refundedPaise: r(2_000) })
    expect(read(ledger).instalments.every((i) => i.status === 'paid')).toBe(true)
  })

  it('money handed back for a paid term (after the day closed) opens the term again', () => {
    const ledger = [
      ...terms(),
      paid(20_000),
      paid(10_000, '2026-09-30'),
      entry({ type: 'refund', amountPaise: r(10_000), effectiveOn: today }),
    ]
    const reading = read(ledger)
    expect(reading.balancePaise).toBe(r(10_000))
    expect(reading.instalments.map((i) => [i.name, i.remainingPaise])).toEqual([
      ['Term 1', 0],
      ['Term 2', 0],
      ['Term 3', r(10_000)],
    ])
  })
})

describe('a refund comes out of the payment it gives back', () => {
  it('the father’s Term 1 payment refunded: the mother’s payment stands and pays the oldest due', () => {
    const father = entry({ type: 'payment', amountPaise: -r(10_000), effectiveOn: '2026-06-05', paymentId: 'pf' })
    const mother = entry({ type: 'payment', amountPaise: -r(10_000), effectiveOn: '2026-07-08', paymentId: 'pm' })
    const refund = entry({ type: 'refund', amountPaise: r(10_000), effectiveOn: today, refundsPaymentId: 'pf' })
    const reading = read([...terms(), father, mother, refund])
    expect(reading.balancePaise).toBe(r(20_000))
    expect(reading.instalments.map((i) => [i.name, i.remainingPaise, i.paidFrom])).toEqual([
      ['Term 1', 0, [{ entryId: mother.id, amountPaise: r(10_000) }]],
      ['Term 2', r(10_000), []],
      ['Term 3', r(10_000), []],
    ])
  })

  it('part of a payment refunded: its newest part (the advance) goes first, other payments are untouched', () => {
    const first = entry({ type: 'payment', amountPaise: -r(10_000), effectiveOn: '2026-06-05', paymentId: 'p1' })
    const firstAdvance = entry({ type: 'payment', amountPaise: -r(2_000), effectiveOn: '2026-06-05', paymentId: 'p1' })
    const later = entry({ type: 'payment', amountPaise: -r(3_000), effectiveOn: '2026-07-01', paymentId: 'p2' })
    const refund = entry({ type: 'refund', amountPaise: r(2_000), effectiveOn: today, refundsPaymentId: 'p1' })
    const reading = read([...terms(), first, firstAdvance, later, refund])
    expect(reading.instalments[1]).toMatchObject({
      name: 'Term 2',
      paidPaise: r(3_000),
      paidFrom: [{ entryId: later.id, amountPaise: r(3_000) }],
    })
    expect(reading.balancePaise).toBe(r(17_000))
  })

  it('a refund that names no payment takes the newest credit; more than its payment has left, the rest likewise', () => {
    const a = entry({ type: 'payment', amountPaise: -r(10_000), effectiveOn: '2026-06-05', paymentId: 'pa' })
    const b = entry({ type: 'payment', amountPaise: -r(10_000), effectiveOn: '2026-07-05', paymentId: 'pb' })
    const unnamed = read([...terms(), a, b, entry({ type: 'refund', amountPaise: r(12_000), effectiveOn: today })])
    expect(unnamed.instalments.map((i) => i.remainingPaise)).toEqual([r(2_000), r(10_000), r(10_000)])
    expect(unnamed.instalments[0]!.paidFrom).toEqual([{ entryId: a.id, amountPaise: r(8_000) }])
    const over = entry({ type: 'refund', amountPaise: r(12_000), effectiveOn: today, refundsPaymentId: 'pa' })
    const reading = read([...terms(), a, b, over])
    expect(reading.instalments.map((i) => i.remainingPaise)).toEqual([r(2_000), r(10_000), r(10_000)])
    expect(reading.instalments[0]!.paidFrom).toEqual([{ entryId: b.id, amountPaise: r(8_000) }])
  })
})

describe('who paid an instalment', () => {
  it('two payments for one term: each one’s share, as the ledger reads it', () => {
    const father = entry({ type: 'payment', amountPaise: -r(6_000), effectiveOn: '2026-06-05' })
    const mother = entry({ type: 'payment', amountPaise: -r(4_000), effectiveOn: '2026-06-08' })
    const reading = read([...terms(), father, mother])
    expect(reading.instalments[0]).toMatchObject({
      name: 'Term 1',
      status: 'paid',
      paidFrom: [
        { entryId: father.id, amountPaise: r(6_000) },
        { entryId: mother.id, amountPaise: r(4_000) },
      ],
    })
    expect(reading.instalments[1]!.paidFrom).toEqual([])
  })
})

describe('the ledger still adds up (property check with late fees, advances and refunds)', () => {
  it('balance = sum of the ledger = what is owed less what is held', () => {
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed % n
    }
    for (let run = 0; run < 400; run++) {
      const ledger: LedgerLine[] = terms()
      for (let k = rand(7); k > 0; k--) {
        const kind = rand(5)
        const day = `2026-0${6 + rand(4)}-1${rand(9)}`
        const inst = TERMS[rand(3)]!.id
        if (kind === 0) ledger.push(paid(rand(15_000) + 1, day))
        else if (kind === 1)
          ledger.push(entry({ type: 'late_fee', amountPaise: rand(r(500)) + 1, instalmentId: inst, effectiveOn: day }))
        else if (kind === 2)
          ledger.push(entry({ type: 'concession', amountPaise: -(rand(r(3_000)) + 1), instalmentId: inst }))
        else if (kind === 3) ledger.push(entry({ type: 'refund', amountPaise: rand(r(5_000)) + 1, effectiveOn: day }))
        else
          ledger.push(
            entry({
              type: 'opening_balance',
              amountPaise: (rand(2) ? 1 : -1) * (rand(r(4_000)) + 1),
              effectiveOn: day,
            }),
          )
      }
      if (rand(3) === 0) {
        const target = ledger[rand(ledger.length)]!
        ledger.push(entry({ type: 'reversal', amountPaise: -target.amountPaise, reversesEntryId: target.id }))
      }
      const reading = read(ledger)
      const sum = ledgerBalance(ledger)
      expect(reading.balancePaise).toBe(sum)
      expect(reading.instalments.reduce((s, i) => s + i.remainingPaise, 0) - reading.advancePaise).toBe(sum)
      expect(reading.advancePaise).toBeGreaterThanOrEqual(0)
      for (const i of reading.instalments) {
        expect(i.paidPaise + i.remainingPaise).toBe(i.amountPaise)
        expect(i.remainingPaise).toBeGreaterThanOrEqual(0)
        expect(i.paidFrom.reduce((s, p) => s + p.amountPaise, 0)).toBe(i.paidPaise)
      }
    }
  })
})

// ── Late fees ──────────────────────────────────────────────────────────────────────────────────────────────────────

const perDay: LateFeeRuleTerms = {
  kind: 'fixed',
  amountPaise: r(50),
  percentBp: null,
  per: 'day',
  graceDays: 7,
  capPaise: r(500),
  effectiveFrom: '2026-09-01',
}
const term3 = { id: 'i3', name: 'Term 3', dueDate: '2026-09-15', remainingPaise: r(10_000) }
const noHolidays = () => false

describe('lateFeeCharges: the daily rule', () => {
  it('nothing within the grace period (due 15 Sep + 7 days: the first late day is 23 Sep)', () => {
    expect(lateFeeCharges(perDay, [term3], [], '2026-09-22', noHolidays)).toEqual([])
    expect(lateFeeCharges(perDay, [term3], [], '2026-09-23', noHolidays)).toEqual([
      { instalmentId: 'i3', period: '2026-09-23', effectiveOn: '2026-09-23', amountPaise: r(50) },
    ])
  })

  it('run twice the same day: the second run finds today charged and charges nothing', () => {
    const first = lateFeeCharges(perDay, [term3], [], '2026-09-23', noHolidays)
    const charged = first.map((c) => ({
      instalmentId: c.instalmentId,
      period: c.period,
      amountPaise: c.amountPaise,
      reversed: false,
    }))
    expect(lateFeeCharges(perDay, [term3], charged, '2026-09-23', noHolidays)).toEqual([])
  })

  it('a waived (reversed) day is never charged again', () => {
    const charged = [{ instalmentId: 'i3', period: '2026-09-23', amountPaise: r(50), reversed: true }]
    expect(lateFeeCharges(perDay, [term3], charged, '2026-09-23', noHolidays)).toEqual([])
  })

  it('skips holidays, and catches up the working days a missed run left', () => {
    const holiday = (d: string) => d === '2026-09-24'
    const charged = [{ instalmentId: 'i3', period: '2026-09-23', amountPaise: r(50), reversed: false }]
    expect(lateFeeCharges(perDay, [term3], charged, '2026-09-26', holiday).map((c) => c.period)).toEqual([
      '2026-09-25',
      '2026-09-26',
    ])
    expect(lateFeeCharges(perDay, [term3], [], '2026-09-24', (d) => d === '2026-09-24').map((c) => c.period)).toEqual([
      '2026-09-23',
    ])
  })

  it('stops at the cap: the last charge is trimmed to fit, then nothing more', () => {
    const days = ['23', '24', '25', '26', '27', '28', '29', '30'].map((d) => `2026-09-${d}`).concat('2026-10-01')
    const charged = days.map((period) => ({
      instalmentId: 'i3',
      period,
      amountPaise: r(50),
      reversed: false,
    }))
    const capped = { ...perDay, capPaise: r(480) }
    expect(lateFeeCharges(capped, [term3], charged, '2026-10-03', noHolidays)).toEqual([
      { instalmentId: 'i3', period: '2026-10-02', effectiveOn: '2026-10-02', amountPaise: r(30) },
    ])
    const full = [...charged, { instalmentId: 'i3', period: '2026-10-02', amountPaise: r(30), reversed: false }]
    expect(lateFeeCharges(capped, [term3], full, '2026-10-03', noHolidays)).toEqual([])
    // A waived charge no longer counts towards the cap.
    const waived = full.map((c, i) => (i === 0 ? { ...c, reversed: true } : c))
    expect(lateFeeCharges(capped, [term3], waived, '2026-10-03', noHolidays)).toEqual([
      { instalmentId: 'i3', period: '2026-10-03', effectiveOn: '2026-10-03', amountPaise: r(50) },
    ])
  })

  it('never before the rule took effect', () => {
    const fromToday = { ...perDay, effectiveFrom: '2026-10-03' }
    expect(lateFeeCharges(fromToday, [term3], [], '2026-10-03', noHolidays).map((c) => c.period)).toEqual([
      '2026-10-03',
    ])
  })

  it('an instalment opened again (a refund, a cancelled receipt) is late from the day after, never for the days it stood paid', () => {
    const reopened = { ...term3, notBefore: '2026-10-02' }
    expect(lateFeeCharges(perDay, [reopened], [], '2026-10-03', noHolidays).map((c) => c.period)).toEqual([
      '2026-10-02',
      '2026-10-03',
    ])
    const weekly = { ...perDay, per: 'week' as const }
    // Weeks run from the first late day (23 Sep, 30 Sep, 7 Oct): the week of 30 Sep began before it was opened again.
    expect(lateFeeCharges(weekly, [reopened], [], '2026-10-06', noHolidays)).toEqual([])
    expect(lateFeeCharges(weekly, [reopened], [], '2026-10-07', noHolidays).map((c) => c.period)).toEqual([
      '2026-10-07',
    ])
  })

  it('nothing for a paid instalment, or one not yet due', () => {
    expect(lateFeeCharges(perDay, [{ ...term3, remainingPaise: 0 }], [], '2026-10-03', noHolidays)).toEqual([])
    expect(lateFeeCharges(perDay, [{ ...term3, dueDate: '2026-12-15' }], [], '2026-10-03', noHolidays)).toEqual([])
  })

  it('a percentage of what is still unpaid on the instalment', () => {
    const percent: LateFeeRuleTerms = { ...perDay, kind: 'percent', amountPaise: null, percentBp: 10, capPaise: null }
    expect(lateFeeCharges(percent, [{ ...term3, remainingPaise: r(6_000) }], [], '2026-09-23', noHolidays)).toEqual([
      { instalmentId: 'i3', period: '2026-09-23', effectiveOn: '2026-09-23', amountPaise: r(6) },
    ])
  })
})

describe('lateFeeCharges: the weekly rule', () => {
  const perWeek: LateFeeRuleTerms = { ...perDay, per: 'week', amountPaise: r(200), capPaise: null }

  it('one charge per week from the first late day, keyed by the week’s first day', () => {
    expect(lateFeeCharges(perWeek, [term3], [], '2026-10-03', noHolidays)).toEqual([
      { instalmentId: 'i3', period: '2026-09-23', effectiveOn: '2026-09-23', amountPaise: r(200) },
      { instalmentId: 'i3', period: '2026-09-30', effectiveOn: '2026-09-30', amountPaise: r(200) },
    ])
  })

  it('a week whose first day is a holiday is charged on its next working day', () => {
    const holiday = (d: string) => d === '2026-09-30' || d === '2026-10-01'
    const charged = [{ instalmentId: 'i3', period: '2026-09-23', amountPaise: r(200), reversed: false }]
    expect(lateFeeCharges(perWeek, [term3], charged, '2026-10-01', holiday)).toEqual([])
    expect(lateFeeCharges(perWeek, [term3], charged, '2026-10-02', holiday)).toEqual([
      { instalmentId: 'i3', period: '2026-09-30', effectiveOn: '2026-10-02', amountPaise: r(200) },
    ])
  })

  it('a change of rule never charges days already covered: weekly, then daily from the week’s middle', () => {
    const daily = { ...perDay, effectiveFrom: '2026-09-25', capPaise: null }
    const charged = [{ instalmentId: 'i3', period: '2026-09-23', amountPaise: r(200), reversed: false, days: 7 }]
    expect(lateFeeCharges(daily, [term3], charged, '2026-09-29', noHolidays)).toEqual([])
    expect(lateFeeCharges(daily, [term3], charged, '2026-09-30', noHolidays).map((c) => c.period)).toEqual([
      '2026-09-30',
    ])
    // Daily, then weekly with other grace days: the new weeks start after the last day charged.
    const weekly = { ...perWeek, graceDays: 3, effectiveFrom: '2026-09-01' }
    const days = [{ instalmentId: 'i3', period: '2026-09-25', amountPaise: r(50), reversed: false }]
    expect(lateFeeCharges(weekly, [term3], days, '2026-10-03', noHolidays).map((c) => c.period)).toEqual([
      '2026-09-26',
      '2026-10-03',
    ])
  })

  it('run twice in the same week: one charge', () => {
    const charged = [
      { instalmentId: 'i3', period: '2026-09-23', amountPaise: r(200), reversed: false },
      { instalmentId: 'i3', period: '2026-09-30', amountPaise: r(200), reversed: false },
    ]
    expect(lateFeeCharges(perWeek, [term3], charged, '2026-10-03', noHolidays)).toEqual([])
  })
})
