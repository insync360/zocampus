// Extra charges (Hostel, Dec 2026; docs/superpowers/specs/2026-12-16-hostel-design.md "Hostel fee"): a charge added to
// an existing account after its year's charges were raised, with its own name and due date. It is a due of its own,
// ordered with the instalments by due date, paid oldest due first like every other due, reported under its own name,
// and reversed through the ordinary reversal. An account with no extra charge reads exactly as it did before. Written
// before the rules.
import { describe, expect, it } from 'vitest'
import {
  allocateLedger,
  allocatePayment,
  FeeRuleError,
  paymentPartLabel,
  type LedgerLine,
  type PlanInstalment,
} from '../fee-ledger'
import { accountDues, dueKeyOf, headSplit, OTHER_DUES_HEAD, partKindOf } from '../fee-reports'

const r = (rupees: number) => rupees * 100
const TODAY = '2026-10-02'
const PLAN: PlanInstalment[] = [
  { id: 't1', seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
  { id: 't3', seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
]
let n = 0
const entry = (e: Partial<LedgerLine> & Pick<LedgerLine, 'type' | 'amountPaise'>): LedgerLine => ({
  id: `e${++n}`,
  instalmentId: null,
  effectiveOn: '2026-06-01',
  reversesEntryId: null,
  ...e,
})
const hostel = (over: Partial<LedgerLine> = {}) =>
  entry({
    id: 'x1',
    type: 'extra_charge',
    amountPaise: r(60_000),
    effectiveOn: '2026-09-16',
    dueOn: '2026-10-01',
    chargeName: 'Hostel fee',
    ...over,
  })
/** Term 1 paid, Term 3 owed, and the hostel fee due 1 October. */
const ledger = (): LedgerLine[] => [
  entry({ type: 'charge', amountPaise: r(15_000), instalmentId: 't1' }),
  entry({ type: 'charge', amountPaise: r(15_000), instalmentId: 't3' }),
  entry({ type: 'payment', amountPaise: -r(15_000), effectiveOn: '2026-06-05', paymentId: 'p1' }),
  hostel(),
]

describe('an extra charge is a due of its own', () => {
  it('reads three dues, the extra charge last, named and dated by itself', () => {
    const reading = allocateLedger(PLAN, ledger(), TODAY)
    expect(reading.instalments.map((i) => [i.kind, i.name, i.dueDate, i.status])).toEqual([
      ['instalment', 'Term 1', '2026-06-10', 'paid'],
      ['instalment', 'Term 3', '2026-09-15', 'overdue'],
      ['extra_charge', 'Hostel fee', '2026-10-01', 'overdue'],
    ])
    const extra = reading.instalments[2]!
    expect(extra).toMatchObject({ id: null, entryId: 'x1', amountPaise: r(60_000), remainingPaise: r(60_000) })
    expect(reading.balancePaise).toBe(r(75_000))
    // The year's fee is the plan's: the extra charge is not part of it.
    expect(reading.annualFeePaise).toBe(r(30_000))
  })

  it('a payment of ₹70,000 clears Term 3 first and the rest goes to the extra charge', () => {
    const parts = allocatePayment(allocateLedger(PLAN, ledger(), TODAY), r(70_000))
    expect(parts).toEqual([
      { instalmentId: 't3', kind: 'instalment', seq: 3, name: 'Term 3', amountPaise: r(15_000), part: false },
      { instalmentId: null, kind: 'extra_charge', seq: 4, name: 'Hostel fee', amountPaise: r(55_000), part: true },
    ])
    expect(paymentPartLabel(parts[1]!)).toBe('Hostel fee (part)')
    const after = allocateLedger(
      PLAN,
      [
        ...ledger(),
        ...parts.map((p) =>
          entry({ type: 'payment', amountPaise: -p.amountPaise, effectiveOn: TODAY, paymentId: 'p2' }),
        ),
      ],
      TODAY,
    )
    expect(after.instalments.map((i) => i.remainingPaise)).toEqual([0, 0, r(5_000)])
    expect(after.balancePaise).toBe(r(5_000))
  })

  it('is ordered with the instalments by due date: before a later instalment, after one due the same day', () => {
    const early = allocateLedger(PLAN, [...ledger().slice(0, 3), hostel({ dueOn: '2026-08-01' })], TODAY)
    expect(early.instalments.map((i) => i.name)).toEqual(['Term 1', 'Hostel fee', 'Term 3'])
    const sameDay = allocateLedger(PLAN, [...ledger().slice(0, 3), hostel({ dueOn: '2026-09-15' })], TODAY)
    expect(sameDay.instalments.map((i) => i.name)).toEqual(['Term 1', 'Term 3', 'Hostel fee'])
    // Two extra charges due the same day keep the order they were charged in.
    const two = allocateLedger(
      PLAN,
      [...ledger(), hostel({ id: 'x2', chargeName: 'Hostel fee (move)', amountPaise: r(5_000) })],
      TODAY,
    )
    expect(two.instalments.map((i) => [i.name, i.seq])).toEqual([
      ['Term 1', 1],
      ['Term 3', 3],
      ['Hostel fee', 4],
      ['Hostel fee (move)', 5],
    ])
  })

  it('is not due yet before its due date, and an advance pays it when it is read', () => {
    const reading = allocateLedger(
      PLAN,
      [
        entry({ type: 'charge', amountPaise: r(15_000), instalmentId: 't1' }),
        entry({ type: 'charge', amountPaise: r(15_000), instalmentId: 't3' }),
        entry({ type: 'payment', amountPaise: -r(40_000), effectiveOn: '2026-06-05', paymentId: 'p1' }),
        hostel({ dueOn: '2026-10-20' }),
      ],
      TODAY,
    )
    expect(reading.instalments[2]).toMatchObject({ status: 'due', paidPaise: r(10_000), remainingPaise: r(50_000) })
    expect(reading.advancePaise).toBe(0)
  })

  it('a reversal cancels it through the ordinary reversal', () => {
    const reading = allocateLedger(
      PLAN,
      [...ledger(), entry({ type: 'reversal', amountPaise: -r(60_000), reversesEntryId: 'x1', effectiveOn: TODAY })],
      TODAY,
    )
    expect(reading.instalments.map((i) => i.kind)).toEqual(['instalment', 'instalment'])
    expect(reading.balancePaise).toBe(r(15_000))
  })

  it('refuses an extra charge without its name or due date, on an instalment, or that takes money off', () => {
    const refuse = (e: LedgerLine) => expect(() => allocateLedger(PLAN, [e], TODAY)).toThrow(FeeRuleError)
    refuse(hostel({ dueOn: undefined }))
    refuse(hostel({ chargeName: '  ' }))
    refuse(hostel({ instalmentId: 't1' }))
    refuse(hostel({ amountPaise: -r(100) }))
  })
})

describe('extra charges in the reports', () => {
  it('dueKeyOf names the extra charge by its entry; accountDues lists it with no instalment', () => {
    const reading = allocateLedger(PLAN, ledger(), TODAY)
    expect(dueKeyOf(reading.instalments[2]!)).toBe('x1')
    const dues = accountDues(reading, TODAY)
    expect(dues.overdue.map((d) => [d.key, d.instalmentId, d.kind])).toEqual([
      ['t3', 't3', 'instalment'],
      ['x1', null, 'extra_charge'],
    ])
    expect(dues.overduePaise).toBe(r(75_000))
  })

  it('partKindOf labels a receipt line for an extra charge extra_charge, not brought_forward', () => {
    expect(partKindOf('Hostel fee', null, 'Hostel fee')).toBe('extra_charge')
    expect(partKindOf('Hostel fee (part)', null, 'Hostel fee')).toBe('extra_charge')
    // Lines that name no charge read as before.
    expect(partKindOf('Brought forward', null)).toBe('brought_forward')
    expect(partKindOf('Brought forward', null, null)).toBe('brought_forward')
    expect(partKindOf('Term 3', 'Term 3', null)).toBe('instalment')
  })

  it('headSplit reports an extra charge under its own name ("Hostel fee")', () => {
    const heads = [
      { name: 'Tuition', amountPaise: r(20_000) },
      { name: 'Exam', amountPaise: r(10_000) },
    ]
    expect(
      headSplit(
        [
          { kind: 'instalment', amountPaise: r(15_000) },
          { kind: 'extra_charge', name: 'Hostel fee', amountPaise: r(55_000) },
        ],
        heads,
      ),
    ).toEqual([
      { name: 'Tuition', amountPaise: r(10_000) },
      { name: 'Exam', amountPaise: r(5_000) },
      { name: 'Hostel fee', amountPaise: r(55_000) },
    ])
    // A part that lost its name (it can't happen) is still counted.
    expect(headSplit([{ kind: 'extra_charge', amountPaise: 100 }], heads)).toEqual([
      { name: OTHER_DUES_HEAD, amountPaise: 100 },
    ])
  })
})

describe('an account with no extra charge reads exactly as before', () => {
  it('every kind of entry but an extra charge: the same reading, to the field', () => {
    const plan: PlanInstalment[] = [
      { id: 'i1', seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
      { id: 'i2', seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
      { id: 'i3', seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
    ]
    const e = (id: string, l: Partial<LedgerLine> & Pick<LedgerLine, 'type' | 'amountPaise'>): LedgerLine => ({
      id,
      instalmentId: null,
      effectiveOn: '2026-06-01',
      reversesEntryId: null,
      ...l,
    })
    const entries: LedgerLine[] = [
      e('b1', { type: 'opening_balance', amountPaise: r(2_000), effectiveOn: '2026-04-01' }),
      e('c1', { type: 'charge', amountPaise: r(15_000), instalmentId: 'i1' }),
      e('c2', { type: 'charge', amountPaise: r(15_000), instalmentId: 'i2' }),
      e('c3', { type: 'charge', amountPaise: r(15_000), instalmentId: 'i3' }),
      e('k1', { type: 'concession', amountPaise: -r(1_000), instalmentId: 'i3', ruleId: 'sib' }),
      e('m1', { type: 'imported_payment', amountPaise: -r(5_000), effectiveOn: '2026-05-20' }),
      e('p1', { type: 'payment', amountPaise: -r(12_000), effectiveOn: '2026-06-09', paymentId: 'pay1' }),
      e('l1', { type: 'late_fee', amountPaise: r(500), instalmentId: 'i2', effectiveOn: '2026-07-20' }),
      e('p2', { type: 'payment', amountPaise: -r(9_000), effectiveOn: '2026-07-25', paymentId: 'pay2' }),
      e('f1', { type: 'refund', amountPaise: r(1_000), effectiveOn: '2026-08-01', refundsPaymentId: 'pay2' }),
      e('p3', { type: 'payment', amountPaise: -r(3_000), effectiveOn: '2026-08-02', paymentId: 'pay3' }),
      e('v1', { type: 'reversal', amountPaise: r(3_000), effectiveOn: '2026-08-03', reversesEntryId: 'p3' }),
    ]
    expect(allocateLedger(plan, entries, TODAY)).toMatchInlineSnapshot(`
      {
        "advancePaise": 0,
        "annualFeePaise": 4400000,
        "balancePaise": 2150000,
        "concessions": [
          {
            "amountPaise": 100000,
            "ruleId": "sib",
          },
        ],
        "instalments": [
          {
            "amountPaise": 200000,
            "dueDate": "2026-04-01",
            "id": null,
            "kind": "brought_forward",
            "name": "Brought forward",
            "paidFrom": [
              {
                "amountPaise": 200000,
                "entryId": "m1",
              },
            ],
            "paidOn": "2026-05-20",
            "paidPaise": 200000,
            "remainingPaise": 0,
            "seq": 0,
            "status": "paid",
          },
          {
            "amountPaise": 1500000,
            "dueDate": "2026-06-10",
            "id": "i1",
            "kind": "instalment",
            "name": "Term 1",
            "paidFrom": [
              {
                "amountPaise": 300000,
                "entryId": "m1",
              },
              {
                "amountPaise": 1200000,
                "entryId": "p1",
              },
            ],
            "paidOn": "2026-06-09",
            "paidPaise": 1500000,
            "remainingPaise": 0,
            "seq": 1,
            "status": "paid",
          },
          {
            "amountPaise": 1500000,
            "dueDate": "2026-07-10",
            "id": "i2",
            "kind": "instalment",
            "name": "Term 2",
            "paidFrom": [
              {
                "amountPaise": 800000,
                "entryId": "p2",
              },
            ],
            "paidOn": null,
            "paidPaise": 800000,
            "remainingPaise": 700000,
            "seq": 2,
            "status": "overdue",
          },
          {
            "amountPaise": 50000,
            "dueDate": "2026-07-20",
            "id": "i2",
            "kind": "late_fee",
            "name": "Term 2 late fee",
            "paidFrom": [],
            "paidOn": null,
            "paidPaise": 0,
            "remainingPaise": 50000,
            "seq": 2,
            "status": "overdue",
          },
          {
            "amountPaise": 1400000,
            "dueDate": "2026-09-15",
            "id": "i3",
            "kind": "instalment",
            "name": "Term 3",
            "paidFrom": [],
            "paidOn": null,
            "paidPaise": 0,
            "remainingPaise": 1400000,
            "seq": 3,
            "status": "overdue",
          },
        ],
        "lateFeePaise": 50000,
        "openingBalancePaise": 200000,
        "paidPaise": 2500000,
        "refundedPaise": 100000,
      }
    `)
  })
})
