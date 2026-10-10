// The pure rules of online payment (Prompt 19; shared/fee-online.ts) and the day's online totals.
import { describe, expect, it } from 'vitest'
import { dayTotals } from './fee-counter'
import {
  HELD_KINDS,
  keyIdMatchesMode,
  maskKeyId,
  MISMATCH_KINDS,
  MISMATCH_LABEL,
  modeOfGatewayMethod,
  orderIsOpen,
  POSTABLE_KINDS,
  ORDER_OPEN_MINUTES,
} from './fee-online'

describe('gateway key ids', () => {
  it('masks all but the prefix and the last four characters', () => {
    expect(maskKeyId('rzp_test_AbCdEfGh123456')).toBe('rzp_test_••••••••3456')
    expect(maskKeyId('rzp_live_ZyXwVuTs987654')).toBe('rzp_live_••••••••7654')
    expect(maskKeyId('sim_0123456789abcdef01')).toBe('sim_••••••••ef01')
    expect(maskKeyId('abcd')).toBe('••••')
    expect(maskKeyId('rzp_test_AbCdEfGh123456')).not.toContain('AbCdEfGh')
  })

  it('a Razorpay key belongs to its mode', () => {
    expect(keyIdMatchesMode('razorpay', 'test', 'rzp_test_AbCdEfGh123456')).toBe(true)
    expect(keyIdMatchesMode('razorpay', 'live', 'rzp_live_AbCdEfGh123456')).toBe(true)
    expect(keyIdMatchesMode('razorpay', 'test', 'rzp_live_AbCdEfGh123456')).toBe(false)
    expect(keyIdMatchesMode('razorpay', 'live', 'rzp_test_AbCdEfGh123456')).toBe(false)
    expect(keyIdMatchesMode('razorpay', 'test', 'rzp_test_')).toBe(false)
    expect(keyIdMatchesMode('razorpay', 'test', 'rzp_test_has spaces 123')).toBe(false)
    expect(keyIdMatchesMode('simulated', 'test', 'sim_anything')).toBe(true)
  })
})

describe('gateway methods as payment modes', () => {
  it('UPI is UPI, cards and EMI are card, everything else is filed under net banking', () => {
    expect(modeOfGatewayMethod('upi')).toBe('upi')
    expect(modeOfGatewayMethod('card')).toBe('card')
    expect(modeOfGatewayMethod('emi')).toBe('card')
    expect(modeOfGatewayMethod('netbanking')).toBe('netbanking')
    expect(modeOfGatewayMethod('wallet')).toBe('netbanking')
    expect(modeOfGatewayMethod('paylater')).toBe('netbanking')
  })
})

describe('orders', () => {
  it('stay open for the dialog for half an hour', () => {
    const made = new Date('2026-10-02T04:30:00Z')
    expect(orderIsOpen(made, new Date(made.getTime() + (ORDER_OPEN_MINUTES - 1) * 60_000))).toBe(true)
    expect(orderIsOpen(made.toISOString(), new Date(made.getTime() + ORDER_OPEN_MINUTES * 60_000))).toBe(false)
  })
})

describe('mismatches', () => {
  it('every kind has a label, and the held kinds are the ones a payment is kept off the account for', () => {
    for (const kind of MISMATCH_KINDS) expect(MISMATCH_LABEL[kind].length).toBeGreaterThan(5)
    expect(HELD_KINDS).toEqual(['amount_mismatch', 'currency_mismatch', 'order_already_paid', 'mode_mismatch'])
    // Never postable: money that isn't rupees. (The server also refuses any order whose mode isn't the school's now.)
    expect(POSTABLE_KINDS).toEqual(['amount_mismatch', 'order_already_paid', 'mode_mismatch'])
  })
})

describe('the day’s online money', () => {
  it('is the online receipts that count, inside the digital total', () => {
    const totals = dayTotals([
      { mode: 'cash', amountPaise: 500_000, status: 'issued', channel: 'counter' },
      { mode: 'upi', amountPaise: 200_000, status: 'issued', channel: 'counter' },
      { mode: 'upi', amountPaise: 300_000, status: 'issued', channel: 'online' },
      { mode: 'netbanking', amountPaise: 100_000, status: 'issued', channel: 'online' },
      { mode: 'card', amountPaise: 900_000, status: 'cancelled', channel: 'online' },
      // A receipt from before channels were told apart counts as the counter's.
      { mode: 'card', amountPaise: 50_000, status: 'issued' },
    ])
    expect(totals).toMatchObject({
      count: 5,
      totalPaise: 1_150_000,
      cashPaise: 500_000,
      digitalPaise: 650_000,
      onlinePaise: 400_000,
      onlineCount: 2,
    })
  })
})
