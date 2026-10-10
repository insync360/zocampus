// The demo school's exams as seeded (server/db/seed/aarambh.json, exported from src/mock), worked out with the rules
// the API uses (shared/exams.ts): the figures CLAUDE.md and the demo scripts quote, so the API's screens show what the
// mock showed.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { paperStage } from '@shared/exams'
import { seedDataSchema } from '../db/seed/data'

const seed = seedDataSchema.parse(
  JSON.parse(readFileSync(new URL('../../db/seed/aarambh.json', import.meta.url), 'utf8')),
)
const exam = (key: string) => seed.exams.find((e) => e.key === key)!
const paper = (examKey: string, sectionKey: string, subjectKey: string) =>
  exam(examKey).papers.find((p) => p.sectionKey === sectionKey && p.subjectKey === subjectKey)!
const classSize = (sectionKey: string) => seed.students.filter((s) => s.sectionKey === sectionKey).length

describe('the demo school’s exams', () => {
  it('June Class Test (out of 20) and Unit Test 1 (out of 25) are published on 3 Jul and 28 Aug, with every mark in', () => {
    expect([exam('ex-ct1').name, exam('ex-ct1').status, exam('ex-ct1').publishedOn]).toEqual([
      'June Class Test',
      'published',
      '2026-07-03',
    ])
    expect([exam('ex-ut1').name, exam('ex-ut1').status, exam('ex-ut1').publishedOn]).toEqual([
      'Unit Test 1',
      'published',
      '2026-08-28',
    ])
    for (const key of ['ex-ct1', 'ex-ut1']) {
      const e = exam(key)
      expect(new Set(e.papers.map((p) => p.maxMarks))).toEqual(new Set([key === 'ex-ct1' ? 20 : 25]))
      expect(e.papers).toHaveLength(24)
      for (const p of e.papers) {
        expect(p.status).toBe('published')
        expect(p.marks).toHaveLength(classSize(p.sectionKey))
      }
    }
  })

  it('the Mid-term takes marks: 10-A Maths is "32 of 40 entered", up to roll 32', () => {
    const mid = exam('ex-mid')
    expect([mid.name, mid.status, mid.publishedOn]).toEqual(['Mid-term Examination', 'marks_entry', undefined])
    const tenA = paper('ex-mid', 'sec-10a', 'sub-mat')
    expect([tenA.marks.length, classSize('sec-10a'), tenA.maxMarks]).toEqual([32, 40, 80])
    const rolls = new Map(seed.students.map((s) => [s.key, s.rollNo]))
    expect(Math.max(...tenA.marks.map((m) => rolls.get(m.studentKey)!))).toBe(32)
  })

  it('Mid-term Maths is complete for 6-B and blank for 9-B and 8-A; Social Science is blank', () => {
    expect(paper('ex-mid', 'sec-6b', 'sub-mat').marks).toHaveLength(40)
    expect(paper('ex-mid', 'sec-9b', 'sub-mat').marks).toHaveLength(0)
    expect(paper('ex-mid', 'sec-8a', 'sub-mat').marks).toHaveLength(0)
    for (const s of ['sec-10a', 'sec-9b', 'sec-8a', 'sec-6b'])
      expect(paper('ex-mid', s, 'sub-sst').marks).toHaveLength(0)
  })

  it('the exam cell opens the Mid-term at 17 of 24 papers submitted, each by the teacher who takes it', () => {
    const mid = exam('ex-mid')
    const stages = mid.papers.map((p) => paperStage('marks_entry', p.status, p.marks.length, classSize(p.sectionKey)))
    expect(stages.filter((s) => s === 'submitted')).toHaveLength(17)
    expect(stages.filter((s) => s === 'draft')).toHaveLength(1)
    expect(stages.filter((s) => s === 'not_started')).toHaveLength(6)
    // Only a paper with every mark in is submitted (Prompt 26: the exam cell approves what a teacher submitted).
    for (const p of mid.papers) {
      const complete = p.marks.length === classSize(p.sectionKey)
      expect(p.status, `${p.sectionKey} ${p.subjectKey}`).toBe(complete ? 'submitted' : 'draft')
      expect(Boolean(p.submittedByKey && p.submittedAt)).toBe(complete)
      if (p.submittedByKey) expect(seed.staff.some((s) => s.key === p.submittedByKey)).toBe(true)
    }
    // Priya's own papers are still hers to finish: 10-A Maths is the draft, 9-B and 8-A Maths are blank.
    expect(paper('ex-mid', 'sec-10a', 'sub-mat').status).toBe('draft')
    expect(mid.papers.some((p) => p.submittedByKey === 'stf-priya')).toBe(false)
  })

  it('every student has a term remark and co-scholastic grades for the report card', () => {
    expect(seed.reportCardNotes).toHaveLength(seed.students.length)
    const rahul = seed.reportCardNotes.find((n) => n.studentKey === 'stu-rahul')!
    expect(rahul.coScholastic).toEqual(['A', 'B', 'A', 'A'])
    expect(rahul.remark).toMatch(/^Rahul has shown consistent improvement/)
  })
})
