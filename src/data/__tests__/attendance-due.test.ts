// The rules themselves are tested in shared/__tests__/staff-today.test.ts; the web keeps its own URL.
import { describe, expect, it } from 'vitest'
import { takeRegisterUrl } from '@/data/attendance/due'

describe('takeRegisterUrl', () => {
  it('a period register carries the period; the morning register none', () => {
    expect(takeRegisterUrl({ sectionId: 'sec-8b', period: 2 })).toBe('/staff/attendance/mark/sec-8b?period=2')
    expect(takeRegisterUrl({ sectionId: 'sec-7a' })).toBe('/staff/attendance/mark/sec-7a')
  })
})
