import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TIMETABLE_SETTINGS,
  applyCellChanges,
  duplicateCells,
  findClashes,
  freeTeachers,
  mondayOf,
  periodAt,
  settingsProblems,
  weekRange,
  weekdayOf,
  type Lesson,
} from '../timetable'

const L = (sectionId: string, day: number, period: number, subjectId: string, teacherId: string): Lesson => ({
  sectionId,
  day,
  period,
  subjectId,
  teacherId,
})

describe('timetable clash rules', () => {
  const week = [L('10a', 4, 6, 'mat', 'priya'), L('9b', 4, 2, 'mat', 'priya'), L('9b', 4, 6, 'eng', 'arjun')]

  it('a teacher put into a second section in the same period clashes', () => {
    const next = applyCellChanges(week, { cells: [L('9b', 4, 6, 'mat', 'priya')], clear: [] })
    expect(findClashes(next)).toEqual([{ teacherId: 'priya', day: 4, period: 6, sectionIds: ['10a', '9b'] }])
  })

  it('the same teacher in another period, or another day, is fine', () => {
    expect(findClashes(applyCellChanges(week, { cells: [L('9b', 4, 7, 'mat', 'priya')], clear: [] }))).toEqual([])
    expect(findClashes(applyCellChanges(week, { cells: [L('9b', 3, 6, 'mat', 'priya')], clear: [] }))).toEqual([])
  })

  it('writing a cell replaces what was there (the old teacher is freed)', () => {
    const next = applyCellChanges(week, {
      cells: [L('9b', 4, 6, 'mat', 'priya')],
      clear: [{ sectionId: '10a', day: 4, period: 6 }],
    })
    expect(findClashes(next)).toEqual([])
    expect(next.filter((l) => l.sectionId === '9b' && l.day === 4 && l.period === 6)).toEqual([
      L('9b', 4, 6, 'mat', 'priya'),
    ])
    expect(next.some((l) => l.sectionId === '10a' && l.period === 6)).toBe(false)
  })

  it('a swap (the teacher moves, the other section gets the old subject) has no clash', () => {
    const next = applyCellChanges(week, {
      cells: [L('9b', 4, 6, 'mat', 'priya'), L('10a', 4, 6, 'eng', 'arjun')],
      clear: [],
    })
    expect(findClashes(next)).toEqual([])
  })

  it('only clashes that touch the changed cells are reported when asked', () => {
    const messy = [...week, L('8a', 1, 1, 'sci', 'ravi'), L('6b', 1, 1, 'sci', 'ravi')]
    expect(findClashes(messy)).toHaveLength(1)
    expect(findClashes(messy, [{ sectionId: '9b', day: 4, period: 6 }])).toEqual([])
    expect(findClashes(messy, [{ sectionId: '8a', day: 1, period: 1 }])).toHaveLength(1)
  })

  it('the same cell twice in one save is refused', () => {
    expect(duplicateCells([L('9b', 4, 6, 'mat', 'priya'), L('9b', 4, 6, 'eng', 'arjun')])).toEqual([
      { sectionId: '9b', day: 4, period: 6 },
    ])
    expect(duplicateCells([L('9b', 4, 6, 'mat', 'priya'), L('9b', 4, 7, 'eng', 'arjun')])).toEqual([])
  })
})

describe('free teachers for a period', () => {
  const teachers = [
    { id: 'anita', name: 'Anita Rao' },
    { id: 'bala', name: 'Bala K' },
    { id: 'chitra', name: 'Chitra M' },
    { id: 'dev', name: 'Dev P' },
    { id: 'priya', name: 'Priya Sharma' },
  ]
  const week = [
    // Thursday (4), period 6: Priya and Dev are teaching.
    L('10a', 4, 6, 'mat', 'priya'),
    L('9b', 4, 6, 'sci', 'dev'),
    // Loads: Anita 3, Bala 1, Chitra 2.
    L('10a', 1, 1, 'mat', 'anita'),
    L('10a', 2, 1, 'mat', 'anita'),
    L('10a', 3, 1, 'mat', 'anita'),
    L('9b', 1, 2, 'eng', 'bala'),
    L('9b', 1, 3, 'eng', 'chitra'),
    L('9b', 2, 3, 'eng', 'chitra'),
  ]

  it('same subject first, then the lowest load, then by name', () => {
    const free = freeTeachers({
      teachers,
      week,
      subjectTeachers: [],
      substitutions: [],
      day: 4,
      period: 6,
      subjectId: 'mat',
    })
    expect(free.map((f) => [f.teacherId, f.sameSubject, f.load])).toEqual([
      ['anita', true, 3],
      ['bala', false, 1],
      ['chitra', false, 2],
    ])
  })

  it('a subject teacher mapping counts as the same subject even with no lessons placed yet', () => {
    const free = freeTeachers({
      teachers,
      week,
      subjectTeachers: [{ sectionId: '8a', subjectId: 'mat', teacherId: 'chitra' }],
      substitutions: [],
      day: 4,
      period: 6,
      subjectId: 'mat',
    })
    expect(free.map((f) => f.teacherId)).toEqual(['chitra', 'anita', 'bala'])
  })

  it('leaves out teachers who are away that day, already covering that period, or listed as away', () => {
    const free = freeTeachers({
      teachers,
      week,
      subjectTeachers: [],
      substitutions: [
        // Priya is away (someone covers her period 6), Bala already covers period 6 elsewhere.
        { sectionId: '10a', period: 6, absentTeacherId: 'priya', substituteId: 'bala' },
      ],
      day: 4,
      period: 6,
      subjectId: 'mat',
      away: ['chitra'],
    })
    expect(free.map((f) => f.teacherId)).toEqual(['anita'])
  })

  it('cover already taken that day adds to the load', () => {
    const free = freeTeachers({
      teachers,
      week,
      subjectTeachers: [],
      substitutions: [
        { sectionId: '9b', period: 4, absentTeacherId: 'priya', substituteId: 'bala' },
        { sectionId: '9b', period: 5, absentTeacherId: 'priya', substituteId: 'bala' },
      ],
      day: 4,
      period: 6,
      subjectId: 'eng',
    })
    // Bala (1 + 2 cover = 3) and Chitra (2) both teach English: Chitra first.
    expect(free.map((f) => [f.teacherId, f.load])).toEqual([
      ['chitra', 2],
      ['bala', 3],
      ['anita', 3],
    ])
  })
})

describe('timetable settings', () => {
  it('the defaults are valid: 8 periods, lunch after 4, Monday to Saturday', () => {
    expect(settingsProblems(DEFAULT_TIMETABLE_SETTINGS)).toEqual([])
    expect(DEFAULT_TIMETABLE_SETTINGS.periodsPerDay).toBe(8)
    expect(DEFAULT_TIMETABLE_SETTINGS.workingDays).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('reports overlapping periods, lunch problems and no working days', () => {
    const s = structuredClone(DEFAULT_TIMETABLE_SETTINGS)
    s.bells[1]!.startTime = '08:40'
    s.lunch.startTime = '11:00'
    s.workingDays = []
    expect(settingsProblems(s)).toEqual([
      'Period 2 starts before period 1 ends.',
      'Lunch starts before period 4 ends.',
      'Choose at least one working day.',
    ])
  })

  it('refuses a shape that does not add up', () => {
    expect(settingsProblems({ ...DEFAULT_TIMETABLE_SETTINGS, periodsPerDay: 7 })).toContain(
      'There must be one timing for each of the 7 periods.',
    )
    expect(settingsProblems({ ...DEFAULT_TIMETABLE_SETTINGS, lunchAfter: 8 })).toContain(
      'Lunch must come after one of periods 1 to 7.',
    )
    expect(
      settingsProblems({
        ...DEFAULT_TIMETABLE_SETTINGS,
        periodsPerDay: 1,
        bells: DEFAULT_TIMETABLE_SETTINGS.bells.slice(0, 1),
      }),
    ).toContain('Choose between 2 and 12 periods a day.')
    expect(settingsProblems({ ...DEFAULT_TIMETABLE_SETTINGS, workingDays: [1, 1] })).toContain(
      'Each working day can be listed once.',
    )
  })
})

describe('weekdayOf', () => {
  it('gives 1 (Monday) to 6 (Saturday), and 0 for Sunday', () => {
    expect(weekdayOf('2026-09-10')).toBe(4)
    expect(weekdayOf('2026-09-13')).toBe(0)
    expect(weekdayOf('2026-09-14')).toBe(1)
  })
})

describe('mondayOf and weekRange', () => {
  it('finds the Monday of the week, a Sunday belonging to the week before', () => {
    expect(mondayOf('2026-09-10')).toBe('2026-09-07')
    expect(mondayOf('2026-09-07')).toBe('2026-09-07')
    expect(mondayOf('2026-09-13')).toBe('2026-09-07')
    expect(mondayOf('2026-09-14')).toBe('2026-09-14')
    expect(mondayOf('2026-03-01')).toBe('2026-02-23')
  })

  it("gives the web's old thisMonday answer for every day of two years", () => {
    // The web's own function, as it was before it moved here: local-date arithmetic.
    const legacyThisMonday = (todayIso: string): string => {
      const [y, m, d] = todayIso.split('-').map(Number) as [number, number, number]
      const date = new Date(y, m - 1, d)
      date.setDate(date.getDate() - ((date.getDay() || 7) - 1))
      const pad = (n: number) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }
    expect(mondayOf('2026-10-04')).toBe('2026-09-28') // a Sunday, the case the web's own test pinned
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2028, 0, 1); t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10)
      expect(mondayOf(day)).toBe(legacyThisMonday(day))
    }
  })

  it('reads this Monday plus 13 days', () => {
    expect(weekRange('2026-09-10')).toEqual({ from: '2026-09-07', to: '2026-09-20' })
    expect(weekRange('2026-12-31')).toEqual({ from: '2026-12-28', to: '2027-01-10' })
  })
})

describe('periodAt', () => {
  const bells = DEFAULT_TIMETABLE_SETTINGS.bells
  it('names the period in progress, start inclusive and end exclusive', () => {
    expect(periodAt(bells, '08:30')).toBe(1)
    expect(periodAt(bells, '09:14')).toBe(1)
    expect(periodAt(bells, '09:15')).toBe(2)
  })
  it('is null before the day, after it and in a break', () => {
    expect(periodAt(bells, '08:00')).toBeNull()
    expect(periodAt(bells, '15:45')).toBeNull()
    expect(
      periodAt(
        [
          { period: 1, startTime: '08:00', endTime: '08:45' },
          { period: 2, startTime: '09:00', endTime: '09:45' },
        ],
        '08:50',
      ),
    ).toBeNull()
  })
})
