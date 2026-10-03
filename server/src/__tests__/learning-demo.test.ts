// The demo school's homework and syllabus as seeded (server/db/seed/aarambh.json, exported from src/mock), worked out
// with the same rules the API uses (shared/learning.ts) on its fixed day: the figures the demo scripts and CLAUDE.md
// quote, so the API's screens show what the mock showed.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEMO_SCHOOL_TODAY, isBehind, isStale, syllabusProgress } from '@shared/learning'
import { seedDataSchema } from '../db/seed/data'

const seed = seedDataSchema.parse(
  JSON.parse(readFileSync(new URL('../../db/seed/aarambh.json', import.meta.url), 'utf8')),
)

const figures = (p: (typeof seed.syllabusPlans)[number]) => p.tracked ?? syllabusProgress(p.chapters, DEMO_SCHOOL_TODAY)

describe('the demo school’s syllabus on 10 September 2026', () => {
  it('10-A Maths: 20 chapters, 61% against 75% expected; Quadratic Equations 75% in progress', () => {
    const plan = seed.syllabusPlans.find((p) => p.key === 'syl-10a-mat')!
    expect(plan.chapters).toHaveLength(20)
    expect(figures(plan)).toEqual({ actualPct: 61, expectedPct: 75 })
    expect(plan.chapters.find((c) => c.title === 'Quadratic Equations')).toMatchObject({ progressPct: 75 })
  })

  it('9-B Maths (12 chapters) was last updated 4 Sep and is stale; 8-A Maths (13) on 9 Sep is not', () => {
    const nineB = seed.syllabusPlans.find((p) => p.key === 'syl-9b-mat')!
    const eightA = seed.syllabusPlans.find((p) => p.key === 'syl-8a-mat')!
    expect([nineB.chapters.length, nineB.lastUpdated, isStale(nineB.lastUpdated, DEMO_SCHOOL_TODAY)]).toEqual([
      12,
      '2026-09-04',
      true,
    ])
    expect([eightA.chapters.length, eightA.lastUpdated, isStale(eightA.lastUpdated, DEMO_SCHOOL_TODAY)]).toEqual([
      13,
      '2026-09-09',
      false,
    ])
  })

  it('the dashboard’s alerts: 3 classes more than 10% behind, 4 teachers not updated this week', () => {
    const behind = new Set(
      seed.syllabusPlans
        .filter((p) => {
          const f = figures(p)
          return isBehind(f.expectedPct - f.actualPct)
        })
        .map((p) => p.sectionKey),
    )
    expect([...behind].sort()).toEqual(['sec-10a', 'sec-7b', 'sec-9a'])
    const stale = new Set(
      seed.syllabusPlans.filter((p) => isStale(p.lastUpdated, DEMO_SCHOOL_TODAY)).map((p) => p.teacherKey),
    )
    expect([...stale].sort()).toEqual(['stf-joseph', 'stf-meenakshi', 'stf-priya', 'stf-sanjay'])
  })
})

describe('the demo school’s homework', () => {
  it('Rahul’s latest is Maths "Exercise 4.2", due 11 Sep, with its attachment, seen by 31 of 40 families', () => {
    const tenA = seed.homework
      .filter((h) => h.sectionKey === 'sec-10a')
      .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
    expect(tenA[0]).toMatchObject({
      key: 'hw-1',
      title: 'Exercise 4.2',
      subjectKey: 'sub-mat',
      dueDate: '2026-09-11',
      attachmentName: 'Exercise-4.2.pdf',
    })
    expect(new Set(tenA[0]!.seenBy).size).toBe(31)
    // The Sharma family hasn't opened anything yet, so "seen by" rises when Suresh does.
    expect(seed.homework.some((h) => h.seenBy.includes('stu-rahul') || h.seenBy.includes('stu-ananya'))).toBe(false)
    expect(seed.homeworkDone).toEqual([])
  })
})
