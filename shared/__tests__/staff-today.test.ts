// Staff Today's pure rules (moved from the web's src/data/attendance/due.ts and staff-month.ts for the native app,
// native app Phase 2 lane T1): which registers are due, the teacher's periods on a date, and a staff member's month.
import { describe, expect, it } from 'vitest'
import {
  registerState,
  staffMonthSummary,
  takeAttendanceTarget,
  teacherPeriodsOn,
  todayRegisters,
  type TodayRegister,
} from '../staff-today'
import type { ApiSubstitution, ApiTimetableSlot } from '../timetable'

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
    expect(takeAttendanceTarget([{ ...morning, marked: true }, p2, p5], '10:00')).toEqual({
      kind: 'open',
      register: p2,
    })
  })
  it('lets her choose when several are due, morning register first', () => {
    const target = takeAttendanceTarget([p5, p2, morning], '13:10')
    expect(target.kind).toBe('choose')
    if (target.kind === 'choose') expect(target.due).toEqual([morning, p2, p5])
  })
  it('with nothing due, still lists later and marked registers to pick from', () => {
    const marked = { ...morning, marked: true }
    const target = takeAttendanceTarget([p5, marked], '10:00')
    expect(target).toEqual({ kind: 'choose', due: [], later: [p5], marked: [marked], optional: [] })
  })
  it('with no registers today, an empty choice', () => {
    expect(takeAttendanceTarget([], '10:00')).toEqual({ kind: 'choose', due: [], later: [], marked: [], optional: [] })
  })
})

describe('todayRegisters', () => {
  // Her timetable has periods on this weekday whether or not the school is open (the timetable doesn't know holidays).
  const periods = [
    { sectionId: 'sec-8b', period: 2, startTime: '09:40', subjectId: 'math' },
    { sectionId: 'sec-7a', period: 5, startTime: '12:20', subjectId: 'sci' },
  ]
  const nothingMarked = () => false

  it('on a school day: her own morning register, then each period she teaches', () => {
    const registers = todayRegisters({
      schoolDay: true,
      ownSectionIds: ['sec-7a'],
      fallbackSectionIds: ['sec-7a', 'sec-8b'],
      periods,
      isMarked: nothingMarked,
    })
    expect(registers).toEqual([morning, p2, p5])
  })

  it('on a weekday holiday: the periods are dropped and nothing counts as due', () => {
    const registers = todayRegisters({
      schoolDay: false,
      ownSectionIds: ['sec-7a'],
      fallbackSectionIds: ['sec-7a', 'sec-8b'],
      periods,
      isMarked: nothingMarked,
    })
    expect(registers).toEqual([{ sectionId: 'sec-7a', marked: false, offDay: true }])
    const target = takeAttendanceTarget(registers, '13:10')
    // Never auto-opens, and "0 to mark now": the register is only there to pick.
    expect(target).toEqual({ kind: 'choose', due: [], later: [], marked: [], optional: registers })
  })

  it('on a Sunday with no own class: her classes, to choose from, never due', () => {
    const registers = todayRegisters({
      schoolDay: false,
      ownSectionIds: [],
      fallbackSectionIds: ['sec-8b', 'sec-7a'],
      periods: [],
      isMarked: (s) => s === 'sec-8b',
    })
    expect(registers.every((r) => registerState(r, '08:00') !== 'due')).toBe(true)
    const target = takeAttendanceTarget(registers, '08:00')
    expect(target.kind).toBe('choose')
    if (target.kind === 'choose') {
      expect(target.due).toEqual([])
      expect(target.marked.map((r) => r.sectionId)).toEqual(['sec-8b'])
      expect(target.optional.map((r) => r.sectionId)).toEqual(['sec-7a'])
    }
  })

  it('on a school day with nothing on the timetable and no own class: her classes’ morning registers', () => {
    const registers = todayRegisters({
      schoolDay: true,
      ownSectionIds: [],
      fallbackSectionIds: ['sec-8b'],
      periods: [],
      isMarked: nothingMarked,
    })
    expect(registers).toEqual([{ sectionId: 'sec-8b', marked: false }])
  })
})

describe('teacherPeriodsOn', () => {
  const slot = (over: Partial<ApiTimetableSlot>): ApiTimetableSlot => ({
    id: 'sl',
    sectionId: 'sec-7a',
    day: 1,
    period: 1,
    subjectId: 'sci',
    teacherId: 'st-priya',
    room: null,
    startTime: '08:30',
    endTime: '09:15',
    ...over,
  })
  const sub = (over: Partial<ApiSubstitution>): ApiSubstitution => ({
    id: 'sub-1',
    date: '2026-12-07',
    sectionId: 'sec-9c',
    period: 3,
    subjectId: 'eng',
    absentTeacherId: 'st-ravi',
    substituteId: 'st-priya',
    assignedAt: '07:50',
    notified: true,
    ...over,
  })
  // 7 December 2026 is a Monday (day 1).
  const week = {
    teacherId: 'st-priya',
    slots: [
      slot({ id: 'a', period: 5, startTime: '12:10', endTime: '13:00' }),
      slot({ id: 'b', period: 2, sectionId: 'sec-8b', subjectId: 'math', startTime: '09:15', endTime: '10:00' }),
      slot({ id: 'tue', day: 2, period: 1 }),
      slot({ id: 'away', period: 6, sectionId: 'sec-6a', startTime: '13:00', endTime: '13:50' }),
    ],
    coverSlots: [
      slot({
        id: 'cover',
        sectionId: 'sec-9c',
        period: 3,
        subjectId: 'eng',
        teacherId: 'st-ravi',
        startTime: '10:00',
        endTime: '10:45',
      }),
    ],
    substitutions: [
      sub({}),
      // Someone covers her period 6 today.
      sub({ id: 'sub-2', sectionId: 'sec-6a', period: 6, absentTeacherId: 'st-priya', substituteId: 'st-anil' }),
      // A cover next week doesn't land today.
      sub({ id: 'sub-3', date: '2026-12-14' }),
    ],
  }

  it('her periods on that weekday, the cover she gives, without the ones someone covers for her, by period', () => {
    const periods = teacherPeriodsOn(week, '2026-12-07')
    expect(periods.map((p) => [p.period, p.sectionId, p.subFor ?? null])).toEqual([
      [2, 'sec-8b', null],
      [3, 'sec-9c', 'st-ravi'],
      [5, 'sec-7a', null],
    ])
    expect(periods[1]).toMatchObject({ startTime: '10:00', endTime: '10:45', subjectId: 'eng' })
  })

  it('nothing on a Sunday', () => {
    expect(teacherPeriodsOn(week, '2026-12-06')).toEqual([])
  })
})

describe('staffMonthSummary', () => {
  it('counts the month only, leaves holidays out and counts a half day as half present', () => {
    const records = [
      { date: '2026-08-31', status: 'present' as const },
      { date: '2026-09-01', status: 'present' as const },
      { date: '2026-09-02', status: 'late' as const },
      { date: '2026-09-03', status: 'leave' as const },
      { date: '2026-09-04', status: 'absent' as const },
      { date: '2026-09-05', status: 'halfday' as const },
      { date: '2026-09-07', status: 'holiday' as const },
    ]
    expect(staffMonthSummary(records, '2026-09')).toEqual({ days: 5, present: 1.5, late: 1, leave: 1, absent: 1 })
  })

  it('is empty for a month with no records', () => {
    expect(staffMonthSummary([{ date: '2026-09-01', status: 'present' }], '2026-10')).toEqual({
      days: 0,
      present: 0,
      late: 0,
      leave: 0,
      absent: 0,
    })
  })

  it('does not match a month by prefix alone', () => {
    // "2026-1" must not pick up October to December.
    expect(staffMonthSummary([{ date: '2026-10-01', status: 'present' }], '2026-1').days).toBe(0)
  })
})
