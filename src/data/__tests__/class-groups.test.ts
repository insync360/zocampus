import { describe, expect, it } from 'vitest'
import type { SyllabusGapRow } from '@/mock'
import { classGroups, filterClassGroups } from '../learning/classGroups'

const plan = (sectionId: string, subjectId: string, gap: number): SyllabusGapRow => ({
  id: `${sectionId}-${subjectId}`,
  sectionId,
  subjectId,
  teacherId: 'priya',
  expectedPct: 70,
  actualPct: 70 - gap,
  gap,
  lastUpdated: '2026-09-08',
})

const NAMES: Record<string, string> = { eng: 'English', mat: 'Maths', sci: 'Science', art: 'Art', old: 'Sanskrit' }

const groups = classGroups({
  sections: [
    { id: '9a', className: '9', sectionName: 'A' },
    { id: '10b', className: '10', sectionName: 'B' },
    { id: '10a', className: '10', sectionName: 'A' },
    { id: 'new', className: '1', sectionName: 'C' },
  ],
  plans: [plan('10a', 'mat', 14), plan('10a', 'sci', 20), plan('10a', 'old', 0), plan('9a', 'mat', 10)],
  subjectIdsOf: (id) => (id === 'new' ? [] : ['eng', 'mat', 'sci', 'art']),
  subjectName: (id) => NAMES[id] ?? id,
  teacherOf: (_section, id) => (id === 'eng' ? 'Anitha Rao' : 'Not assigned'),
  teacherName: () => 'Priya Sharma',
  isStale: (p) => p.sectionId === '9a',
})
const labels = (list: typeof groups) => list.map((g) => g.label)
const tenA = groups.find((g) => g.sectionId === '10a')!

describe('classGroups', () => {
  it('lists every section, highest class first', () => {
    expect(labels(groups)).toEqual(['10-A', '10-B', '9-A', '1-C'])
  })
  it('puts pre-primary after Class 1', () => {
    const names = ['Nursery', '1', 'UKG', '12', 'LKG']
    const list = classGroups({
      sections: names.map((n) => ({ id: n, className: n, sectionName: 'A' })),
      plans: [],
      subjectIdsOf: () => [],
      subjectName: (x) => x,
      teacherOf: () => '',
      teacherName: () => '',
      isStale: () => false,
    })
    expect(list.map((g) => g.className)).toEqual(['12', '1', 'UKG', 'LKG', 'Nursery'])
  })
  it('lists every subject: planned ones first by gap, then the rest by name', () => {
    expect(tenA.subjects.map((s) => s.subject)).toEqual(['Science', 'Maths', 'Sanskrit', 'Art', 'English'])
    expect(tenA.subjects.at(-1)).toMatchObject({ teacher: 'Anitha Rao', plan: undefined, stale: false })
    expect(tenA.subjects[0].teacher).toBe('Priya Sharma')
  })
  it('counts plans, subjects more than 10% behind, and stale ones', () => {
    expect(tenA).toMatchObject({ tracked: 3, behind: 2, stale: 0 })
    // A gap of exactly 10 is not "more than 10% behind".
    expect(groups.find((g) => g.sectionId === '9a')).toMatchObject({ tracked: 1, behind: 0, stale: 1 })
  })
})

describe('filterClassGroups', () => {
  it('keeps everything without a filter, and one class by name', () => {
    expect(labels(filterClassGroups(groups, {}))).toEqual(['10-A', '10-B', '9-A', '1-C'])
    expect(labels(filterClassGroups(groups, { className: '10' }))).toEqual(['10-A', '10-B'])
  })
  it('narrows subjects for behind and stale', () => {
    const behind = filterClassGroups(groups, { behind: true })
    expect(labels(behind)).toEqual(['10-A'])
    expect(behind[0].subjects.map((s) => s.subject)).toEqual(['Science', 'Maths'])
    expect(labels(filterClassGroups(groups, { stale: true }))).toEqual(['9-A'])
    expect(filterClassGroups(groups, { stale: true, behind: true })).toEqual([])
  })
  it('searches class, subject and teacher, every word', () => {
    expect(filterClassGroups(groups, { q: '10-a MATHS' })[0].subjects.map((s) => s.subject)).toEqual(['Maths'])
    expect(labels(filterClassGroups(groups, { q: 'priya' }))).toEqual(['10-A', '9-A'])
    expect(filterClassGroups(groups, { q: 'class 10-B' })[0].subjects).toHaveLength(4)
    expect(labels(filterClassGroups(groups, { q: '1-C' }))).toEqual(['1-C'])
    expect(filterClassGroups(groups, { q: 'zzz' })).toEqual([])
  })
})
