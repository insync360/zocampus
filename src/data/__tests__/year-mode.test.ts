// Prompt 34: what the year in view lets a screen change. The screens disable their write controls through
// useYearWriteBlock, which reads these two rules; the API refuses the same writes (year_archived, year_not_started).
import { describe, expect, it } from 'vitest'
import type { ApiYear } from '@shared/rollover'
import { viewYearOf, yearRefuses } from '@/data/years/mode-rules'

const year = (label: string, state: ApiYear['state']): ApiYear => ({ id: label, label, startsOn: `${label.slice(0, 4)}-04-01`, endsOn: `${Number(label.slice(0, 4)) + 1}-03-31`, state })

describe('the year in view', () => {
  it('is the current year with nothing else chosen, and in a mock session', () => {
    // A mock session's useAcademicYears answers with nothing loaded and nothing chosen.
    expect(viewYearOf({ viewing: null, pendingLabel: null, current: null })).toEqual({ mode: 'current', label: null, current: null })
    expect(viewYearOf({ viewing: null, pendingLabel: null, current: '2027-28' })).toEqual({ mode: 'current', label: null, current: '2027-28' })
  })

  it('is archived for an archived or past year, and upcoming for a year that has not started', () => {
    expect(viewYearOf({ viewing: year('2026-27', 'archived'), pendingLabel: null, current: '2027-28' })).toEqual({ mode: 'archived', label: '2026-27', current: '2027-28' })
    expect(viewYearOf({ viewing: year('2024-25', 'past'), pendingLabel: null, current: '2027-28' }).mode).toBe('archived')
    expect(viewYearOf({ viewing: year('2028-29', 'upcoming'), pendingLabel: null, current: '2027-28' }).mode).toBe('upcoming')
  })

  it('treats a stored choice the years list has not confirmed yet as read only (a stale one falls back once it loads)', () => {
    expect(viewYearOf({ viewing: null, pendingLabel: '2026-27', current: null })).toEqual({ mode: 'archived', label: '2026-27', current: null })
    // Loaded, and the stored label didn't stand: useAcademicYears gives no viewing and no pending label.
    expect(viewYearOf({ viewing: null, pendingLabel: null, current: '2027-28' }).mode).toBe('current')
  })

  it('refuses every write in an archived year, and all but setup in a year that has not started', () => {
    expect(yearRefuses('current')).toBe(false)
    expect(yearRefuses('current', 'setup')).toBe(false)
    expect(yearRefuses('archived')).toBe(true)
    expect(yearRefuses('archived', 'setup')).toBe(true)
    // The counter, attendance, marks, homework, circulars, leave, payroll, withdrawals: refused.
    expect(yearRefuses('upcoming')).toBe(true)
    // Admissions and students' classes, the timetable, fee structures, holidays, the calendar: allowed.
    expect(yearRefuses('upcoming', 'setup')).toBe(false)
  })
})
