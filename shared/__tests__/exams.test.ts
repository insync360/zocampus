import { describe, expect, it } from 'vitest'
import {
  computeStats,
  round1,
  gradeForMarks,
  gradeVariantFor,
  marksSheetColumns,
  marksSheetMessage,
  markProblem,
  matchMarksSheet,
  paperOpenForEntry,
  paperStage,
  parseMarkCell,
  type MarksSheetStudent,
} from '../exams'
import { gradeVariant } from '../grades'

describe('marks against the paper’s max', () => {
  it.each([
    [0, 80, null],
    [80, 80, null],
    [37.5, 80, null],
    [80.5, 80, 'over_max'],
    [85, 80, 'over_max'],
    [-1, 80, 'not_a_mark'],
    [12.25, 80, 'not_a_mark'],
    [Number.NaN, 80, 'not_a_mark'],
  ])('%s out of %s → %s', (marks, max, problem) => {
    expect(markProblem(marks, max)).toBe(problem)
  })

  it('reads typed and pasted cells: blank, AB, whole or half marks, words', () => {
    expect(parseMarkCell('', 25)).toEqual({ state: 'empty' })
    expect(parseMarkCell(' AB ', 25)).toEqual({ state: 'absent' })
    expect(parseMarkCell('absent', 25)).toEqual({ state: 'absent' })
    expect(parseMarkCell('18.5', 25)).toEqual({ state: 'ok', value: 18.5 })
    expect(parseMarkCell('26', 25)).toEqual({ state: 'error', code: 'over_max', value: 26 })
    expect(parseMarkCell('12.3', 25)).toEqual({ state: 'error', code: 'not_a_mark', value: 12.3 })
    expect(parseMarkCell('twelve', 25)).toEqual({ state: 'error', code: 'not_a_mark', value: null })
  })
})

describe('grades per scheme', () => {
  it('CBSE 8-point: 70/80 is A2, 24/80 is E', () => {
    expect(gradeForMarks('cbse', 70, 80)).toBe('A2')
    expect(gradeForMarks('cbse', 73, 80)).toBe('A1')
    expect(gradeForMarks('cbse', 57, 80)).toBe('B1')
    expect(gradeForMarks('cbse', 24, 80)).toBe('E')
    expect(gradeForMarks('cbse', 20, 20)).toBe('A1')
  })

  it('ICSE A–F: 73/80 is A, 24/80 is F', () => {
    expect(gradeForMarks('icse', 73, 80)).toBe('A')
    expect(gradeForMarks('icse', 60, 80)).toBe('B')
    expect(gradeForMarks('icse', 24, 80)).toBe('F')
    expect(gradeForMarks('icse', 27, 80)).toBe('E')
  })

  it('state board A+–D: 73/80 is A+, 24/80 is D', () => {
    expect(gradeForMarks('state', 73, 80)).toBe('A+')
    expect(gradeForMarks('state', 56, 80)).toBe('B+')
    expect(gradeForMarks('state', 28, 80)).toBe('C')
    expect(gradeForMarks('state', 24, 80)).toBe('D')
  })

  it('the pill colour for CBSE is the app’s gradeVariant; other schemes by their bands', () => {
    for (const g of ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'D', 'E'])
      expect(gradeVariantFor('cbse', g)).toBe(gradeVariant(g))
    expect(['A', 'B', 'C', 'D', 'E', 'F'].map((g) => gradeVariantFor('icse', g))).toEqual([
      'good',
      'good',
      'warn',
      'warn',
      'bad',
      'bad',
    ])
    expect(['A+', 'A', 'B+', 'B', 'C+', 'C', 'D'].map((g) => gradeVariantFor('state', g))).toEqual([
      'good',
      'good',
      'good',
      'warn',
      'warn',
      'bad',
      'bad',
    ])
    expect(gradeVariantFor('icse', 'A1')).toBe('neutral')
  })
})

describe('a paper’s stage for the exam cell', () => {
  it('counts a paper as submitted only once someone submitted it (a complete draft is still a draft)', () => {
    expect(paperStage('marks_entry', 'draft', 40, 40)).toBe('draft')
    expect(paperStage('marks_entry', 'submitted', 32, 40)).toBe('submitted')
    expect(paperStage('moderation', 'moderated', 40, 40)).toBe('moderated')
    expect(paperStage('marks_entry', 'draft', 32, 40)).toBe('draft')
    expect(paperStage('marks_entry', 'draft', 0, 40)).toBe('not_started')
    expect(paperStage('marks_entry', 'draft', 0, 0)).toBe('not_started')
    expect(paperStage('moderation', 'approved', 40, 40)).toBe('moderated')
    expect(paperStage('published', 'draft', 3, 40)).toBe('published')
  })

  it('takes marks only while the exam is in marks entry and the paper is a draft', () => {
    expect(paperOpenForEntry('marks_entry', 'draft')).toBe(true)
    expect(paperOpenForEntry('marks_entry', 'submitted')).toBe(false)
    expect(paperOpenForEntry('draft', 'draft')).toBe(false)
    expect(paperOpenForEntry('published', 'published')).toBe(false)
  })
})

describe('the marks sheet', () => {
  const roster: MarksSheetStudent[] = Array.from({ length: 20 }, (_, i) => ({
    id: `s${i + 1}`,
    rollNo: i + 1,
    firstName: `First${i + 1}`,
    lastName: 'Rao',
  }))
  // The demo's sheet: roll 9 is 5 above the max, roll 17 carries a name that isn't on the class list.
  const rows = roster.map((s, i) => ({
    rowNo: i + 2,
    cells: [
      String(s.rollNo),
      s.rollNo === 17 ? 'Rohan Mehta' : `${s.firstName} ${s.lastName}`,
      s.rollNo === 9 ? '85' : String(50 + i),
    ],
  }))

  it('finds the columns by their headers, or says what is missing', () => {
    expect(marksSheetColumns(['Roll no', 'Student name', 'Marks (out of 80)'])).toEqual({ roll: 0, name: 1, marks: 2 })
    expect(marksSheetColumns(['Roll', 'Marks'])).toEqual({ roll: 0, name: null, marks: 1 })
    expect(marksSheetColumns(['Name', 'Marks'])).toHaveProperty('problem')
  })

  it('flags rows 9 (above max) and 17 (not in the class) and readies the rest', () => {
    const out = matchMarksSheet(rows, { roll: 0, name: 1, marks: 2 }, roster, 80)
    const problems = out.filter((r) => r.error)
    expect(problems.map((r) => [r.rollNo, r.error])).toEqual([
      [9, 'over_max'],
      [17, 'not_found'],
    ])
    expect(problems.map((r) => marksSheetMessage(r, 80))).toEqual(['Marks 85 exceed max 80', 'Roll 17 not found'])
    expect(out.filter((r) => !r.error)).toHaveLength(18)
    expect(out[0]).toMatchObject({ rollNo: 1, studentId: 's1', marks: 50, absent: false })
  })

  it('compares names of any script as written, and never matches a student who has no roll number', () => {
    const cls: MarksSheetStudent[] = [
      { id: 'a', rollNo: 1, firstName: 'कविता', lastName: 'शर्मा' },
      { id: 'b', rollNo: 2, firstName: 'ರಾಹುಲ್', lastName: 'ಶರ್ಮಾ' },
      { id: 'c', rollNo: 3, firstName: 'José', lastName: 'D’Souza' },
      { id: 'd', rollNo: 0, firstName: 'No', lastName: 'Roll' },
      { id: 'e', rollNo: 0, firstName: 'Also', lastName: 'None' },
    ]
    const out = matchMarksSheet(
      [
        { rowNo: 2, cells: ['1', 'कविता  शर्मा', '10'] },
        // Rolls shifted by one: the name is another student's.
        { rowNo: 3, cells: ['2', 'कविता शर्मा', '11'] },
        { rowNo: 4, cells: ['3', 'jose dsouza', '12'] },
        { rowNo: 5, cells: ['0', '', '13'] },
        { rowNo: 6, cells: ['1', '...', '14'] },
      ],
      { roll: 0, name: 1, marks: 2 },
      cls,
      20,
    )
    expect(out.map((r) => [r.rowNo, r.studentId, r.error])).toEqual([
      [2, 'a', null],
      [3, null, 'not_found'],
      [4, 'c', null],
      [5, null, 'not_found'],
      [6, null, 'not_found'],
    ])
  })

  it('reads AB as absent, flags blanks, words and repeated rolls; names compare loosely', () => {
    const out = matchMarksSheet(
      [
        { rowNo: 2, cells: ['1', 'first1  rao', 'AB'] },
        { rowNo: 3, cells: ['2', 'First2 Rao', ''] },
        { rowNo: 4, cells: ['3', 'First3 Rao', 'ten'] },
        { rowNo: 5, cells: ['4', 'First4 Rao', '10'] },
        { rowNo: 6, cells: ['4', 'First4 Rao', '11'] },
        { rowNo: 7, cells: ['', '', ''] },
      ],
      { roll: 0, name: 1, marks: 2 },
      roster,
      20,
    )
    expect(out.map((r) => [r.rowNo, r.error, r.absent])).toEqual([
      [2, null, true],
      [3, 'blank', false],
      [4, 'not_a_mark', false],
      [5, 'duplicate', false],
      [6, 'duplicate', false],
    ])
  })
})

describe('computeStats (the class figures on the submit confirmation)', () => {
  it('has no average with nobody scored', () => {
    expect(computeStats([], 2, 30)).toEqual({ average: null, present: 0, absent: 2, total: 30 })
  })

  it('averages, and names everyone on the highest and lowest', () => {
    const stats = computeStats(
      [
        { name: 'Asha', value: 20 },
        { name: 'Bela', value: 20 },
        { name: 'Chitra', value: 5 },
      ],
      1,
      4,
    )
    expect(stats).toEqual({
      average: 15,
      highest: { value: 20, names: ['Asha', 'Bela'] },
      lowest: { value: 5, names: ['Chitra'] },
      present: 3,
      absent: 1,
      total: 4,
    })
  })

  it('rounds to one place', () => {
    expect(round1(66.666)).toBe(66.7)
  })
})
