// The syllabus rules every screen's figures come from (Prompt 24): expected % from the target dates and the day, the
// stale rule (not updated this week), behind, and Recalculate expected's even spread.
import { describe, expect, it } from 'vitest'
import {
  addDaysISO,
  BEHIND_GAP,
  chapterStatusFor,
  daysBetweenISO,
  isBehind,
  isISODate,
  isStale,
  replanChapters,
  spreadDates,
  syllabusProgress,
  weekStartOf,
} from '../learning'

const ch = (targetStart: string, targetEnd: string, progressPct: number) => ({ targetStart, targetEnd, progressPct })

describe('expected and actual progress', () => {
  it('counts a chapter due by today as 100, one not started by today as 0, and one in between by days gone', () => {
    const chapters = [
      ch('2026-09-01', '2026-09-30', 100),
      ch('2026-10-01', '2026-10-11', 0),
      ch('2026-11-01', '2026-11-30', 0),
    ]
    // 2 Oct: the first is due (100), the second is 1 of 10 days in (10), the third hasn't started (0).
    expect(syllabusProgress(chapters, '2026-10-02')).toEqual({ actualPct: 33, expectedPct: 37 })
    // On a chapter's last day it is fully expected; before the first start nothing is.
    expect(syllabusProgress(chapters, '2026-10-11').expectedPct).toBe(67)
    expect(syllabusProgress(chapters, '2026-08-01').expectedPct).toBe(0)
    expect(syllabusProgress(chapters, '2027-01-01').expectedPct).toBe(100)
  })

  it('a one-day chapter on its day counts in full; no chapters is 0 and 0', () => {
    expect(syllabusProgress([ch('2026-10-02', '2026-10-02', 0)], '2026-10-02').expectedPct).toBe(100)
    expect(syllabusProgress([], '2026-10-02')).toEqual({ actualPct: 0, expectedPct: 0 })
  })

  it('the demo’s 10-A Maths shape: 11 done, 75% and 45% in progress of 20 is 61% actual', () => {
    const chapters = [
      ...Array.from({ length: 11 }, () => ch('2026-04-06', '2026-04-18', 100)),
      ch('2026-08-17', '2026-09-05', 75),
      ch('2026-08-26', '2026-09-08', 45),
      ...Array.from({ length: 7 }, () => ch('2026-10-01', '2026-10-16', 0)),
    ]
    expect(syllabusProgress(chapters, '2026-09-10').actualPct).toBe(61)
  })

  it('works on calendar days, whatever the time zone (no Date parsing of local times)', () => {
    expect(daysBetweenISO('2026-03-28', '2026-03-30')).toBe(2)
    expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysISO('2026-03-01', -1)).toBe('2026-02-28')
  })
})

describe('not updated this week (the stale rule)', () => {
  it('the week starts on Monday; Sunday belongs to the week before', () => {
    expect(weekStartOf('2026-09-10')).toBe('2026-09-07') // Thursday
    expect(weekStartOf('2026-09-07')).toBe('2026-09-07') // Monday
    expect(weekStartOf('2026-09-13')).toBe('2026-09-07') // Sunday
    expect(weekStartOf('2026-10-02')).toBe('2026-09-28')
  })

  it('stale when never updated or last updated before Monday', () => {
    expect(isStale(null, '2026-09-10')).toBe(true)
    expect(isStale(undefined, '2026-09-10')).toBe(true)
    expect(isStale('2026-09-04', '2026-09-10')).toBe(true) // 9-B Maths, 6 days ago
    expect(isStale('2026-09-06', '2026-09-10')).toBe(true) // the Sunday before
    expect(isStale('2026-09-07', '2026-09-10')).toBe(false)
    expect(isStale('2026-09-09', '2026-09-10')).toBe(false) // 8-A Maths
  })
})

describe('behind', () => {
  it('more than BEHIND_GAP points behind', () => {
    expect(BEHIND_GAP).toBe(10)
    expect(isBehind(14)).toBe(true) // 10-A Maths: 75 − 61
    expect(isBehind(10)).toBe(false)
    expect(isBehind(-5)).toBe(false)
  })
})

describe('chapter status', () => {
  it('follows progress', () => {
    expect(chapterStatusFor(0)).toBe('not_started')
    expect(chapterStatusFor(5)).toBe('in_progress')
    expect(chapterStatusFor(95)).toBe('in_progress')
    expect(chapterStatusFor(100)).toBe('completed')
  })
})

describe('Recalculate expected', () => {
  it('spreads days evenly and covers the range end to end', () => {
    const ranges = spreadDates('2026-10-02', '2026-10-11', 3)
    expect(ranges).toEqual([
      { targetStart: '2026-10-02', targetEnd: '2026-10-04' },
      { targetStart: '2026-10-05', targetEnd: '2026-10-07' },
      { targetStart: '2026-10-08', targetEnd: '2026-10-11' },
    ])
    // More chapters than days: each still gets a day, never ending before it starts.
    for (const r of spreadDates('2026-10-02', '2026-10-03', 4)) expect(r.targetEnd >= r.targetStart).toBe(true)
  })

  it('moves only unfinished chapters, from today to the plan’s last target date, so expected drops', () => {
    const chapters = [
      ch('2026-09-01', '2026-09-10', 100),
      ch('2026-09-11', '2026-09-20', 40),
      ch('2026-09-21', '2026-09-30', 0),
      ch('2026-10-01', '2026-10-31', 0),
    ]
    const before = syllabusProgress(chapters, '2026-10-02').expectedPct
    const replanned = replanChapters(chapters, '2026-10-02')
    expect(replanned[0]).toEqual(chapters[0])
    expect(replanned[1]!.targetStart).toBe('2026-10-02')
    expect(replanned[3]!.targetEnd).toBe('2026-10-31')
    expect(replanned.slice(1).every((c) => c.targetStart >= '2026-10-02')).toBe(true)
    const after = syllabusProgress(replanned, '2026-10-02').expectedPct
    expect(after).toBeLessThan(before)
  })

  it('a plan whose last date has passed is spread over today', () => {
    const replanned = replanChapters([ch('2026-09-01', '2026-09-10', 0)], '2026-10-02')
    expect(replanned[0]).toMatchObject({ targetStart: '2026-10-02', targetEnd: '2026-10-02' })
  })
})

describe('dates', () => {
  it('accepts real calendar dates only', () => {
    expect(isISODate('2026-09-10')).toBe(true)
    expect(isISODate('2026-02-30')).toBe(false)
    expect(isISODate('2026-9-10')).toBe(false)
  })
})
