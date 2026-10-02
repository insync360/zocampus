import { describe, it, expect } from 'vitest'
import { instalmentRemaining, nextReceiptNo } from '../fees'
import type { FeeInstalment, Payment } from '../types/fees'

const term = (over: Partial<FeeInstalment>): FeeInstalment => ({
  name: 'Term 3',
  dueDate: '2026-09-15',
  amount: 20000,
  status: 'due',
  ...over,
})

const paid = (receiptNo: string): Payment => ({
  id: `pay-${receiptNo}`,
  studentId: 'stu-10a-12',
  date: '2026-07-10',
  amount: 20000,
  mode: 'upi',
  receiptNo,
  head: 'Term 2',
  status: 'success',
})

describe('instalmentRemaining', () => {
  it('is zero for a paid instalment', () => {
    expect(instalmentRemaining(term({ status: 'paid', paidOn: '2026-07-10' }))).toBe(0)
  })

  it('is zero for a paid instalment even if paidAmount is short', () => {
    expect(instalmentRemaining(term({ status: 'paid', paidAmount: 5000 }))).toBe(0)
  })

  it('is the full amount for an unpaid instalment', () => {
    expect(instalmentRemaining(term({ status: 'due' }))).toBe(20000)
    expect(instalmentRemaining(term({ status: 'overdue' }))).toBe(20000)
  })

  it('subtracts part payments', () => {
    expect(instalmentRemaining(term({ status: 'due', paidAmount: 5000 }))).toBe(15000)
    expect(instalmentRemaining(term({ status: 'overdue', paidAmount: 19999 }))).toBe(1)
  })

  it('never goes below zero', () => {
    expect(instalmentRemaining(term({ status: 'due', paidAmount: 25000 }))).toBe(0)
  })
})

describe('nextReceiptNo', () => {
  it('starts the series at AY26-0001', () => {
    expect(nextReceiptNo([])).toBe('AY26-0001')
  })

  it('takes the highest number plus one, zero-padded, whatever the order', () => {
    expect(nextReceiptNo([paid('AY26-0007'), paid('AY26-0042'), paid('AY26-0009')])).toBe('AY26-0043')
    expect(nextReceiptNo([paid('AY26-0335')])).toBe('AY26-0336')
  })

  it('skips malformed receipt numbers', () => {
    expect(nextReceiptNo([paid('AY26-0005'), paid('MANUAL'), paid('AY26-abc')])).toBe('AY26-0006')
    expect(nextReceiptNo([paid('garbage')])).toBe('AY26-0001')
  })
})
