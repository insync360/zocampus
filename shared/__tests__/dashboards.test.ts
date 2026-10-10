// The dashboards' figure maths (Prompt 27): attendance percentages and the "below" rule, the school's attendance from
// the day's registers, staff counted as present, fee status from an account's dues, the syllabus averages, the
// "Needs attention" list, and the report catalogue.
import { describe, expect, it } from 'vitest'
import type { ApiSectionDay } from '../attendance-office'
import { attendancePercent } from '../attendance-office'
import {
  ATTENDANCE_THRESHOLD,
  attendanceRegisterRow,
  buildAttentionAlerts,
  dayScore,
  feeStatusOf,
  isBelowThreshold,
  percentOf,
  REPORT_AVAILABILITY,
  REPORT_EXPORTS,
  REPORT_IDS,
  reportFileName,
  schoolAttendance,
  sectionCount,
  staffIsPresent,
  syllabusAverages,
  type AttentionFacts,
} from '../dashboards'
import type { MarkStatus } from '../attendance'

const counts = (present: number, total: number) => ({
  total,
  present,
  late: 0,
  halfday: 0,
  absent: total - present,
  leave: 0,
})
const actor = { staffId: null, employeeId: null, name: 'Asha Rao' }

function day(
  label: string,
  input: { morning?: [number, number]; headcount?: [number, number]; enrolled?: number; markedAt?: string },
): ApiSectionDay {
  const [className, sectionName] = label.split('-') as [string, string]
  const section = { id: `sec-${label}`, className, sectionName, label }
  return {
    section,
    classTeacher: { staffId: 't1', employeeId: 'T-1', name: 'Class Teacher' },
    enrolled: input.enrolled ?? input.morning?.[1] ?? 0,
    morning: input.morning
      ? {
          id: `reg-${label}`,
          section,
          date: '2026-10-05',
          period: null,
          submittedAt: '2026-10-05T03:25:00.000Z',
          markedAt: input.markedAt ?? '08:55',
          markedBy: actor,
          counts: counts(...input.morning),
          corrections: 0,
        }
      : null,
    headcount: input.headcount
      ? {
          id: `hc-${label}`,
          sectionId: section.id,
          date: '2026-10-05',
          present: input.headcount[0],
          total: input.headcount[1],
          recordedAt: '2026-10-05T03:40:00.000Z',
          markedAt: input.markedAt ?? '09:10',
          recordedBy: actor,
        }
      : null,
    lastHeadcountTotal: input.headcount?.[1] ?? null,
  }
}

describe('attendance percentages', () => {
  it('scores a day as attendancePercent does: present and late one, a half day half, absent and leave nothing', () => {
    const cases: MarkStatus[][] = [
      ['present', 'late', 'halfday', 'absent', 'leave'],
      ['present', 'present', 'absent'],
      ['halfday'],
      ['absent', 'leave'],
      [],
    ]
    for (const statuses of cases) {
      const score = statuses.reduce((s, x) => s + dayScore(x), 0)
      expect(percentOf(score, statuses.length)).toBe(attendancePercent(statuses))
    }
    expect(percentOf(0, 0)).toBeNull()
    expect(percentOf(2.5, 5)).toBe(50)
    // 74.5% rounds to 75: not below.
    expect(percentOf(149, 200)).toBe(75)
  })

  it('"below" compares the whole percentage, and never counts a student with no register day', () => {
    expect(isBelowThreshold(74)).toBe(true)
    expect(isBelowThreshold(75)).toBe(false)
    expect(isBelowThreshold(0)).toBe(true)
    expect(isBelowThreshold(null)).toBe(false)
    expect(isBelowThreshold(undefined)).toBe(false)
    expect(isBelowThreshold(89, 90)).toBe(true)
    expect(ATTENDANCE_THRESHOLD).toBe(75)
  })
})

describe('the school today', () => {
  it('is present ÷ strength over the sections marked so far: a register, else a head count', () => {
    const days = [
      day('10-A', { morning: [38, 40] }),
      day('9-C', { enrolled: 0 }),
      day('3-B', { headcount: [30, 35] }),
      day('1-A', { enrolled: 20 }),
    ]
    expect(schoolAttendance(days)).toEqual({ present: 68, total: 75, rate: 68 / 75, sections: 4, sectionsMarked: 2 })
    expect(sectionCount(days[1]!)).toBeNull()
    // A register wins over a head count for the same section.
    expect(sectionCount(day('2-A', { morning: [10, 12], headcount: [1, 1] }))).toEqual({ present: 10, total: 12 })
  })

  it('has no rate until a register is in (the tile prints "—", never 0%)', () => {
    expect(schoolAttendance([])).toEqual({ present: 0, total: 0, rate: null, sections: 0, sectionsMarked: 0 })
    expect(schoolAttendance([day('1-A', { enrolled: 30 })]).rate).toBeNull()
  })

  it('a register row is the section as the dashboard lists it', () => {
    expect(attendanceRegisterRow(day('10-A', { morning: [38, 40], markedAt: '08:55' }))).toMatchObject({
      present: 38,
      total: 40,
      markedAt: '08:55',
      markedBy: 'Asha Rao',
      classTeacher: 'Class Teacher',
    })
    // Not marked: the strength is the roster's.
    expect(attendanceRegisterRow(day('1-A', { enrolled: 20 }))).toMatchObject({
      present: null,
      total: 20,
      markedAt: null,
      markedBy: null,
    })
  })

  it('counts staff in school: present, late or a half day', () => {
    expect((['present', 'late', 'halfday', 'absent', 'leave'] as const).map(staffIsPresent)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ])
  })
})

describe('fees and syllabus', () => {
  it('a fee status is overdue before due before paid', () => {
    expect(feeStatusOf({ overduePaise: 1, duePaise: 500 })).toBe('overdue')
    expect(feeStatusOf({ overduePaise: 0, duePaise: 500 })).toBe('due')
    expect(feeStatusOf({ overduePaise: 0, duePaise: 0 })).toBe('paid')
  })

  it('averages the plans, and has no figure without plans', () => {
    expect(syllabusAverages([])).toEqual({ actualPct: null, expectedPct: null })
    expect(
      syllabusAverages([
        { actualPct: 61, expectedPct: 75 },
        { actualPct: 80, expectedPct: 76 },
      ]),
    ).toEqual({ actualPct: 71, expectedPct: 76 })
  })
})

describe('needs attention', () => {
  const facts: AttentionFacts = {
    syllabus: [
      { classLabel: '10-A', sectionId: 's1', subject: 'Maths', teacher: 'Priya Sharma', gap: 14, stale: false },
      { classLabel: '10-A', sectionId: 's1', subject: 'Science', teacher: 'Ravi Kumar', gap: 22, stale: true },
      { classLabel: '9-B', sectionId: 's2', subject: 'Maths', teacher: 'Priya Sharma', gap: 10, stale: true },
      { classLabel: '8-A', sectionId: 's3', subject: 'Maths', teacher: 'Ravi Kumar', gap: -3, stale: true },
    ],
    lowAttendance: { count: 3, threshold: 75 },
    fees: { students: 12, outstandingPaise: 23_300_000, feeDue: { title: 'Term 3 fees due', date: '2026-09-15' } },
    registers: {
      due: true,
      unmarked: [{ label: '9-C', classTeacher: 'Sanjay Rao' }],
      late: [{ label: '6-B', markedAt: '10:42' }],
    },
  }

  it('lists the five alerts in their fixed order, with the numbers each needs', () => {
    const alerts = buildAttentionAlerts(facts)
    expect(alerts.map((a) => [a.kind, a.status, a.count])).toEqual([
      // Two class-subjects more than 10 points behind, in one class (a gap of exactly 10 is not behind).
      ['syllabus-behind', 'bad', 1],
      ['low-attendance', 'warn', 3],
      // Teachers, once each.
      ['stale-progress', 'warn', 2],
      ['fees-pending', 'warn', 12],
      ['unmarked-registers', 'neutral', 1],
    ])
    expect(alerts[0]).toMatchObject({
      items: [
        { classLabel: '10-A', subject: 'Science', gap: 22 },
        { classLabel: '10-A', subject: 'Maths', gap: 14 },
      ],
    })
    expect(alerts[2]).toMatchObject({ teachers: ['Ravi Kumar', 'Priya Sharma'] })
    expect(alerts[3]).toMatchObject({
      outstandingPaise: 23_300_000,
      feeDue: { title: 'Term 3 fees due', date: '2026-09-15' },
    })
    expect(alerts[4]).toMatchObject({
      unmarked: [{ label: '9-C', classTeacher: 'Sanjay Rao' }],
      late: [{ label: '6-B', markedAt: '10:42' }],
    })
  })

  it('leaves out an alert with nothing to report, and every alert whose facts the role may not see', () => {
    expect(buildAttentionAlerts({})).toEqual([])
    expect(
      buildAttentionAlerts({
        syllabus: [{ classLabel: '1-A', sectionId: 's', subject: 'EVS', teacher: 'T', gap: 2, stale: false }],
        lowAttendance: { count: 0, threshold: 75 },
        fees: { students: 0, outstandingPaise: 0, feeDue: null },
        registers: { due: true, unmarked: [], late: [{ label: '1-A', markedAt: '11:00' }] },
      }),
    ).toEqual([])
    // The accountant: fees only.
    expect(buildAttentionAlerts({ fees: facts.fees }).map((a) => a.kind)).toEqual(['fees-pending'])
  })

  it('says nothing about unmarked registers before the cut-off or on a closed day', () => {
    const early = buildAttentionAlerts({ registers: { ...facts.registers!, due: false } })
    expect(early).toEqual([])
  })
})

describe('the report catalogue', () => {
  it('says where every report stands, and exports only reports that are live', () => {
    expect(Object.keys(REPORT_AVAILABILITY).sort()).toEqual([...REPORT_IDS].sort())
    for (const report of REPORT_EXPORTS) expect(REPORT_AVAILABILITY[report]).toEqual({ state: 'live' })
    expect(REPORT_IDS.filter((id) => REPORT_AVAILABILITY[id].state === 'v1.1')).toEqual([
      'admissions-funnel',
      'transport-roster',
      'library-overdue',
    ])
    expect(REPORT_IDS.filter((id) => REPORT_AVAILABILITY[id].state === 'pending')).toEqual([
      'payroll-register',
      'exam-analysis',
    ])
    expect(reportFileName('attendance-register', '2026-10-11')).toBe('attendance-register-2026-10-11.csv')
  })
})
