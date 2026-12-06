import { describe, it, expect } from 'vitest'
import { amountInWords, formatINR, formatINRShort, formatPay, formatRupeesFromPaise } from '../format'

describe('formatINR', () => {
  it('groups in lakhs and crores', () => {
    expect(formatINR(620000)).toBe('₹6,20,000')
    expect(formatINR(2450000)).toBe('₹24,50,000')
    expect(formatINR(1250)).toBe('₹1,250')
  })

  it('prints zero', () => {
    expect(formatINR(0)).toBe('₹0')
  })

  it('puts the minus sign before the rupee symbol', () => {
    expect(formatINR(-620000)).toBe('-₹6,20,000')
  })

  it('rounds away paise', () => {
    expect(formatINR(1234.6)).toBe('₹1,235')
  })
})

describe('formatINRShort', () => {
  it('shortens lakhs', () => {
    expect(formatINRShort(620000)).toBe('₹6.2L')
    expect(formatINRShort(100000)).toBe('₹1L')
  })

  it('shortens crores', () => {
    expect(formatINRShort(24500000)).toBe('₹2.45Cr')
    expect(formatINRShort(10000000)).toBe('₹1Cr')
  })

  it('prints the full amount below one lakh', () => {
    expect(formatINRShort(45000)).toBe('₹45,000')
    expect(formatINRShort(99999)).toBe('₹99,999')
    expect(formatINRShort(0)).toBe('₹0')
  })

  it('keeps the sign on negative amounts', () => {
    expect(formatINRShort(-620000)).toBe('-₹6.2L')
    expect(formatINRShort(-45000)).toBe('-₹45,000')
  })
})

describe('amountInWords', () => {
  it('writes thousands', () => {
    expect(amountInWords(20000)).toBe('Rupees twenty thousand only')
  })

  it('writes lakhs in the Indian system', () => {
    expect(amountInWords(245000)).toBe('Rupees two lakh forty-five thousand only')
    expect(amountInWords(620150)).toBe('Rupees six lakh twenty thousand one hundred fifty only')
  })

  it('writes crores', () => {
    expect(amountInWords(12500000)).toBe('Rupees one crore twenty-five lakh only')
  })

  it('writes zero and paise', () => {
    expect(amountInWords(0)).toBe('Rupees zero only')
    expect(amountInWords(1234.5)).toBe('Rupees one thousand two hundred thirty-four and fifty paise only')
  })
})

describe('ICU', () => {
  it('has Indian grouping (fails on a Node build without full ICU)', () => {
    expect(new Intl.NumberFormat('en-IN').format(100000)).toBe('1,00,000')
  })
})

describe('formatRupeesFromPaise (money stored in paise, shown in whole rupees)', () => {
  it('divides by 100 and formats like formatINR', () => {
    expect(formatRupeesFromPaise(1_000_000)).toBe('₹10,000')
    expect(formatRupeesFromPaise(62_000_000)).toBe('₹6,20,000')
    expect(formatRupeesFromPaise(0)).toBe('₹0')
  })

  it('rounds to whole rupees (no paise decimals) and keeps the sign', () => {
    expect(formatRupeesFromPaise(1_000_050)).toBe('₹10,001')
    expect(formatRupeesFromPaise(999)).toBe('₹10')
    expect(formatRupeesFromPaise(-1_000_000)).toBe('-₹10,000')
  })
})

describe('formatPay', () => {
  it('writes whole rupees without paise', () => {
    expect(formatPay(75_600)).toBe('₹75,600')
    expect(formatPay(0)).toBe('₹0')
  })

  it('keeps paise when there are any, never rounding them away', () => {
    expect(formatPay(76_240.5)).toBe('₹76,240.50')
    expect(formatPay(640.05)).toBe('₹640.05')
  })

  it('puts the minus sign before the rupee symbol', () => {
    expect(formatPay(-1_250)).toBe('-₹1,250')
    expect(formatPay(-1_250.5)).toBe('-₹1,250.50')
  })
})
