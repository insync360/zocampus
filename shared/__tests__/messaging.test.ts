import { describe, expect, it } from 'vitest'
import {
  billedPaise,
  capAllowsSend,
  capUsedPct,
  capWarningDue,
  findTemplate,
  istMonthBounds,
  istMonthOf,
  nextDeliveryStatus,
  renderTemplate,
  templateLanguageOf,
  DELIVERY_STATUSES,
  type DeliveryStatus,
} from '../messaging'

describe('billing: cost plus markup, rounded half up to the paise', () => {
  it('applies the markup', () => {
    expect(billedPaise(25, 20)).toBe(30) // exact
    expect(billedPaise(100, 20)).toBe(120)
    expect(billedPaise(100, 0)).toBe(100)
    expect(billedPaise(100, 100)).toBe(200)
  })

  it('rounds half up, and below half down', () => {
    expect(billedPaise(13, 20)).toBe(16) // 15.6
    expect(billedPaise(12, 20)).toBe(14) // 14.4
    expect(billedPaise(1, 50)).toBe(2) // 1.5: a half paise rounds up
    expect(billedPaise(3, 50)).toBe(5) // 4.5
    expect(billedPaise(1, 20)).toBe(1) // 1.2
    expect(billedPaise(2, 25)).toBe(3) // 2.5
    expect(billedPaise(7, 7)).toBe(7) // 7.49
  })

  it('bills nothing for a free message', () => {
    expect(billedPaise(0, 20)).toBe(0)
    expect(billedPaise(0, 100)).toBe(0)
  })

  it('stays exact for large amounts (integers only)', () => {
    expect(billedPaise(1_000_000_001, 20)).toBe(1_200_000_001) // 1,200,000,001.2
    expect(billedPaise(999_999_999, 33)).toBe(1_329_999_999) // 1,329,999,998.67
  })

  it('refuses fractions, negatives and a markup out of range', () => {
    expect(() => billedPaise(1.5, 20)).toThrow(RangeError)
    expect(() => billedPaise(-1, 20)).toThrow(RangeError)
    expect(() => billedPaise(10, -1)).toThrow(RangeError)
    expect(() => billedPaise(10, 101)).toThrow(RangeError)
    expect(() => billedPaise(10, 12.5)).toThrow(RangeError)
    expect(() => billedPaise(Number.NaN, 20)).toThrow(RangeError)
  })
})

describe('the monthly cap', () => {
  const cap = 200_000 // ₹2,000

  it('lets a message go only while it fits, so a batch never overshoots', () => {
    expect(capAllowsSend(cap, 0, 16)).toBe(true)
    expect(capAllowsSend(cap, cap - 16, 16)).toBe(true) // lands exactly on the cap
    expect(capAllowsSend(cap, cap - 15, 16)).toBe(false) // would pass it
    expect(capAllowsSend(cap, cap, 0)).toBe(false) // at 100%: nothing paid, even if free
    expect(capAllowsSend(cap, cap + 1, 0)).toBe(false)
    expect(capAllowsSend(0, 0, 0)).toBe(false) // no cap: no paid messaging
  })

  it('warns at 80% exactly, not at 79.99%', () => {
    expect(capWarningDue(cap, 159_999)).toBe(false) // 79.9995%
    expect(capWarningDue(cap, 158_000)).toBe(false) // 79%
    expect(capWarningDue(cap, 160_000)).toBe(true) // 80%
    expect(capWarningDue(cap, 200_000)).toBe(true) // 100%
    expect(capWarningDue(0, 1_000)).toBe(false)
    // An odd cap: 80% of 1,001 is 800.8, so 800 is below and 801 is at or above.
    expect(capWarningDue(1_001, 800)).toBe(false)
    expect(capWarningDue(1_001, 801)).toBe(true)
  })

  it('reports the share used, rounded down', () => {
    expect(capUsedPct(cap, 159_999)).toBe(79)
    expect(capUsedPct(cap, 160_000)).toBe(80)
    expect(capUsedPct(cap, 250_000)).toBe(100)
    expect(capUsedPct(0, 0)).toBe(0)
  })
})

describe('the IST month', () => {
  it('turns at midnight in India, not UTC', () => {
    expect(istMonthOf(new Date('2026-09-30T18:29:59.999Z'))).toBe('2026-09') // 23:59:59.999 IST on 30 Sep
    expect(istMonthOf(new Date('2026-09-30T18:30:00.000Z'))).toBe('2026-10') // 00:00 IST on 1 Oct
  })

  it('bounds the month from its first IST midnight to the next', () => {
    expect(istMonthBounds(new Date('2026-10-15T06:00:00Z'))).toEqual({
      start: new Date('2026-09-30T18:30:00.000Z'),
      end: new Date('2026-10-31T18:30:00.000Z'),
    })
    // December rolls into the next year.
    expect(istMonthBounds(new Date('2026-12-31T20:00:00Z'))).toEqual({
      start: new Date('2026-12-31T18:30:00.000Z'),
      end: new Date('2027-01-31T18:30:00.000Z'),
    })
  })
})

describe('delivery status from callbacks', () => {
  it('moves only forward', () => {
    expect(nextDeliveryStatus(null, 'sent')).toBe('sent')
    expect(nextDeliveryStatus('sent', 'delivered')).toBe('delivered')
    expect(nextDeliveryStatus('delivered', 'read')).toBe('read')
    expect(nextDeliveryStatus(null, 'read')).toBe('read') // a skipped step is fine
    expect(nextDeliveryStatus('read', 'delivered')).toBeNull() // late, out of order
    expect(nextDeliveryStatus('delivered', 'sent')).toBeNull()
    expect(nextDeliveryStatus('sent', 'sent')).toBeNull() // a replay changes nothing
  })

  it('accepts a failure only before delivery, and nothing after it', () => {
    expect(nextDeliveryStatus(null, 'failed')).toBe('failed')
    expect(nextDeliveryStatus('sent', 'failed')).toBe('failed')
    expect(nextDeliveryStatus('delivered', 'failed')).toBeNull()
    expect(nextDeliveryStatus('failed', 'delivered')).toBeNull()
  })

  it('is total over every pair', () => {
    const all: (DeliveryStatus | null)[] = [null, ...DELIVERY_STATUSES]
    for (const current of all) for (const incoming of DELIVERY_STATUSES) nextDeliveryStatus(current, incoming)
  })
})

describe('templates', () => {
  const rows = [
    { key: 'otp', language: 'en', body: '{code} is your code' },
    { key: 'otp', language: 'hi', body: '{code} आपका कोड है' },
    { key: 'otp', language: 'kn', body: '{code} ನಿಮ್ಮ ಕೋಡ್' },
    { key: 'otp', language: 'te', body: '{code} మీ కోడ్' },
    { key: 'circular', language: 'en', body: '{school}: {title}' },
  ]

  it('finds the template in the person’s language', () => {
    expect(findTemplate(rows, 'otp', 'en')?.body).toBe('{code} is your code')
    expect(findTemplate(rows, 'otp', 'hi')?.body).toBe('{code} आपका कोड है')
    expect(findTemplate(rows, 'otp', 'kn')?.body).toBe('{code} ನಿಮ್ಮ ಕೋಡ್')
    expect(findTemplate(rows, 'otp', 'te')?.body).toBe('{code} మీ కోడ్')
  })

  it('falls back to English when the language has none, or is unknown', () => {
    expect(findTemplate(rows, 'circular', 'kn')?.language).toBe('en')
    expect(findTemplate(rows, 'circular', 'te')?.language).toBe('en')
    expect(findTemplate(rows, 'otp', 'ta')?.language).toBe('en')
    expect(findTemplate(rows, 'otp', null)?.language).toBe('en')
    expect(findTemplate(rows, 'absent_alert', 'en')).toBeUndefined()
    expect(templateLanguageOf('xx')).toBe('en')
  })

  it('fills placeholders and leaves a missing one visible', () => {
    expect(renderTemplate('{code} is your code', { code: '123456' })).toBe('123456 is your code')
    expect(renderTemplate('{school}: {title}', { school: 'Aarambh' })).toBe('Aarambh: {title}')
  })
})
