import { describe, expect, it } from 'vitest'
import { MAX_PAPER_MARKS } from '../exams'
import {
  cleanSubjectName,
  MAX_SUBJECT_NAME,
  maxMarksProblem,
  subjectCodeFor,
  subjectNameKey,
  subjectNameProblem,
} from '../exam-subjects'

describe('typed subject names (Create exam → Add subject)', () => {
  it('cleans spaces and compares names without case', () => {
    expect(cleanSubjectName('  Computer   Science ')).toBe('Computer Science')
    expect(subjectNameKey(' computer  SCIENCE')).toBe(subjectNameKey('Computer Science'))
    expect(subjectNameKey('Sanskrit')).not.toBe(subjectNameKey('Drawing'))
  })

  it('needs a name with letters, no longer than the limit', () => {
    expect(subjectNameProblem('Drawing')).toBeNull()
    expect(subjectNameProblem('संस्कृत')).toBeNull()
    expect(subjectNameProblem('   ')).toBe('Enter the subject name.')
    expect(subjectNameProblem('123')).toBe('A subject name needs letters.')
    expect(subjectNameProblem('x'.repeat(MAX_SUBJECT_NAME))).toBeNull()
    expect(subjectNameProblem('x'.repeat(MAX_SUBJECT_NAME + 1))).toMatch(/characters/)
  })
})

describe('max marks typed for a paper', () => {
  it('takes a whole number from 1 to 1000', () => {
    expect(MAX_PAPER_MARKS).toBe(1000)
    for (const ok of ['1', '25', '80', '100', '200', '250', '1000', ' 50 ']) expect(maxMarksProblem(ok), ok).toBeNull()
    for (const bad of ['', '0', '1001', '12.5', '-5', 'abc', '1e3', '00000'])
      expect(maxMarksProblem(bad), bad).toBe('Max marks: a whole number from 1 to 1000.')
  })
})

describe('the code a new subject gets', () => {
  it('initials for several words, the first letters for one', () => {
    expect(subjectCodeFor('Computer Science', [])).toBe('CS')
    expect(subjectCodeFor('Sanskrit', [])).toBe('SAN')
    expect(subjectCodeFor('Physical  education', [])).toBe('PE')
    expect(subjectCodeFor('Français', [])).toBe('FRA')
  })

  it('never repeats a code the school uses (whatever its case)', () => {
    expect(subjectCodeFor('Science Lab', ['SL'])).toBe('SL2')
    expect(subjectCodeFor('Science Lab', ['sl', 'SL2'])).toBe('SL3')
    expect(subjectCodeFor('Sanskrit', ['SAN', 'SAN2', 'SAN3'])).toBe('SAN4')
  })

  it('a name without Latin letters gets SUB', () => {
    expect(subjectCodeFor('संस्कृत', [])).toBe('SUB')
    expect(subjectCodeFor('ಕನ್ನಡ ಸಾಹಿತ್ಯ', ['SUB'])).toBe('SUB2')
  })

  it('always fits the database rule (A-Z, 0-9, up to 12)', () => {
    const many = Array.from({ length: 30 }, (_, i) => `A B C D E F ${i}`)
    const taken: string[] = []
    for (const name of many) {
      const code = subjectCodeFor(name, taken)
      expect(code).toMatch(/^[A-Z0-9_-]{1,12}$/)
      expect(taken).not.toContain(code)
      taken.push(code)
    }
  })
})
