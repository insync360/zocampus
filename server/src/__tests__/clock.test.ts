import { describe, expect, it } from 'vitest'
import { academicYearOf, fixedClock, istDateOf, systemClock } from '../lib/clock'

describe('istDateOf', () => {
  it('gives the IST calendar date, which runs 5:30 ahead of UTC', () => {
    expect(istDateOf(new Date('2026-10-02T18:29:59.999Z'))).toBe('2026-10-02')
    expect(istDateOf(new Date('2026-10-02T18:30:00.000Z'))).toBe('2026-10-03')
  })
})

describe('academicYearOf', () => {
  it('runs April to March', () => {
    expect(academicYearOf('2026-04-01')).toBe('2026-27')
    expect(academicYearOf('2027-03-31')).toBe('2026-27')
    expect(academicYearOf('2026-03-31')).toBe('2025-26')
  })

  it('pads the short year and wraps the century', () => {
    expect(academicYearOf('2008-06-15')).toBe('2008-09')
    expect(academicYearOf('2099-12-01')).toBe('2099-00')
  })

  it('takes a Date and reads it in IST', () => {
    // 31 March 2027 19:00 UTC is 1 April 2027 00:30 IST: the new year has started in India.
    expect(academicYearOf(new Date('2027-03-31T19:00:00Z'))).toBe('2027-28')
    expect(academicYearOf(new Date('2027-03-31T18:00:00Z'))).toBe('2026-27')
  })

  it('rejects something that is not a YYYY-MM-DD date', () => {
    expect(() => academicYearOf('2026-13-01')).toThrow(/YYYY-MM-DD/)
    expect(() => academicYearOf('01-04-2026')).toThrow(/YYYY-MM-DD/)
  })
})

describe('fixedClock', () => {
  it('returns the fixed instant and the IST date and year for it', () => {
    const clock = fixedClock('2026-10-02T20:00:00Z')
    expect(clock.now().toISOString()).toBe('2026-10-02T20:00:00.000Z')
    expect(clock.todayIST()).toBe('2026-10-03')
    expect(clock.academicYearOf(clock.todayIST())).toBe('2026-27')
  })

  it('returns a fresh Date each time, so callers cannot move the clock by mutating it', () => {
    const clock = fixedClock('2026-10-02T20:00:00Z')
    clock.now().setFullYear(2000)
    expect(clock.now().getUTCFullYear()).toBe(2026)
  })

  it('can be moved forward by tests', () => {
    const clock = fixedClock('2026-10-02T20:00:00Z')
    clock.advance(60_000)
    expect(clock.now().toISOString()).toBe('2026-10-02T20:01:00.000Z')
    clock.set('2027-04-01T00:00:00+05:30')
    expect(clock.todayIST()).toBe('2027-04-01')
  })
})

describe('systemClock', () => {
  it('reads the real time', () => {
    const before = Date.now()
    const now = systemClock.now().getTime()
    expect(now).toBeGreaterThanOrEqual(before)
    expect(now - before).toBeLessThan(1000)
    expect(systemClock.todayIST()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('academicYearOf rejects impossible dates', () => {
  it('rejects 30 February, 31 April and 29 February outside leap years', () => {
    expect(() => academicYearOf('2027-02-30')).toThrow(/YYYY-MM-DD/)
    expect(() => academicYearOf('2026-04-31')).toThrow(/YYYY-MM-DD/)
    expect(() => academicYearOf('2027-02-29')).toThrow(/YYYY-MM-DD/)
    expect(academicYearOf('2028-02-29')).toBe('2027-28')
  })
})
