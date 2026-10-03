// The fee money rules (Prompt 16; PRD FEE-1, FEE-2): which heads a student pays, the sibling rule, how the annual fee
// is split into instalments and charged to the ledger, and how the ledger is read back (balances and instalment dues,
// payments to the oldest dues first). Written before the rules.
import { describe, expect, it } from 'vitest'
import {
  accountHeads,
  allocateLedger,
  FeeRuleError,
  instalmentLines,
  ledgerBalance,
  percentConcession,
  siblingDiscountees,
  splitEvenly,
  splitPlan,
  type FeeHeadLine,
  type LedgerLine,
  type PlanInstalment,
} from '../fee-ledger'

const RUPEE = 100
const r = (rupees: number) => rupees * RUPEE

const head = (name: string, rupees: number, over: Partial<FeeHeadLine> = {}): FeeHeadLine => ({
  name,
  category: name === 'Tuition' ? 'tuition' : name === 'Transport' ? 'transport' : 'other',
  amountPaise: r(rupees),
  frequency: 'termly',
  ...over,
})

/** The demo school's Class 10 and Class 6 structures (src/mock/data/school.ts). */
const CLASS_10 = [head('Tuition', 40_000), head('Transport', 10_000), head('Activities', 5_000), head('Exam', 5_000)]
const CLASS_6 = [head('Tuition', 30_000), head('Transport', 10_000), head('Activities', 4_500), head('Exam', 3_500)]
const TERMS: PlanInstalment[] = [
  { id: 'i1', seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
  { id: 'i2', seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
  { id: 'i3', seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
]
const SIBLING = { percentBp: 1_000, capPaise: r(3_000), appliesTo: 'tuition' as const }

let ids = 0
const entry = (over: Partial<LedgerLine> & Pick<LedgerLine, 'type' | 'amountPaise'>): LedgerLine => ({
  id: `e${++ids}`,
  instalmentId: null,
  effectiveOn: '2026-06-01',
  reversesEntryId: null,
  ruleId: null,
  ...over,
})

/** The ledger entries generation writes for one account (charges, then concessions, per instalment). */
function charged(heads: FeeHeadLine[], concessions: { name: string; amountPaise: number }[] = []): LedgerLine[] {
  return instalmentLines(
    heads,
    TERMS,
    concessions.map((c) => ({ ...c, ruleId: c.name })),
  ).flatMap((line) => [
    ...(line.chargePaise
      ? [entry({ type: 'charge', amountPaise: line.chargePaise, instalmentId: line.instalmentId })]
      : []),
    ...line.concessions
      .filter((c) => c.amountPaise)
      .map((c) =>
        entry({ type: 'concession', amountPaise: -c.amountPaise, instalmentId: line.instalmentId, ruleId: c.ruleId }),
      ),
  ])
}

describe('accountHeads: what a student pays', () => {
  it('a bus user pays every head; transport at their route’s fee', () => {
    expect(accountHeads(CLASS_10, r(10_000)).map((h) => h.amountPaise)).toEqual([
      r(40_000),
      r(10_000),
      r(5_000),
      r(5_000),
    ])
    expect(accountHeads(CLASS_10, r(14_000)).find((h) => h.category === 'transport')?.amountPaise).toBe(r(14_000))
  })

  it('a student who doesn’t ride the bus pays no transport', () => {
    expect(accountHeads(CLASS_10, null).map((h) => h.name)).toEqual(['Tuition', 'Activities', 'Exam'])
  })

  it('a bus user in a class whose structure has no transport head gets one at the route’s fee', () => {
    const heads = accountHeads([head('Tuition', 20_000)], r(9_000))
    expect(heads).toEqual([
      head('Tuition', 20_000),
      { name: 'Transport', category: 'transport', amountPaise: r(9_000), frequency: 'termly' },
    ])
  })
})

describe('percentConcession: the sibling rule (10% of tuition, capped at ₹3,000)', () => {
  it('takes 10% of tuition', () => {
    expect(percentConcession(SIBLING, [head('Tuition', 26_000), head('Exam', 3_000)])).toBe(r(2_600))
  })

  it('caps it at ₹3,000', () => {
    expect(percentConcession(SIBLING, CLASS_10)).toBe(r(3_000)) // 10% of ₹40,000 is ₹4,000
    expect(percentConcession(SIBLING, CLASS_6)).toBe(r(3_000)) // exactly ₹3,000: Ananya
  })

  it('is configurable per school: another percentage and cap, or no cap, or all heads', () => {
    expect(percentConcession({ percentBp: 500, capPaise: r(1_500), appliesTo: 'tuition' }, CLASS_10)).toBe(r(1_500))
    expect(percentConcession({ percentBp: 500, capPaise: null, appliesTo: 'tuition' }, CLASS_10)).toBe(r(2_000))
    expect(percentConcession({ percentBp: 1_000, capPaise: null, appliesTo: 'all' }, CLASS_10)).toBe(r(6_000))
  })

  it('rounds to the paisa, and is nothing without a tuition head', () => {
    expect(percentConcession({ percentBp: 333, capPaise: null, appliesTo: 'tuition' }, [head('Tuition', 1_001)])).toBe(
      3_333,
    )
    expect(percentConcession(SIBLING, [head('Exam', 3_000)])).toBe(0)
  })
})

describe('siblingDiscountees: every child but the eldest in a family', () => {
  const kid = (id: string, dob: string, guardianIds: string[], classOrder = 0, admissionNo = id) => ({
    id,
    dob,
    guardianIds,
    classOrder,
    admissionNo,
  })

  it('Rahul (the elder) pays in full; Ananya gets the discount', () => {
    const found = siblingDiscountees([
      kid('rahul', '2010-09-04', ['suresh', 'kavita'], 10),
      kid('ananya', '2015-01-23', ['suresh', 'kavita'], 6),
      kid('only-child', '2012-01-01', ['someone'], 8),
    ])
    expect([...found]).toEqual(['ananya'])
  })

  it('a family is everyone linked through any shared guardian', () => {
    const found = siblingDiscountees([
      kid('a', '2010-01-01', ['mother']),
      kid('b', '2012-01-01', ['mother', 'father']),
      kid('c', '2014-01-01', ['father']),
    ])
    expect([...found].sort()).toEqual(['b', 'c'])
  })

  it('twins: the higher class, then the admission number, decides', () => {
    expect([...siblingDiscountees([kid('x', '2012-05-05', ['g'], 7), kid('y', '2012-05-05', ['g'], 8)])]).toEqual(['x'])
    expect([
      ...siblingDiscountees([kid('x', '2012-05-05', ['g'], 7, 'A-2'), kid('y', '2012-05-05', ['g'], 7, 'A-1')]),
    ]).toEqual(['x'])
  })
})

describe('splitPlan and splitEvenly', () => {
  it('splits into ₹100 parts with the rest on the last', () => {
    expect(splitPlan(r(60_000), 3)).toEqual([r(20_000), r(20_000), r(20_000)])
    expect(splitPlan(r(55_000), 3)).toEqual([r(18_300), r(18_300), r(18_400)])
    expect(splitPlan(r(52_500), 3)).toEqual([r(17_500), r(17_500), r(17_500)])
  })

  it('never leaves the last part negative, and always adds up', () => {
    for (const total of [0, 1, 99, 160 * RUPEE, 250 * RUPEE, 10_001, 999_999, r(1_00_000) + 7]) {
      for (const n of [1, 2, 3, 4, 12]) {
        const parts = splitPlan(total, n)
        expect(parts).toHaveLength(n)
        expect(parts.reduce((s, p) => s + p, 0)).toBe(total)
        expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true)
      }
    }
  })

  it('splitEvenly keeps paise exact', () => {
    expect(splitEvenly(r(3_000), 3)).toEqual([r(1_000), r(1_000), r(1_000)])
    expect(splitEvenly(r(5_000), 3)).toEqual([166_666, 166_666, 166_668])
    expect(splitEvenly(0, 3)).toEqual([0, 0, 0])
  })
})

describe('instalmentLines: the annual fee in instalments', () => {
  it('Rahul: ₹60,000 in three terms of ₹20,000', () => {
    const lines = instalmentLines(CLASS_10, TERMS, [])
    expect(lines.map((l) => l.netPaise)).toEqual([r(20_000), r(20_000), r(20_000)])
    expect(lines.map((l) => l.chargePaise)).toEqual([r(20_000), r(20_000), r(20_000)])
  })

  it('Ananya: ₹48,000 less the ₹3,000 sibling discount is three terms of ₹15,000', () => {
    const lines = instalmentLines(CLASS_6, TERMS, [
      { ruleId: 'sibling', name: 'Sibling discount', amountPaise: r(3_000) },
    ])
    expect(lines.map((l) => l.netPaise)).toEqual([r(15_000), r(15_000), r(15_000)])
    expect(lines.map((l) => l.chargePaise)).toEqual([r(16_000), r(16_000), r(16_000)])
    expect(lines.map((l) => l.concessions[0]!.amountPaise)).toEqual([r(1_000), r(1_000), r(1_000)])
  })

  it('charges add up to the heads and concessions to the concessions, to the paisa', () => {
    const concessions = [
      { ruleId: 'merit', name: 'Merit scholarship', amountPaise: r(5_000) },
      { ruleId: 'sibling', name: 'Sibling discount', amountPaise: 2_601 },
    ]
    const lines = instalmentLines(CLASS_10, TERMS, concessions)
    expect(lines.reduce((s, l) => s + l.chargePaise, 0)).toBe(r(60_000))
    expect(lines.flatMap((l) => l.concessions).reduce((s, c) => s + c.amountPaise, 0)).toBe(r(5_000) + 2_601)
    expect(lines.reduce((s, l) => s + l.netPaise, 0)).toBe(r(60_000) - r(5_000) - 2_601)
    for (const l of lines) expect(l.chargePaise - l.concessions.reduce((s, c) => s + c.amountPaise, 0)).toBe(l.netPaise)
  })

  it('annual and one-time heads are billed with the first instalment', () => {
    const lines = instalmentLines(
      [head('Tuition', 30_000), head('Admission', 10_000, { frequency: 'annual' })],
      TERMS,
      [],
    )
    expect(lines.map((l) => l.netPaise)).toEqual([r(20_000), r(10_000), r(10_000)])
  })

  it('a concession larger than the fee, or no instalments, is refused', () => {
    expect(() => instalmentLines(CLASS_6, TERMS, [{ ruleId: 'x', name: 'X', amountPaise: r(50_000) }])).toThrow(
      FeeRuleError,
    )
    expect(() => instalmentLines(CLASS_6, [], [])).toThrow(FeeRuleError)
    expect(() => instalmentLines([head('Tuition', 1, { amountPaise: 1.5 })], TERMS, [])).toThrow(FeeRuleError)
  })
})

describe('the ledger read back: balance = sum of the ledger, payments to the oldest dues first', () => {
  const today = '2026-09-10'

  it('Rahul: ₹60,000 a year, ₹40,000 paid for Terms 1 and 2, ₹20,000 due on 15 Sep', () => {
    const ledger = [
      ...charged(CLASS_10),
      entry({ type: 'imported_payment', amountPaise: -r(20_000), effectiveOn: '2026-06-10' }),
      entry({ type: 'imported_payment', amountPaise: -r(20_000), effectiveOn: '2026-07-10' }),
    ]
    const read = allocateLedger(TERMS, ledger, today)
    expect(read.annualFeePaise).toBe(r(60_000))
    expect(read.paidPaise).toBe(r(40_000))
    expect(read.balancePaise).toBe(r(20_000))
    expect(read.balancePaise).toBe(ledgerBalance(ledger))
    expect(read.instalments.map((i) => [i.name, i.status, i.remainingPaise, i.paidOn])).toEqual([
      ['Term 1', 'paid', 0, '2026-06-10'],
      ['Term 2', 'paid', 0, '2026-07-10'],
      ['Term 3', 'due', r(20_000), null],
    ])
  })

  it('Ananya: ₹45,000 after the ₹3,000 sibling discount', () => {
    const read = allocateLedger(TERMS, charged(CLASS_6, [{ name: 'Sibling discount', amountPaise: r(3_000) }]), today)
    expect(read.annualFeePaise).toBe(r(45_000))
    expect(read.concessions).toEqual([{ ruleId: 'Sibling discount', amountPaise: r(3_000) }])
    expect(read.instalments.map((i) => i.amountPaise)).toEqual([r(15_000), r(15_000), r(15_000)])
    expect(read.instalments.map((i) => i.status)).toEqual(['overdue', 'overdue', 'due'])
  })

  it('a part payment keeps the instalment open with what was paid; the oldest due is paid first', () => {
    const read = allocateLedger(
      TERMS,
      [...charged(CLASS_10), entry({ type: 'imported_payment', amountPaise: -r(25_000), effectiveOn: '2026-06-05' })],
      today,
    )
    expect(read.instalments.map((i) => [i.status, i.paidPaise, i.remainingPaise])).toEqual([
      ['paid', r(20_000), 0],
      ['overdue', r(5_000), r(15_000)],
      ['due', 0, r(20_000)],
    ])
  })

  it('an opening balance is the oldest due; a negative one is an advance held as credit', () => {
    const owed = allocateLedger(
      TERMS,
      [
        ...charged(CLASS_10),
        entry({ type: 'opening_balance', amountPaise: r(4_000), effectiveOn: '2026-04-01' }),
        entry({ type: 'imported_payment', amountPaise: -r(5_000), effectiveOn: '2026-06-01' }),
      ],
      today,
    )
    expect(owed.openingBalancePaise).toBe(r(4_000))
    expect(owed.instalments[0]).toMatchObject({
      id: null,
      name: 'Brought forward',
      status: 'paid',
      paidOn: '2026-06-01',
    })
    expect(owed.instalments[1]).toMatchObject({ name: 'Term 1', paidPaise: r(1_000), status: 'overdue' })
    expect(owed.balancePaise).toBe(r(59_000))

    const advance = allocateLedger(
      TERMS,
      [...charged(CLASS_10), entry({ type: 'opening_balance', amountPaise: -r(1_000) })],
      today,
    )
    expect(advance.instalments[0]).toMatchObject({ name: 'Term 1', paidPaise: r(1_000) })
    expect(advance.balancePaise).toBe(r(59_000))

    const credit = allocateLedger(TERMS, [entry({ type: 'opening_balance', amountPaise: -r(1_000) })], today)
    expect(credit.advancePaise).toBe(r(1_000))
    expect(credit.balancePaise).toBe(-r(1_000))
  })

  it('a reversal cancels the entry it reverses', () => {
    const opening = entry({ type: 'opening_balance', amountPaise: r(4_000) })
    const ledger = [
      ...charged(CLASS_10),
      opening,
      entry({ type: 'reversal', amountPaise: -r(4_000), reversesEntryId: opening.id }),
    ]
    const read = allocateLedger(TERMS, ledger, today)
    expect(read.openingBalancePaise).toBe(0)
    expect(read.instalments.map((i) => i.name)).toEqual(['Term 1', 'Term 2', 'Term 3'])
    expect(read.balancePaise).toBe(r(60_000))
  })

  it('refuses a ledger it can’t read: a reversal of nothing, or an entry for another plan’s instalment', () => {
    expect(() =>
      allocateLedger(TERMS, [entry({ type: 'reversal', amountPaise: 5, reversesEntryId: 'nope' })], today),
    ).toThrow(FeeRuleError)
    expect(() =>
      allocateLedger(TERMS, [entry({ type: 'charge', amountPaise: 5, instalmentId: 'other' })], today),
    ).toThrow(FeeRuleError)
  })

  it('balance = sum of the ledger, whatever the mix (property check over generated ledgers)', () => {
    let seed = 42
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed % n
    }
    for (let run = 0; run < 300; run++) {
      const ledger: LedgerLine[] = charged(
        CLASS_10,
        rand(2) ? [{ name: 'Sibling discount', amountPaise: rand(r(3_000)) + 1 }] : [],
      )
      for (let k = rand(5); k > 0; k--) {
        const kind = rand(3)
        const day = `2026-0${4 + rand(5)}-1${rand(9)}`
        if (kind === 0)
          ledger.push(entry({ type: 'imported_payment', amountPaise: -(rand(r(30_000)) + 1), effectiveOn: day }))
        else
          ledger.push(
            entry({
              type: 'opening_balance',
              amountPaise: (rand(2) ? 1 : -1) * (rand(r(9_000)) + 1),
              effectiveOn: day,
            }),
          )
      }
      // Reverse one entry now and then.
      if (rand(3) === 0) {
        const target = ledger[rand(ledger.length)]!
        ledger.push(entry({ type: 'reversal', amountPaise: -target.amountPaise, reversesEntryId: target.id }))
      }
      const read = allocateLedger(TERMS, ledger, today)
      const sum = ledger.reduce((s, e) => s + e.amountPaise, 0)
      expect(read.balancePaise).toBe(sum)
      expect(read.instalments.reduce((s, i) => s + i.remainingPaise, 0) - read.advancePaise).toBe(sum)
      for (const i of read.instalments) {
        expect(i.paidPaise + i.remainingPaise).toBe(i.amountPaise)
        expect(i.remainingPaise).toBeGreaterThanOrEqual(0)
      }
    }
  })
})
