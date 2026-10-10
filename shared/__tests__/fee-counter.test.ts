// The counter's money rules (Prompt 17; PRD FEE-2, FEE-3, FEE-5): a payment split over the oldest dues first (across
// terms, part payments, a brought-forward balance), overpayment held as credit (Prompt 18), payments read back by allocateLedger, a
// cancelled receipt's reversal restoring the balance, the day's totals by mode and the deposit slip's number.
import { describe, expect, it } from 'vitest'
import { dayTotals, slipNoOf } from '../fee-counter'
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
const today = '2026-09-10'
let ids = 0
const entry = (over: Partial<LedgerLine> & Pick<LedgerLine, 'type' | 'amountPaise'>): LedgerLine => ({
  id: `e${String(++ids).padStart(4, '0')}`,
  instalmentId: null,
  effectiveOn: '2026-06-01',
  reversesEntryId: null,
  ruleId: null,
  ...over,
})
/** Rahul: ₹20,000 a term. */
const rahul = () => TERMS.map((t) => entry({ type: 'charge', amountPaise: r(20_000), instalmentId: t.id }))

/** The entries collectPayment writes for a payment: one per part, on the day. */
function pay(ledger: LedgerLine[], amountPaise: number, on = today): LedgerLine[] {
  const parts = allocatePayment(allocateLedger(TERMS, ledger, on), amountPaise)
  return parts.map((p) =>
    entry({ type: 'payment', amountPaise: -p.amountPaise, instalmentId: p.instalmentId, effectiveOn: on }),
  )
}

describe('allocatePayment: the oldest dues first', () => {
  it('Rahul pays Term 3 in full: one part, Term 3', () => {
    const ledger = [
      ...rahul(),
      entry({ type: 'imported_payment', amountPaise: -r(20_000), effectiveOn: '2026-06-10' }),
      entry({ type: 'imported_payment', amountPaise: -r(20_000), effectiveOn: '2026-07-10' }),
    ]
    const parts = allocatePayment(allocateLedger(TERMS, ledger, today), r(20_000))
    expect(parts).toEqual([
      { instalmentId: 'i3', kind: 'instalment', seq: 3, name: 'Term 3', amountPaise: r(20_000), part: false },
    ])
    expect(parts.map(paymentPartLabel)).toEqual(['Term 3'])
  })

  it('across terms: what is overdue first, then the next term, and a part of it', () => {
    const ledger = [...rahul(), entry({ type: 'imported_payment', amountPaise: -r(20_000), effectiveOn: '2026-06-10' })]
    const parts = allocatePayment(allocateLedger(TERMS, ledger, today), r(25_000))
    expect(parts.map((p) => [paymentPartLabel(p), p.amountPaise])).toEqual([
      ['Term 2', r(20_000)],
      ['Term 3 (part)', r(5_000)],
    ])
  })

  it('a part payment, then the rest: the second finishes the same term', () => {
    let ledger = rahul()
    ledger = [...ledger, ...pay(ledger, r(5_000))]
    const read = allocateLedger(TERMS, ledger, today)
    expect(read.instalments[0]).toMatchObject({ name: 'Term 1', paidPaise: r(5_000), remainingPaise: r(15_000) })
    const parts = allocatePayment(read, r(15_000))
    expect(parts.map((p) => [paymentPartLabel(p), p.amountPaise])).toEqual([['Term 1', r(15_000)]])
    ledger = [...ledger, ...pay(ledger, r(15_000))]
    expect(allocateLedger(TERMS, ledger, today).instalments[0]).toMatchObject({ status: 'paid', paidOn: today })
    expect(ledgerBalance(ledger)).toBe(r(40_000))
  })

  it('a brought-forward balance is paid before the terms', () => {
    const ledger = [...rahul(), entry({ type: 'opening_balance', amountPaise: r(3_000), effectiveOn: '2026-04-01' })]
    const parts = allocatePayment(allocateLedger(TERMS, ledger, today), r(5_000))
    expect(parts.map((p) => [p.instalmentId, paymentPartLabel(p), p.amountPaise])).toEqual([
      [null, 'Brought forward', r(3_000)],
      ['i1', 'Term 1 (part)', r(2_000)],
    ])
  })

  it('more than is owed is held as credit (Prompt 18); nothing and part paise are refused', () => {
    const read = allocateLedger(TERMS, rahul(), today)
    expect(allocatePayment(read, r(60_000) + 1).at(-1)).toMatchObject({ kind: 'advance', amountPaise: 1 })
    expect(() => allocatePayment(read, 0)).toThrow(FeeRuleError)
    expect(() => allocatePayment(read, 10.5)).toThrow(FeeRuleError)
    const paid = [...rahul(), entry({ type: 'imported_payment', amountPaise: -r(60_000) })]
    expect(allocatePayment(allocateLedger(TERMS, paid, today), r(1))).toEqual([
      expect.objectContaining({ kind: 'advance', amountPaise: r(1) }),
    ])
    expect(allocatePayment(read, r(60_000)).reduce((s, p) => s + p.amountPaise, 0)).toBe(r(60_000))
  })
})

describe('payments in the ledger read back', () => {
  it('payment entries are credits: the balance is the sum of the ledger and the terms read paid', () => {
    let ledger = rahul()
    ledger = [...ledger, ...pay(ledger, r(45_000))]
    const read = allocateLedger(TERMS, ledger, today)
    expect(read.balancePaise).toBe(r(15_000))
    expect(read.balancePaise).toBe(ledgerBalance(ledger))
    expect(read.instalments.map((i) => [i.status, i.remainingPaise])).toEqual([
      ['paid', 0],
      ['paid', 0],
      ['due', r(15_000)],
    ])
  })

  it('cancelling a receipt (reversing its entries) restores the balance; a later payment moves to the older due', () => {
    let ledger = rahul()
    const first = pay(ledger, r(20_000), '2026-06-10')
    ledger = [...ledger, ...first]
    const second = pay(ledger, r(20_000), '2026-07-10')
    ledger = [...ledger, ...second]
    const before = allocateLedger(TERMS, ledger, today).balancePaise
    const reversals = first.map((e) =>
      entry({ type: 'reversal', amountPaise: -e.amountPaise, reversesEntryId: e.id, effectiveOn: today }),
    )
    ledger = [...ledger, ...reversals]
    const read = allocateLedger(TERMS, ledger, today)
    expect(read.balancePaise).toBe(before + r(20_000))
    expect(read.balancePaise).toBe(ledgerBalance(ledger))
    // The July payment now pays Term 1 (oldest first); Term 2 is owed again.
    expect(read.instalments.map((i) => i.status)).toEqual(['paid', 'overdue', 'due'])
  })
})

describe('day-end totals', () => {
  const receipt = (
    mode: 'cash' | 'cheque' | 'dd' | 'upi' | 'card',
    rupees: number,
    status: 'issued' | 'cancelled' = 'issued',
  ) => ({
    mode,
    amountPaise: r(rupees),
    status,
  })

  it('totals by mode, expected cash, cheques and DDs to deposit, digital; cancelled receipts don’t count', () => {
    const t = dayTotals([
      receipt('cash', 20_000),
      receipt('cash', 5_000),
      receipt('cheque', 15_000),
      receipt('dd', 10_000),
      receipt('upi', 3_000),
      receipt('card', 2_000),
      receipt('cash', 9_000, 'cancelled'),
    ])
    expect(t.count).toBe(6)
    expect(t.totalPaise).toBe(r(55_000))
    expect(t.cashPaise).toBe(r(25_000))
    expect(t.cashCount).toBe(2)
    expect(t.instrumentsPaise).toBe(r(25_000))
    expect(t.instrumentCount).toBe(2)
    expect(t.digitalPaise).toBe(r(5_000))
    expect(t.byMode.map((m) => m.mode)).toEqual(['cash', 'cheque', 'dd', 'upi', 'card', 'netbanking'])
    expect(t.byMode.reduce((s, m) => s + m.amountPaise, 0)).toBe(t.totalPaise)
  })

  it('an empty day is all zeros; the slip number is DS-YYMMDD', () => {
    expect(dayTotals([])).toMatchObject({ count: 0, totalPaise: 0, cashPaise: 0, digitalPaise: 0 })
    expect(slipNoOf('2026-09-10')).toBe('DS-260910')
  })
})
