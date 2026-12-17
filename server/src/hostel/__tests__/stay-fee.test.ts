// A stay's hostel fee (Task 9 fix): the state the website shows on a boarder, and only 'none' offers "Charge hostel
// fee" (chargeStay refuses the rest).
import { describe, expect, it } from 'vitest'
import { stayFeeOf, type StayFeeFacts } from '../stay-fee'

const base: StayFeeFacts = {
  charged: false,
  source: 'office',
  pendingPaise: null,
  pendingDueOn: null,
  pendingReason: null,
  hasAccount: true,
  liveHostelFee: false,
  chargedOnce: false,
  liveOwn: false,
}

describe('stayFeeOf', () => {
  it('charged: its own charge stands, or it was charged on another year’s account', () => {
    expect(stayFeeOf({ ...base, charged: true, chargedOnce: true, liveOwn: true, liveHostelFee: true })).toEqual({
      state: 'charged',
    })
    expect(stayFeeOf({ ...base, charged: true })).toEqual({ state: 'charged' })
  })
  it('charged: the account has the year’s hostel fee through another stay (before a move)', () => {
    expect(stayFeeOf({ ...base, pendingPaise: 0, liveHostelFee: true })).toEqual({ state: 'charged' })
  })
  it('none (reversed): its own charge was reversed and no other stands', () => {
    expect(stayFeeOf({ ...base, charged: true, chargedOnce: true })).toEqual({ state: 'none', reversed: true })
  })
  it('upload: the day-one boarders upload', () => {
    expect(stayFeeOf({ ...base, source: 'upload' })).toEqual({ state: 'upload' })
  })
  it('waived: the office charged nothing, with its reason', () => {
    expect(stayFeeOf({ ...base, pendingPaise: 0, pendingReason: 'Staff ward' })).toEqual({
      state: 'waived',
      reason: 'Staff ward',
    })
  })
  it('waiting: no account this year yet, with the terms kept or none', () => {
    expect(stayFeeOf({ ...base, hasAccount: false, pendingPaise: 6_000_000, pendingDueOn: '2027-01-01' })).toEqual({
      state: 'waiting',
      amountPaise: 6_000_000,
      dueOn: '2027-01-01',
    })
    expect(stayFeeOf({ ...base, hasAccount: false })).toEqual({ state: 'waiting', amountPaise: null, dueOn: null })
  })
  it('none: an account and no hostel fee (no category at generation, or Hostel was off)', () => {
    expect(stayFeeOf(base)).toEqual({ state: 'none', reversed: false })
    expect(stayFeeOf({ ...base, source: 'rollover' })).toEqual({ state: 'none', reversed: false })
  })
})
