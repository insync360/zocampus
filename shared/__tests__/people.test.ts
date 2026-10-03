import { describe, expect, it } from 'vitest'
import { commonSeriesPrefix, formatIndianPhone, nextInSeries, toE164 } from '../people'

describe('nextInSeries', () => {
  it('continues the highest number after the prefix, keeping the width', () => {
    expect(nextInSeries(['APS-T-001', 'APS-T-025', 'APS-N-030'], 'APS-T-', 3)).toBe('APS-T-026')
    expect(nextInSeries(['APS-2026-0042', 'APS-2019-1004'], 'APS-2026-', 4)).toBe('APS-2026-0043')
  })

  it('starts at 1, padded, and widens with the existing numbers', () => {
    expect(nextInSeries([], 'ADM-2026-', 4)).toBe('ADM-2026-0001')
    expect(nextInSeries(['T-12345'], 'T-', 3)).toBe('T-12346')
    // Other prefixes and non-numbers don't count.
    expect(nextInSeries(['T-9', 'TX-50', 'T-abc'], 'T-', 3)).toBe('T-010')
  })
})

describe('commonSeriesPrefix', () => {
  it('is the prefix most of a series shares, else the fallback', () => {
    expect(commonSeriesPrefix(['APS-T-001', 'APS-T-014', 'APS-P-001', 'X9'], 'T-')).toBe('APS-T-')
    expect(commonSeriesPrefix(['none', '123'], 'T-')).toBe('T-')
    // A tie goes to the first in sort order, so the answer doesn't depend on row order.
    expect(commonSeriesPrefix(['B-1', 'A-1'], 'T-')).toBe('A-')
  })
})

describe('phones', () => {
  it('turns Indian mobile formats into E.164, and refuses anything else', () => {
    expect(toE164('+91 98450 22187')).toBe('+919845022187')
    expect(toE164('098450 22187')).toBe('+919845022187')
    expect(toE164('9845022187')).toBe('+919845022187')
    expect(toE164('919845022187')).toBe('+919845022187')
    expect(toE164('+1 415 555 0100')).toBe('+14155550100')
    expect(toE164('12345')).toBeNull()
    expect(toE164('5845022187')).toBeNull()
  })

  it('shows Indian numbers the way the app does', () => {
    expect(formatIndianPhone('+919845022187')).toBe('+91 98450 22187')
    expect(formatIndianPhone('+14155550100')).toBe('+14155550100')
  })
})
