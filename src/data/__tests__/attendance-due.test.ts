import { describe, expect, it } from 'vitest'
import { registerState, takeAttendanceTarget, takeRegisterUrl, type TodayRegister } from '@/data/attendance/due'

const morning: TodayRegister = { sectionId: 'sec-7a', marked: false }
const p2: TodayRegister = { sectionId: 'sec-8b', period: 2, startTime: '09:40', subjectId: 'math', marked: false }
const p5: TodayRegister = { sectionId: 'sec-7a', period: 5, startTime: '12:20', subjectId: 'sci', marked: false }

describe('registerState', () => {
  it('a marked register is marked whatever the time', () => {
    expect(registerState({ ...p5, marked: true }, '08:00')).toBe('marked')
  })
  it('a period is due once it has started, later before', () => {
    expect(registerState(p2, '09:40')).toBe('due')
    expect(registerState(p2, '09:39')).toBe('later')
  })
  it('the morning register is due from the start of the day', () => {
    expect(registerState(morning, '07:00')).toBe('due')
  })
})

describe('takeAttendanceTarget', () => {
  it('opens the one register that is due', () => {
    expect(takeAttendanceTarget([{ ...morning, marked: true }, p2, p5], '10:00')).toEqual({ kind: 'open', register: p2 })
  })
  it('lets her choose when several are due, morning register first', () => {
    const target = takeAttendanceTarget([p5, p2, morning], '13:10')
    expect(target.kind).toBe('choose')
    if (target.kind === 'choose') expect(target.due).toEqual([morning, p2, p5])
  })
  it('with nothing due, still lists later and marked registers to pick from', () => {
    const marked = { ...morning, marked: true }
    const target = takeAttendanceTarget([p5, marked], '10:00')
    expect(target).toEqual({ kind: 'choose', due: [], later: [p5], marked: [marked] })
  })
  it('with no registers today, an empty choice', () => {
    expect(takeAttendanceTarget([], '10:00')).toEqual({ kind: 'choose', due: [], later: [], marked: [] })
  })
})

describe('takeRegisterUrl', () => {
  it('a period register carries the period; the morning register none', () => {
    expect(takeRegisterUrl(p2)).toBe('/staff/attendance/mark/sec-8b?period=2')
    expect(takeRegisterUrl(morning)).toBe('/staff/attendance/mark/sec-7a')
  })
})
