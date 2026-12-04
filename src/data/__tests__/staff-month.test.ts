import { describe, expect, it } from 'vitest'
import { staffMonthSummary } from '@/data/attendance/staff-month'

describe('staffMonthSummary', () => {
  it('counts the month only, leaves holidays out and counts a half day as half present', () => {
    const records = [
      { date: '2026-08-31', status: 'present' as const },
      { date: '2026-09-01', status: 'present' as const },
      { date: '2026-09-02', status: 'late' as const },
      { date: '2026-09-03', status: 'leave' as const },
      { date: '2026-09-04', status: 'absent' as const },
      { date: '2026-09-05', status: 'halfday' as const },
      { date: '2026-09-07', status: 'holiday' as const },
    ]
    expect(staffMonthSummary(records, '2026-09')).toEqual({ days: 5, present: 1.5, late: 1, leave: 1, absent: 1 })
  })

  it('is empty for a month with no records', () => {
    expect(staffMonthSummary([{ date: '2026-09-01', status: 'present' }], '2026-10')).toEqual({ days: 0, present: 0, late: 0, leave: 0, absent: 0 })
  })

  it('does not match a month by prefix alone', () => {
    // "2026-1" must not pick up October to December.
    expect(staffMonthSummary([{ date: '2026-10-01', status: 'present' }], '2026-1').days).toBe(0)
  })
})
