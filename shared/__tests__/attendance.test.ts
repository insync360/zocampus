import { describe, expect, it } from 'vitest'
import {
  correctionChanges,
  isMarkStatus,
  prefillRegister,
  registerCounts,
  rosterMismatch,
  startingStatus,
  type MarkStatus,
} from '@shared/attendance'

describe('startingStatus (ATT-2: where a register starts)', () => {
  it('a student already marked in this register keeps that mark', () => {
    expect(startingStatus({ existing: 'late', onLeave: true, morning: 'absent', period: 6 })).toEqual({
      status: 'late',
      source: 'register',
    })
  })

  it('approved leave starts as leave, on the morning register and on a period register', () => {
    expect(startingStatus({ onLeave: true, period: null })).toEqual({ status: 'leave', source: 'leave' })
    expect(startingStatus({ onLeave: true, period: 3 })).toEqual({ status: 'leave', source: 'leave' })
  })

  it('approved leave wins over the morning register', () => {
    expect(startingStatus({ onLeave: true, morning: 'absent', period: 2 })).toEqual({
      status: 'leave',
      source: 'leave',
    })
  })

  it('a period register carries the morning absence and the morning leave', () => {
    expect(startingStatus({ onLeave: false, morning: 'absent', period: 6 })).toEqual({
      status: 'absent',
      source: 'morning',
    })
    expect(startingStatus({ onLeave: false, morning: 'leave', period: 6 })).toEqual({
      status: 'leave',
      source: 'morning',
    })
  })

  it('late, half day and present in the morning start as present in a period register', () => {
    for (const morning of ['present', 'late', 'halfday'] as MarkStatus[]) {
      expect(startingStatus({ onLeave: false, morning, period: 4 })).toEqual({ status: 'present', source: 'default' })
    }
  })

  it('the morning register never carries from itself', () => {
    expect(startingStatus({ onLeave: false, morning: 'absent', period: null })).toEqual({
      status: 'present',
      source: 'default',
    })
  })

  it('everyone else starts present', () => {
    expect(startingStatus({ onLeave: false, period: 1 })).toEqual({ status: 'present', source: 'default' })
    expect(startingStatus({ onLeave: false, period: null })).toEqual({ status: 'present', source: 'default' })
  })
})

describe('prefillRegister', () => {
  const roster = ['s1', 's2', 's3', 's4', 's5']

  it('a new period register: leave first, then morning absences and leave, then present, in roster order', () => {
    const rows = prefillRegister({
      roster,
      period: 6,
      existing: new Map(),
      leave: new Set(['s4']),
      morning: new Map<string, MarkStatus>([
        ['s1', 'absent'],
        ['s2', 'late'],
        ['s4', 'absent'],
        ['s5', 'leave'],
      ]),
    })
    expect(rows).toEqual([
      { studentId: 's1', status: 'absent', source: 'morning' },
      { studentId: 's2', status: 'present', source: 'default' },
      { studentId: 's3', status: 'present', source: 'default' },
      { studentId: 's4', status: 'leave', source: 'leave' },
      { studentId: 's5', status: 'leave', source: 'morning' },
    ])
  })

  it('a submitted register shows what was submitted', () => {
    const rows = prefillRegister({
      roster: ['s1', 's2'],
      period: null,
      existing: new Map<string, MarkStatus>([
        ['s1', 'halfday'],
        ['s2', 'present'],
      ]),
      leave: new Set(['s2']),
      morning: new Map(),
    })
    expect(rows.map((r) => [r.status, r.source])).toEqual([
      ['halfday', 'register'],
      ['present', 'register'],
    ])
  })
})

describe('registerCounts', () => {
  it('present includes late and half day; absent and leave are counted apart', () => {
    const statuses: MarkStatus[] = ['present', 'present', 'late', 'halfday', 'absent', 'leave', 'absent']
    expect(registerCounts(statuses)).toEqual({
      total: 7,
      present: 4,
      late: 1,
      halfday: 1,
      absent: 2,
      leave: 1,
    })
  })

  it('an empty register is all zeros', () => {
    expect(registerCounts([])).toEqual({ total: 0, present: 0, late: 0, halfday: 0, absent: 0, leave: 0 })
  })
})

describe('rosterMismatch', () => {
  it('nothing missing or extra when the marks cover the roster exactly', () => {
    expect(rosterMismatch(['a', 'b'], ['b', 'a'])).toEqual({ missing: [], extra: [], duplicate: [] })
  })

  it('reports students left out, students not in the section, and students marked twice', () => {
    expect(rosterMismatch(['a', 'b', 'c'], ['a', 'x', 'a'])).toEqual({
      missing: ['b', 'c'],
      extra: ['x'],
      duplicate: ['a'],
    })
  })
})

describe('correctionChanges', () => {
  it('only the students whose status really changes', () => {
    const before = new Map<string, MarkStatus>([
      ['a', 'present'],
      ['b', 'absent'],
      ['c', 'late'],
    ])
    expect(
      correctionChanges(before, [
        { studentId: 'a', status: 'absent' },
        { studentId: 'b', status: 'absent' },
        { studentId: 'c', status: 'present' },
      ]),
    ).toEqual([
      { studentId: 'a', from: 'present', to: 'absent' },
      { studentId: 'c', from: 'late', to: 'present' },
    ])
  })

  it('a student not on the register is reported as unknown (from: null)', () => {
    expect(correctionChanges(new Map(), [{ studentId: 'z', status: 'late' }])).toEqual([
      { studentId: 'z', from: null, to: 'late' },
    ])
  })
})

describe('isMarkStatus', () => {
  it('accepts the five marks and nothing else', () => {
    for (const s of ['present', 'absent', 'late', 'halfday', 'leave']) expect(isMarkStatus(s)).toBe(true)
    for (const s of ['holiday', 'P', '', 'PRESENT']) expect(isMarkStatus(s)).toBe(false)
  })
})
