import { describe, expect, it } from 'vitest'
import { allocateLedger, type LedgerLine, type PlanInstalment } from '../fee-ledger'
import {
  accountDues,
  ADVANCE_HEAD,
  ageingBucket,
  BROUGHT_FORWARD_HEAD,
  BROUGHT_FORWARD_KEY,
  collectionAccumulator,
  collectionTotals,
  csvCell,
  csvRow,
  daysBetween,
  exportFileName,
  headSplit,
  LATE_FEE_HEAD,
  paiseToDecimal,
  partKindOf,
  reminderDues,
  splitByWeights,
  type CollectedReceipt,
} from '../fee-reports'

const rupees = (n: number) => n * 100
const plan: PlanInstalment[] = [
  { id: 't1', seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
  { id: 't2', seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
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
const charges = () => plan.map((p) => entry({ type: 'charge', amountPaise: rupees(10_000), instalmentId: p.id }))

describe('days and ageing buckets', () => {
  it('counts whole days across months and a leap day', () => {
    expect(daysBetween('2026-09-15', '2026-10-10')).toBe(25)
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2)
    expect(daysBetween('2026-10-10', '2026-10-10')).toBe(0)
    expect(daysBetween('2026-10-10', '2026-10-09')).toBe(-1)
  })

  it('puts each edge in its bucket', () => {
    expect([1, 30, 31, 60, 61, 90, 91, 400].map(ageingBucket)).toEqual([
      '1-30',
      '1-30',
      '31-60',
      '31-60',
      '61-90',
      '61-90',
      '90+',
      '90+',
    ])
  })

  it('refuses a due that isn’t overdue', () => {
    expect(() => ageingBucket(0)).toThrow(RangeError)
    expect(() => ageingBucket(1.5)).toThrow(RangeError)
  })
})

describe('accountDues: an account’s dues from its ledger reading', () => {
  it('ages each overdue instalment by its own due date; a due on its day isn’t overdue yet', () => {
    const today = '2026-09-15'
    const dues = accountDues(allocateLedger(plan, charges(), today), today)
    // Term 1 is 97 days late, Term 2 67; Term 3 is due today.
    expect(dues.overduePaise).toBe(rupees(20_000))
    expect(dues.duePaise).toBe(rupees(30_000))
    expect(dues.ageing).toEqual({ '1-30': 0, '31-60': 0, '61-90': rupees(10_000), '90+': rupees(10_000) })
    expect(dues.since).toBe('2026-06-10')
    expect(dues.daysOverdue).toBe(97)
    expect(dues.overdue.map((d) => [d.key, d.daysOverdue])).toEqual([
      ['t1', 97],
      ['t2', 67],
    ])
    // Everything that fell due on or before today counts as billed so far.
    expect(dues.billedSoFarPaise).toBe(rupees(30_000))
    expect(dues.paidOfBilledPaise).toBe(0)
  })

  it('payments go to the oldest dues first, so the ageing moves to the newer buckets', () => {
    const today = '2026-10-10'
    const entries = [
      ...charges(),
      entry({ type: 'payment', amountPaise: -rupees(15_000), effectiveOn: '2026-07-01', paymentId: 'p1' }),
    ]
    const dues = accountDues(allocateLedger(plan, entries, today), today)
    expect(dues.overduePaise).toBe(rupees(15_000))
    expect(dues.ageing).toEqual({ '1-30': rupees(10_000), '31-60': 0, '61-90': 0, '90+': rupees(5_000) })
    expect(dues.since).toBe('2026-07-10')
    expect(dues.balancePaise).toBe(rupees(15_000))
    expect(dues.paidOfBilledPaise).toBe(rupees(15_000))
  })

  it('an instalment’s late fees share its key; a brought-forward balance has its own', () => {
    const today = '2026-10-10'
    const entries = [
      entry({ type: 'opening_balance', amountPaise: rupees(2_000), effectiveOn: '2026-04-01' }),
      ...charges(),
      entry({ type: 'late_fee', amountPaise: rupees(50), instalmentId: 't1', effectiveOn: '2026-06-20' }),
    ]
    const dues = accountDues(allocateLedger(plan, entries, today), today)
    expect(dues.overdue.map((d) => [d.kind, d.key])).toEqual([
      ['brought_forward', BROUGHT_FORWARD_KEY],
      ['instalment', 't1'],
      ['late_fee', 't1'],
      ['instalment', 't2'],
      ['instalment', 't3'],
    ])
    const allowed = reminderDues(dues)
    expect(allowed).toEqual({ ok: true, keys: [BROUGHT_FORWARD_KEY, 't1', 't2', 't3'] })
    expect(dues.overduePaise).toBe(rupees(32_050))
  })

  it('a paid-up account and one in credit are never reminded', () => {
    const today = '2026-10-10'
    const paid = [...charges(), entry({ type: 'payment', amountPaise: -rupees(30_000), paymentId: 'p1' })]
    const zero = accountDues(allocateLedger(plan, paid, today), today)
    expect(zero.balancePaise).toBe(0)
    expect(reminderDues(zero)).toEqual({ ok: false, why: 'nothing_due' })

    const over = [...charges(), entry({ type: 'payment', amountPaise: -rupees(31_000), paymentId: 'p1' })]
    const credit = accountDues(allocateLedger(plan, over, today), today)
    expect(credit.balancePaise).toBe(-rupees(1_000))
    expect(credit.creditPaise).toBe(rupees(1_000))
    expect(reminderDues(credit)).toEqual({ ok: false, why: 'nothing_due' })
  })

  it('an account that owes only what isn’t due yet is not a defaulter', () => {
    const today = '2026-06-01'
    const dues = accountDues(allocateLedger(plan, charges(), today), today)
    expect(dues.overduePaise).toBe(0)
    expect(dues.since).toBeNull()
    expect(dues.daysOverdue).toBe(0)
    expect(reminderDues(dues)).toEqual({ ok: false, why: 'not_overdue' })
    expect(dues.billedSoFarPaise).toBe(0)
  })
})

describe('splitByWeights: exact to the paisa', () => {
  it('adds up to the amount, whatever the weights', () => {
    for (const [amount, weights] of [
      [100, [1, 1, 1]],
      [1_000_001, [40_000, 10_000, 5_000, 5_000]],
      [7, [3, 0, 9]],
      [1_000_000_000, [1_000_000_000, 999_999_999, 1]],
      [0, [5, 5]],
    ] as const) {
      const parts = splitByWeights(amount, weights)
      expect(parts.reduce((s, p) => s + p, 0)).toBe(amount)
      expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true)
    }
  })

  it('gives the odd paise to the largest remainders, the earlier one on a tie', () => {
    expect(splitByWeights(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(splitByWeights(10, [1, 3])).toEqual([3, 7])
    expect(splitByWeights(500, [0, 0])).toEqual([500, 0])
  })

  it('refuses fractions and negatives', () => {
    expect(() => splitByWeights(10.5, [1])).toThrow(RangeError)
    expect(() => splitByWeights(-1, [1])).toThrow(RangeError)
    expect(() => splitByWeights(10, [])).toThrow(RangeError)
    expect(() => splitByWeights(10, [1, -1])).toThrow(RangeError)
  })
})

describe('what a receipt line paid, and its money by head', () => {
  it('reads the kind from the line and the instalment it names', () => {
    expect(partKindOf('Term 3', 'Term 3')).toBe('instalment')
    expect(partKindOf('Term 3 (part)', 'Term 3')).toBe('instalment')
    expect(partKindOf('Term 3 late fee', 'Term 3')).toBe('late_fee')
    expect(partKindOf('Term 3 late fee (part)', 'Term 3')).toBe('late_fee')
    expect(partKindOf('Brought forward', null)).toBe('brought_forward')
    expect(partKindOf('Brought forward (part)', null)).toBe('brought_forward')
    expect(partKindOf('Advance (credit)', null)).toBe('advance')
    expect(partKindOf('Refunded', null)).toBe('refund')
  })

  it('splits a term’s payment over the account’s heads and keeps the rest under their own heads', () => {
    const heads = [
      { name: 'Tuition', amountPaise: rupees(40_000) },
      { name: 'Transport', amountPaise: rupees(10_000) },
      { name: 'Activities', amountPaise: rupees(5_000) },
      { name: 'Exam', amountPaise: rupees(5_000) },
    ]
    const split = headSplit(
      [
        { kind: 'brought_forward', amountPaise: rupees(2_000) },
        { kind: 'instalment', amountPaise: rupees(20_000) },
        { kind: 'late_fee', amountPaise: rupees(150) },
        { kind: 'advance', amountPaise: rupees(850) },
      ],
      heads,
    )
    expect(Object.fromEntries(split.map((s) => [s.name, s.amountPaise]))).toEqual({
      [BROUGHT_FORWARD_HEAD]: rupees(2_000),
      Tuition: 1_333_333,
      Transport: 333_333,
      Activities: 166_667,
      Exam: 166_667,
      [LATE_FEE_HEAD]: rupees(150),
      [ADVANCE_HEAD]: rupees(850),
    })
    expect(split.reduce((s, x) => s + x.amountPaise, 0)).toBe(rupees(23_000))
  })

  it('an account with no heads still accounts for every paisa', () => {
    expect(headSplit([{ kind: 'instalment', amountPaise: 999 }], [])).toEqual([
      { name: 'Other dues', amountPaise: 999 },
    ])
  })
})

describe('collectionTotals: every view adds up to the same money', () => {
  const receipt = (r: Partial<CollectedReceipt> & Pick<CollectedReceipt, 'amountPaise'>): CollectedReceipt => ({
    issuedOn: '2026-10-09',
    mode: 'cash',
    cancelled: false,
    sectionLabel: '10-A',
    className: '10',
    heads: [{ name: 'Tuition', amountPaise: r.amountPaise }],
    ...r,
  })
  const receipts = [
    receipt({ amountPaise: rupees(10_000) }),
    receipt({ amountPaise: rupees(5_000), mode: 'upi', sectionLabel: '2-A', className: '2' }),
    receipt({
      amountPaise: rupees(7_500),
      issuedOn: '2026-10-10',
      mode: 'cheque',
      heads: [
        { name: 'Tuition', amountPaise: rupees(7_000) },
        { name: LATE_FEE_HEAD, amountPaise: rupees(500) },
      ],
    }),
    receipt({ amountPaise: rupees(99_000), cancelled: true }),
    receipt({ amountPaise: rupees(300), issuedOn: '2026-10-10', sectionLabel: null, className: null }),
  ]

  it('by day, mode, class, section and head each add up to the total; a cancelled receipt counts for nothing', () => {
    const t = collectionTotals(receipts)
    expect(t.count).toBe(4)
    expect(t.totalPaise).toBe(rupees(22_800))
    const sum = (rows: { amountPaise: number }[]) => rows.reduce((s, r) => s + r.amountPaise, 0)
    expect(t.days.reduce((s, d) => s + d.totalPaise, 0)).toBe(t.totalPaise)
    for (const view of [t.byMode, t.byClass, t.bySection, t.byHead]) expect(sum(view)).toBe(t.totalPaise)
    expect(t.days.map((d) => [d.date, d.count, d.totalPaise])).toEqual([
      ['2026-10-09', 2, rupees(15_000)],
      ['2026-10-10', 2, rupees(7_800)],
    ])
    expect(t.days[0]!.byMode).toMatchObject({ cash: rupees(10_000), upi: rupees(5_000), cheque: 0 })
    // Classes in natural order: 2 before 10.
    expect(t.byClass.map((c) => c.key)).toEqual(['2', '10', 'No class'])
    expect(t.byMode.map((m) => m.key)).toEqual(['cash', 'cheque', 'upi'])
  })

  it('says what was cancelled of each day, in none of the totals; pages add up like one list', () => {
    const acc = collectionAccumulator()
    acc.add(receipts.slice(0, 2))
    acc.add(receipts.slice(2))
    const t = acc.totals()
    expect(t).toMatchObject({ count: 4, totalPaise: rupees(22_800), cancelledCount: 1, cancelledPaise: rupees(99_000) })
    expect(t.days.map((d) => [d.date, d.totalPaise, d.cancelledCount, d.cancelledPaise])).toEqual([
      ['2026-10-09', rupees(15_000), 1, rupees(99_000)],
      ['2026-10-10', rupees(7_800), 0, 0],
    ])
    expect({ ...t, cancelledCount: undefined, cancelledPaise: undefined }).toMatchObject(collectionTotals(receipts))
    // What was cancelled after the day closed is told apart (a closed day's frozen total still has it).
    const late = collectionAccumulator()
    late.add([
      receipt({ amountPaise: 700, cancelled: true, heads: [] }),
      receipt({ amountPaise: 300, cancelled: true, cancelledAfterClose: true, heads: [] }),
    ])
    expect(late.totals().days[0]).toMatchObject({
      cancelledCount: 2,
      cancelledPaise: 1_000,
      cancelledAfterClosePaise: 300,
    })
    // A day whose only receipt was cancelled is still listed, at nothing.
    const only = collectionAccumulator()
    only.add([receipt({ amountPaise: 500, cancelled: true, heads: [] })])
    expect(only.totals().days).toEqual([
      {
        date: '2026-10-09',
        count: 0,
        totalPaise: 0,
        byMode: { cash: 0, cheque: 0, dd: 0, upi: 0, card: 0, netbanking: 0 },
        cancelledCount: 1,
        cancelledPaise: 500,
        cancelledAfterClosePaise: 0,
      },
    ])
  })

  it('refuses a receipt whose heads don’t add up to it', () => {
    expect(() =>
      collectionTotals([receipt({ amountPaise: 100, heads: [{ name: 'Tuition', amountPaise: 99 }] })]),
    ).toThrow(/add up/)
  })
})

describe('CSV cells', () => {
  it('writes paise as plain decimals', () => {
    expect(paiseToDecimal(1_840_050)).toBe('18400.50')
    expect(paiseToDecimal(5)).toBe('0.05')
    expect(paiseToDecimal(-200_000)).toBe('-2000.00')
    expect(paiseToDecimal(0)).toBe('0.00')
  })

  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('Sharma, Rahul')).toBe('"Sharma, Rahul"')
    expect(csvCell('He said "ok"')).toBe('"He said ""ok"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
    expect(csvCell(null)).toBe('')
    expect(csvRow(['a', 1, null, 'b,c'])).toBe('a,1,,"b,c"\r\n')
  })

  it('never lets a name run as a formula, and leaves numbers alone', () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"')
    expect(csvCell('+919845022187')).toBe("'+919845022187")
    expect(csvCell('@cmd')).toBe("'@cmd")
    expect(csvCell('-2000.00')).toBe('-2000.00')
    expect(csvCell('-cmd|x')).toBe("'-cmd|x")
    expect(csvCell(-5)).toBe('-5')
  })

  it('also behind leading spaces and with the full-width signs (Prompt 36), as the import report does', () => {
    expect(csvCell(' =1+1')).toBe("' =1+1")
    expect(csvCell('\u00a0=1+1')).toBe("'\u00a0=1+1")
    expect(csvCell('\uff1d1+1')).toBe("'\uff1d1+1")
    expect(csvCell('\uff0b1')).toBe("'\uff0b1")
    expect(csvCell('\uff0dcmd')).toBe("'\uff0dcmd")
    expect(csvCell('\uff20SUM(A1)')).toBe("'\uff20SUM(A1)")
    expect(csvCell('\tx')).toBe("'\tx")
    expect(csvCell('\rx')).toBe(`"'\rx"`)
    expect(csvCell('-2000.00')).toBe('-2000.00')
    expect(csvCell('A -5')).toBe('A -5')
  })

  it('names the file after the report and its dates', () => {
    expect(exportFileName('receipts', { from: '2026-04-01', to: '2026-10-10' }, '2026-10-10')).toBe(
      'fee-receipts-2026-04-01-to-2026-10-10.csv',
    )
    expect(exportFileName('dues_by_student', null, '2026-10-10')).toBe('fee-dues-by-student-2026-10-10.csv')
    expect(exportFileName('tally', { from: '2026-10-01', to: '2026-10-10' }, '2026-10-10')).toBe(
      'tally-fee-receipts-2026-10-01-to-2026-10-10.xml',
    )
  })
})
