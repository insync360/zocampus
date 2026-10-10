// The maths behind a result and a report card (Prompt 26; PRD ACA-4, ACA-5), and the paper's state machine (ACA-3).
import { describe, expect, it } from 'vitest'
import {
  examStatusFor,
  isApprovedPaper,
  moderationKind,
  nextPaperStatus,
  PAPER_ACTIONS,
  PAPER_STATUSES,
  PAPER_TRANSITIONS,
  publishBlockers,
  sameMark,
  type ExamStatus,
  type PaperAction,
  type PaperStatus,
} from '../exams'
import {
  analyse,
  attendanceSummary,
  cardAttendance,
  classResults,
  forFamily,
  gradingScaleText,
  rankOf,
  resultFingerprint,
  resultsLink,
  scoreOf,
  type ApiReportCard,
  type ResultMark,
  type ResultPaper,
} from '../report-cards'
import { isAppPath } from '../notifications'

const papers: ResultPaper[] = [
  { subjectId: 'mat', name: 'Mathematics', code: 'MAT', maxMarks: 80 },
  { subjectId: 'sci', name: 'Science', code: 'SCI', maxMarks: 80 },
  { subjectId: 'eng', name: 'English', code: 'ENG', maxMarks: 40 },
]

/** studentId → [maths, science, english]; a number, 'AB' or null (not marked). */
function results(table: Record<string, (number | 'AB' | null)[]>, scheme: 'cbse' | 'icse' | 'state' = 'cbse') {
  const markOf = (studentId: string, subjectId: string): ResultMark | undefined => {
    const cell = table[studentId]?.[papers.findIndex((p) => p.subjectId === subjectId)]
    return cell == null ? undefined : cell === 'AB' ? { marks: null, absent: true } : { marks: cell, absent: false }
  }
  return classResults(scheme, papers, Object.keys(table), markOf)
}

describe('the paper’s state machine', () => {
  // Every (action, status) pair, against the one table of what is allowed.
  const ALLOWED: Record<PaperAction, Partial<Record<PaperStatus, PaperStatus>>> = {
    submit: { draft: 'submitted' },
    send_back: { submitted: 'draft' },
    approve: { submitted: 'approved' },
    reopen: { moderated: 'submitted', approved: 'submitted' },
    publish: { moderated: 'published', approved: 'published' },
  }

  it('allows exactly the listed moves and refuses every other', () => {
    for (const action of PAPER_ACTIONS) {
      for (const from of PAPER_STATUSES) {
        expect(nextPaperStatus(action, from), `${action} from ${from}`).toBe(ALLOWED[action][from] ?? null)
        expect(PAPER_TRANSITIONS[action].includes(from)).toBe(from in ALLOWED[action])
      }
    }
  })

  it('an approval after a change in moderation reads "moderated"', () => {
    expect(nextPaperStatus('approve', 'submitted', { changedInModeration: true })).toBe('moderated')
    expect(nextPaperStatus('approve', 'submitted', { changedInModeration: false })).toBe('approved')
    expect(nextPaperStatus('approve', 'draft', { changedInModeration: true })).toBeNull()
    expect(isApprovedPaper('moderated') && isApprovedPaper('approved')).toBe(true)
    expect(isApprovedPaper('submitted') || isApprovedPaper('published') || isApprovedPaper('draft')).toBe(false)
  })

  it('nothing leaves published', () => {
    for (const action of PAPER_ACTIONS) expect(nextPaperStatus(action, 'published')).toBeNull()
  })

  it('the exam is in moderation once none of its papers is a draft, and back in marks entry when one is', () => {
    expect(examStatusFor('marks_entry', ['submitted', 'approved', 'moderated'])).toBe('moderation')
    expect(examStatusFor('marks_entry', ['submitted', 'draft'])).toBe('marks_entry')
    expect(examStatusFor('moderation', ['submitted', 'draft'])).toBe('marks_entry')
    expect(examStatusFor('moderation', ['approved'])).toBe('moderation')
    expect(examStatusFor('marks_entry', [])).toBe('marks_entry')
    // A draft exam hasn't opened, and a published one never goes back.
    expect(examStatusFor('draft', ['draft'])).toBe('draft')
    expect(examStatusFor('published', ['published'])).toBe('published')
    expect(examStatusFor('published', ['draft'])).toBe('published')
  })

  it('the exam cell changes marks on a submitted paper (moderation) or a published one (correction), nowhere else', () => {
    const kinds = (exam: ExamStatus) => PAPER_STATUSES.map((status) => moderationKind(exam, status))
    expect(kinds('marks_entry')).toEqual([null, 'moderation', null, null, null])
    expect(kinds('moderation')).toEqual([null, 'moderation', null, null, null])
    expect(kinds('published')).toEqual([null, null, null, null, 'correction'])
    expect(kinds('draft')).toEqual([null, null, null, null, null])
  })

  it('marks are compared by value: absent is absent whatever the marks field says, and no mark is a value too', () => {
    expect(sameMark({ marks: 12, absent: false }, { marks: 12, absent: false })).toBe(true)
    expect(sameMark({ marks: 12, absent: false }, { marks: 12.5, absent: false })).toBe(false)
    expect(sameMark({ marks: null, absent: true }, { marks: null, absent: true })).toBe(true)
    expect(sameMark({ marks: null, absent: true }, { marks: 0, absent: false })).toBe(false)
    expect(sameMark(null, null)).toBe(true)
    expect(sameMark(null, { marks: 0, absent: false })).toBe(false)
    expect(sameMark({ marks: 0, absent: false }, undefined)).toBe(false)
  })
})

describe('publishing is all or nothing', () => {
  const paper = (id: string, status: PaperStatus, entered = 40, total = 40) => ({ id, status, entered, total })

  it('every paper must be approved, with a mark for every student', () => {
    expect(publishBlockers('moderation', [paper('a', 'approved'), paper('b', 'moderated')])).toEqual([])
    expect(
      publishBlockers('moderation', [paper('a', 'approved'), paper('b', 'submitted'), paper('c', 'draft')]),
    ).toEqual([
      { code: 'paper_not_approved', paperId: 'b', status: 'submitted' },
      { code: 'paper_not_approved', paperId: 'c', status: 'draft' },
    ])
    // A student who joined after the paper was approved has no mark: it can't go out with a blank.
    expect(publishBlockers('moderation', [paper('a', 'approved', 39, 40)])).toEqual([
      { code: 'paper_incomplete', paperId: 'a', blanks: 1 },
    ])
  })

  it('not a draft exam, not twice, and not an exam with no papers', () => {
    expect(publishBlockers('draft', [paper('a', 'approved')])).toEqual([{ code: 'exam_status', status: 'draft' }])
    expect(publishBlockers('published', [paper('a', 'published')])).toEqual([
      { code: 'exam_status', status: 'published' },
    ])
    expect(publishBlockers('moderation', [])).toEqual([{ code: 'no_papers' }])
  })
})

describe('rank', () => {
  it('ties share a rank and the next rank skips', () => {
    const totals = [180, 172, 172, 160, 150]
    expect(totals.map((t) => rankOf(t, totals))).toEqual([1, 2, 2, 4, 5])
    expect(rankOf(200, [])).toBe(1)
  })

  it('is among classmates with marks in every paper; a student absent from one has no rank', () => {
    const r = results({
      a: [70, 60, 30], // 160
      b: [75, 65, 32], // 172
      c: [75, 65, 32], // 172
      d: [80, 'AB', 38], // absent in Science: no rank
      e: [60, 60, null], // English not marked: no rank
      f: [78, 70, 32], // 180
    })
    expect(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => r.get(id)!.rank)).toEqual([4, 2, 2, null, null, 1])
    // "of N" is the students ranked (4 with marks in every paper), on every card; the class is 6 and says so itself.
    for (const id of ['a', 'd', 'e']) expect([r.get(id)!.rankOf, r.get(id)!.classSize]).toEqual([4, 6])
  })
})

describe('a student’s result', () => {
  it('totals the papers with marks; the percentage is over those papers, the full max over all of them', () => {
    const r = results({ a: [60, 'AB', 30], b: [40, 50, 20] })
    expect(r.get('a')).toMatchObject({ total: 90, totalMax: 120, fullMax: 200, pct: 75, grade: 'B1', rank: null })
    expect(r.get('b')).toMatchObject({
      total: 110,
      totalMax: 200,
      fullMax: 200,
      pct: 55,
      grade: 'C1',
      rank: 1,
      rankOf: 1,
    })
    expect(r.get('a')!.subjects.map((s) => [s.subjectId, s.marks, s.absent, s.grade])).toEqual([
      ['mat', 60, false, 'B1'],
      ['sci', null, true, null],
      ['eng', 30, false, 'B1'],
    ])
  })

  it('keeps the percentage exact where the numbers are (28 of 50 is 56, not 56.00000000000001)', () => {
    const r = classResults('cbse', [{ subjectId: 'x', name: 'X', code: 'X', maxMarks: 50 }], ['a'], () => ({
      marks: 28,
      absent: false,
    }))
    expect(r.get('a')!.pct).toBe(56)
  })

  it('a student with nothing marked has no percentage, grade or rank', () => {
    const r = results({ a: [null, null, null], b: [10, 10, 10] })
    expect(r.get('a')).toMatchObject({ total: 0, totalMax: 0, pct: null, grade: null, rank: null, rankOf: 1 })
    expect(r.get('a')!.subjects.every((s) => s.marks === null && !s.absent && s.grade === null)).toBe(true)
  })

  it('class averages count the students with marks; the total average needs every paper to have one', () => {
    const r = results({ a: [60, 'AB', 30], b: [40, 50, 20] })
    expect(r.get('a')!.subjects.map((s) => s.classAvg)).toEqual([50, 50, 25])
    expect(r.get('a')).toMatchObject({ classAvgTotal: 125, classAvgPct: 62.5 })
    const none = results({ a: [60, null, 30], b: [40, null, 20] })
    expect(none.get('a')!.subjects[1]!.classAvg).toBeNull()
    expect(none.get('a')).toMatchObject({ classAvgTotal: null, classAvgPct: null })
  })

  it('grades by the school’s scheme', () => {
    const table = { a: [72, 72, 36] } // 90%
    expect(results(table, 'cbse').get('a')!.grade).toBe('A2')
    expect(results(table, 'icse').get('a')!.grade).toBe('A')
    expect(results(table, 'state').get('a')!.grade).toBe('A+')
    expect(gradingScaleText('cbse')).toBe(
      'A1 91–100 · A2 81–90 · B1 71–80 · B2 61–70 · C1 51–60 · C2 41–50 · D 33–40 · E below 33',
    )
    expect(gradingScaleText('icse')).toBe('A 90–100 · B 75–89 · C 60–74 · D 45–59 · E 33–44 · F below 33')
  })

  it('an exam with no papers ranks nobody', () => {
    const r = classResults('cbse', [], ['a'], () => undefined)
    expect(r.get('a')).toMatchObject({ subjects: [], total: 0, fullMax: 0, pct: null, rank: null, rankOf: 0 })
  })
})

describe('attendance on the card', () => {
  it('present and late count a day, a half day half; absent and leave none', () => {
    const days = (['present', 'late', 'halfday', 'absent', 'leave', 'present'] as const).map((status, i) => ({
      date: `2026-07-0${i + 1}`,
      status,
    }))
    expect(cardAttendance(days)).toEqual({ attended: 3.5, working: 6, pct: 58, from: '2026-07-01', to: '2026-07-06' })
  })

  it('Rahul’s 57.5 of 61 days is 94%; no registers is no percentage', () => {
    expect(attendanceSummary(57.5, 61, '2026-07-01', '2026-09-10').pct).toBe(94)
    expect(cardAttendance([])).toEqual({ attended: 0, working: 0, pct: null, from: null, to: null })
  })
})

describe('what a family’s copy leaves out', () => {
  const [student] = [...results({ a: [60, 50, 30], b: [40, 50, 20] }).entries()].map(([, r]) => r)
  const card: ApiReportCard = {
    ...student!,
    school: { name: 'S', address: '', board: 'CBSE', logoUrl: null, academicYear: '2026-27' },
    exam: { id: 'e', name: 'Mid-term', term: 'Term 1', publishedOn: '2026-09-10' },
    student: {
      id: 'a',
      admissionNo: 'A-1',
      firstName: 'Rahul',
      lastName: 'Sharma',
      dob: '2011-01-01',
      rollNo: 12,
      sectionId: 's',
      className: '10',
      sectionName: 'A',
    },
    guardians: { father: 'Suresh', mother: 'Kavita' },
    classTeacher: 'Priya',
    principal: 'Meera',
    gradingScheme: 'cbse',
    attendance: attendanceSummary(57.5, 61, '2026-07-01', '2026-09-10'),
    coScholastic: [],
    remark: '',
    version: 1,
    issuedAt: '2026-09-10T13:10',
    outdated: true,
  }

  it('the class averages and the staff’s "outdated" flag; the rank stays', () => {
    const family = forFamily(card)
    expect(JSON.stringify(family)).not.toMatch(/classAvg|outdated/)
    expect(family).toMatchObject({ total: 140, rank: 1, rankOf: 2, version: 1 })
    expect(family.subjects.map((s) => Object.keys(s).sort())).toEqual(
      card.subjects.map(() => ['absent', 'code', 'grade', 'marks', 'maxMarks', 'name', 'subjectId']),
    )
    // The original is untouched.
    expect(card.subjects[0]!.classAvg).toBe(50)
  })

  it('a correction changes the fingerprint; a remark doesn’t', () => {
    const corrected = { ...card, subjects: card.subjects.map((s, i) => (i ? s : { ...s, marks: 61 })), total: 141 }
    expect(resultFingerprint(corrected)).not.toBe(resultFingerprint(card))
    const reworded: ApiReportCard = { ...card, remark: 'New remark', outdated: false }
    expect(resultFingerprint(reworded)).toBe(resultFingerprint(card))
  })

  it('the bell item opens the parent’s Marks tab on that child and exam (an app path)', () => {
    const link = resultsLink('stu-1', 'ex-1')
    expect(link).toBe('/parent/learning?tab=marks&child=stu-1&exam=ex-1')
    expect(isAppPath(link)).toBe(true)
  })
})

describe('the analysis', () => {
  const cards = [...results({ a: [60, 50, 30], b: [40, 'AB', 20], c: [80, 70, 40] }).entries()].map(([id, r], i) => ({
    ...r,
    student: {
      id,
      admissionNo: id,
      firstName: id.toUpperCase(),
      lastName: 'Rao',
      dob: null,
      rollNo: i + 1,
      sectionId: id === 'c' ? 'sec-2' : 'sec-1',
      className: '1',
      sectionName: 'A',
    },
  }))

  it('scores each student over the papers they sat, and knows who sat them all', () => {
    expect(cards.map(scoreOf).map((s) => [s.studentId, s.total, s.max, s.pct, s.complete])).toEqual([
      ['a', 140, 200, 70, true],
      ['b', 60, 120, 50, false],
      ['c', 190, 200, 95, true],
    ])
  })

  it('averages each class and subject, and lists each class’s top students with every paper marked', () => {
    const a = analyse(cards)
    expect(a.byClass).toEqual([
      { sectionId: 'sec-1', students: 2, avgPct: 60, top: [{ studentId: 'a', name: 'A Rao', pct: 70 }] },
      { sectionId: 'sec-2', students: 1, avgPct: 95, top: [{ studentId: 'c', name: 'C Rao', pct: 95 }] },
    ])
    expect(a.bySubject).toEqual([
      { subjectId: 'mat', avgPct: 75 },
      { subjectId: 'sci', avgPct: 75 },
      { subjectId: 'eng', avgPct: 75 },
    ])
  })
})
