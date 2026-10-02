import { describe, it, expect } from 'vitest'
import { cbseGrade, gradeVariant } from '../grades'

describe('cbseGrade', () => {
  it.each([
    [100, 'A1'],
    [91, 'A1'],
    [90.99, 'A2'],
    [81, 'A2'],
    [80.99, 'B1'],
    [71, 'B1'],
    [70.99, 'B2'],
    [61, 'B2'],
    [60.99, 'C1'],
    [51, 'C1'],
    [50.99, 'C2'],
    [41, 'C2'],
    [40.99, 'D'],
    [33, 'D'],
    [32.99, 'E'],
    [0, 'E'],
  ])('%s%% is %s', (pct, grade) => {
    expect(cbseGrade(pct)).toBe(grade)
  })
})

describe('gradeVariant', () => {
  it('maps A1–B1 to good, B2–C2 to warn, D and E to bad', () => {
    expect(['A1', 'A2', 'B1'].map(gradeVariant)).toEqual(['good', 'good', 'good'])
    expect(['B2', 'C1', 'C2'].map(gradeVariant)).toEqual(['warn', 'warn', 'warn'])
    expect(['D', 'E'].map(gradeVariant)).toEqual(['bad', 'bad'])
  })
})
