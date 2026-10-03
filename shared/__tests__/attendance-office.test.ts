// The pure rules of Prompt 14 (shared/attendance-office.ts): the daily view (the latest register of the day wins),
// percentages, "sections marked", leave dates and staff check-ins.
import { describe, expect, it } from 'vitest'
import {
  attendancePercent,
  checkInStatus,
  daysBetween,
  isSectionMarked,
  latestOfDay,
  leaveCovers,
  leaveDatesProblem,
  rangesOverlap,
  sectionsMarked,
  staffDayProblem,
} from '../attendance-office'

describe('the daily view: the latest register of the day', () => {
  it('a period register overrides the morning register, a later period an earlier one', () => {
    const day = [
      { period: null, status: 'present' as const },
      { period: 6, status: 'absent' as const },
      { period: 2, status: 'present' as const },
    ]
    expect(latestOfDay(day)).toEqual({ period: 6, status: 'absent' })
  })

  it('the morning register alone is the day; no registers is no day', () => {
    expect(latestOfDay([{ period: null, status: 'leave' as const }])).toEqual({ period: null, status: 'leave' })
    expect(latestOfDay([])).toBeUndefined()
  })

  it('order does not matter', () => {
    const a = { period: 3, status: 'late' as const }
    const b = { period: null, status: 'absent' as const }
    expect(latestOfDay([a, b])).toBe(a)
    expect(latestOfDay([b, a])).toBe(a)
  })
})

describe('attendance percentage', () => {
  it('present and late are a day, a half day half, absent and leave nothing', () => {
    expect(attendancePercent(['present', 'late', 'halfday', 'absent'])).toBe(63) // 2.5 of 4
    expect(attendancePercent(['present', 'leave'])).toBe(50)
  })
  it('no days: null', () => {
    expect(attendancePercent([])).toBeNull()
  })
})

describe('sections marked', () => {
  const register = { id: 'r' } as never
  const headcount = { id: 'h' } as never
  it('a morning register or a head count marks a section; a period register alone does not count here', () => {
    expect(isSectionMarked({ morning: register, headcount: null })).toBe(true)
    expect(isSectionMarked({ morning: null, headcount })).toBe(true)
    expect(isSectionMarked({ morning: null, headcount: null })).toBe(false)
    expect(
      sectionsMarked([
        { morning: register, headcount: null },
        { morning: null, headcount },
        { morning: null, headcount: null },
      ]),
    ).toEqual({ marked: 2, total: 3 })
  })
})

describe('leave dates', () => {
  it('counts days and covers dates inclusively', () => {
    expect(daysBetween('2026-09-10', '2026-09-11')).toBe(1)
    expect(daysBetween('2026-08-31', '2026-09-01')).toBe(1)
    expect(leaveCovers({ from: '2026-09-10', to: '2026-09-11' }, '2026-09-11')).toBe(true)
    expect(leaveCovers({ from: '2026-09-10', to: '2026-09-11' }, '2026-09-12')).toBe(false)
    expect(rangesOverlap({ from: '2026-09-10', to: '2026-09-11' }, { from: '2026-09-11', to: '2026-09-15' })).toBe(true)
    expect(rangesOverlap({ from: '2026-09-10', to: '2026-09-11' }, { from: '2026-09-12', to: '2026-09-15' })).toBe(
      false,
    )
  })

  it('refuses a backwards range, more than 32 days, too far back or too far ahead', () => {
    const today = '2026-09-10'
    expect(leaveDatesProblem({ from: '2026-09-10', to: '2026-09-11' }, today)).toBeNull()
    expect(leaveDatesProblem({ from: '2026-08-12', to: '2026-08-12' }, today)).toBeNull() // explaining an absence
    expect(leaveDatesProblem({ from: '2026-09-11', to: '2026-09-10' }, today)).toMatch(/before/)
    expect(leaveDatesProblem({ from: '2026-09-10', to: '2026-10-12' }, today)).toMatch(/at most/)
    expect(leaveDatesProblem({ from: '2026-06-01', to: '2026-06-01' }, today)).toMatch(/back/)
    expect(leaveDatesProblem({ from: '2026-12-20', to: '2026-12-21' }, today)).toMatch(/ahead/)
  })
})

describe('staff check-in', () => {
  it('after the first bell is late', () => {
    expect(checkInStatus('08:21', '08:30')).toBe('present')
    expect(checkInStatus('08:30', '08:30')).toBe('present')
    expect(checkInStatus('08:31', '08:30')).toBe('late')
  })

  it('a manual entry: times for days at school, none for days away, check-out after check-in', () => {
    expect(staffDayProblem({ status: 'present', checkIn: '08:00' })).toBeNull()
    expect(staffDayProblem({ status: 'present' })).toMatch(/check-in/)
    expect(staffDayProblem({ status: 'late', checkIn: '09:00', checkOut: '08:00' })).toMatch(/after/)
    expect(staffDayProblem({ status: 'leave' })).toBeNull()
    expect(staffDayProblem({ status: 'absent', checkIn: '08:00' })).toMatch(/no check-in/)
  })
})
