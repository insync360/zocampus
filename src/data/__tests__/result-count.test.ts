import { describe, expect, it } from 'vitest'
import { resultCount } from '@/lib/format'

describe('resultCount', () => {
  it('shows the total when nothing is filtered out', () => {
    expect(resultCount(160, 160, 'student', 'students')).toBe('160 students')
    expect(resultCount(1, 1, 'student', 'students')).toBe('1 student')
    expect(resultCount(0, 0, 'student', 'students')).toBe('0 students')
  })
  it('shows how many of the total the filters leave, with Indian grouping', () => {
    expect(resultCount(40, 160, 'student', 'students')).toBe('40 of 160 students')
    expect(resultCount(0, 36, 'staff member', 'staff')).toBe('0 of 36 staff')
    expect(resultCount(1200, 123456, 'student', 'students')).toBe('1,200 of 1,23,456 students')
  })
})
