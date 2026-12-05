// The pure rules of Prompt 14 (shared/attendance-office.ts): the daily view (the latest register of the day wins),
// percentages, "sections marked", leave dates and staff check-ins.
import { describe, expect, it } from 'vitest'
import {
  attendanceBand,
  attendancePercent,
  checkInStatus,
  DAY_META,
  dayKindOf,
  daysBetween,
  isSectionMarked,
  latestOfDay,
  leaveCoveringDay,
  leaveCovers,
  leaveDatesProblem,
  leaveDatesProblemKind,
  rangesOverlap,
  sectionsMarked,
  staffDayProblem,
  yearStartOf,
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

describe('the parent calendar rules', () => {
  it('the academic year starts on 1 April', () => {
    expect(yearStartOf('2026-12-05')).toBe('2026-04-01')
    expect(yearStartOf('2026-04-01')).toBe('2026-04-01')
    expect(yearStartOf('2027-03-31')).toBe('2026-04-01')
    expect(yearStartOf('2027-01-15')).toBe('2026-04-01')
  })

  it('status bands: 90 and over good, 75 to 89 attention, under 75 bad', () => {
    expect(attendanceBand(100)).toBe('good')
    expect(attendanceBand(90)).toBe('good')
    expect(attendanceBand(89)).toBe('warn')
    expect(attendanceBand(75)).toBe('warn')
    expect(attendanceBand(74)).toBe('bad')
    expect(attendanceBand(0)).toBe('bad')
  })

  it('an approved leave turns an absence into leave; a waiting one does not', () => {
    expect(dayKindOf('absent', { status: 'approved' })).toBe('leave')
    expect(dayKindOf('leave', { status: 'approved' })).toBe('leave')
    expect(dayKindOf('absent', { status: 'pending' })).toBe('absent')
    expect(dayKindOf('absent')).toBe('absent')
    expect(dayKindOf('present', { status: 'approved' })).toBe('present')
    expect(dayKindOf('halfday')).toBe('halfday')
  })

  it('a declined request covers nothing; dates are inclusive', () => {
    const leaves = [
      { from: '2026-12-01', to: '2026-12-03', status: 'declined' },
      { from: '2026-12-02', to: '2026-12-04', status: 'pending' },
    ]
    expect(leaveCoveringDay(leaves, '2026-12-01')).toBeUndefined()
    expect(leaveCoveringDay(leaves, '2026-12-02')?.status).toBe('pending')
    expect(leaveCoveringDay(leaves, '2026-12-04')?.status).toBe('pending')
    expect(leaveCoveringDay(leaves, '2026-12-05')).toBeUndefined()
  })

  it('dot colours: status colours, blue leave, grey holiday, half-filled half day', () => {
    expect(DAY_META.present).toEqual({ pill: 'good', dot: 'good' })
    expect(DAY_META.absent.dot).toBe('bad')
    expect(DAY_META.late.pill).toBe('warn')
    expect(DAY_META.leave).toEqual({ pill: 'neutral', dot: 'leave' })
    expect(DAY_META.halfday.dot).toBe('halfday')
    expect(DAY_META.holiday).toEqual({ pill: 'neutral', dot: 'holiday' })
  })
})

describe('leave date problems by kind', () => {
  const today = '2026-12-05'
  it('names the rule that is broken, and the message follows it', () => {
    expect(leaveDatesProblemKind({ from: '2026-12-06', to: '2026-12-05' }, today)).toBe('order')
    expect(leaveDatesProblemKind({ from: '2026-12-05', to: '2027-01-10' }, today)).toBe('span')
    expect(leaveDatesProblemKind({ from: '2026-09-01', to: '2026-09-02' }, today)).toBe('past')
    expect(leaveDatesProblemKind({ from: '2027-03-30', to: '2027-03-31' }, today)).toBe('future')
    expect(leaveDatesProblemKind({ from: '2026-12-05', to: '2026-12-07' }, today)).toBeNull()
    expect(leaveDatesProblem({ from: '2026-12-06', to: '2026-12-05' }, today)).toMatch(/before the first/)
    expect(leaveDatesProblem({ from: '2026-12-05', to: '2026-12-07' }, today)).toBeNull()
  })
})
