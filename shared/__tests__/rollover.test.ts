// The rollover's pure rules (Prompt 34): the promotion mapping, the carry-forward maths and the plan's fingerprint.
import { describe, expect, it } from 'vitest'
import {
  buildPlan,
  classOrder,
  nextClass,
  nextYearLabel,
  nextYearOf,
  planFingerprint,
  plusOneYear,
  rolloverOpensOn,
  turnoverDay,
  type PlanInput,
} from '../rollover'
import {
  canTransition,
  daysBetween,
  eventKindFor,
  EVENT_STATUS,
  LIFECYCLE_EVENT_KINDS,
  STATUS_TRANSITIONS,
  withdrawalDateProblem,
} from '../student-lifecycle'
import { STUDENT_STATUSES } from '../people'

const classes = [
  { id: 'c10', name: '10', sortOrder: 10 },
  { id: 'c8', name: '8', sortOrder: 8 },
  { id: 'c9', name: '9', sortOrder: 9 },
]

/** 8-A, 9-A, 9-B and 10-A this year; the same again next year, plus 10-B for 9-B's students. */
function input(overrides: Partial<PlanInput> = {}): PlanInput {
  const section = (id: string, classId: string, name: string) => ({ id, classId, name })
  const student = (studentId: string, firstName: string, sectionId: string) => ({
    studentId,
    admissionNo: `A-${studentId}`,
    firstName,
    lastName: 'Rao',
    enrolmentId: `e-${studentId}`,
    sectionId,
  })
  return {
    classes,
    fromSections: [
      section('8a', 'c8', 'A'),
      section('9a', 'c9', 'A'),
      section('9b', 'c9', 'B'),
      section('10a', 'c10', 'A'),
    ],
    toSections: [
      section('n8a', 'c8', 'A'),
      section('n9a', 'c9', 'A'),
      section('n9b', 'c9', 'B'),
      section('n10a', 'c10', 'A'),
      section('n10b', 'c10', 'B'),
    ],
    students: [
      student('s1', 'Zoya', '8a'),
      student('s2', 'Arun', '8a'),
      student('s3', 'Meera', '9b'),
      student('s4', 'Kiran', '10a'),
      student('s5', 'Bala', '9a'),
    ],
    placed: new Map(),
    takenRolls: new Map(),
    decisions: [],
    balances: [],
    ...overrides,
  }
}

const of = (plan: ReturnType<typeof buildPlan>, id: string) => plan.students.find((s) => s.studentId === id)!

describe('years', () => {
  it('the year after, and a due date a year on', () => {
    expect(nextYearLabel('2026-27')).toBe('2027-28')
    expect(nextYearLabel('2098-99')).toBe('2099-00')
    expect(nextYearOf({ label: '2026-27', startsOn: '2026-04-01' })).toEqual({
      label: '2027-28',
      startsOn: '2027-04-01',
      endsOn: '2028-03-31',
    })
    expect(plusOneYear('2026-06-10')).toBe('2027-06-10')
    expect(plusOneYear('2028-02-29')).toBe('2029-02-28')
    expect(rolloverOpensOn({ endsOn: '2027-03-31' })).toBe('2027-04-01')
    expect(turnoverDay({ startsOn: '2027-04-01' }, '2027-04-20', false)).toBe('2027-04-01')
    expect(turnoverDay({ startsOn: '2027-04-01' }, '2026-10-02', false)).toBe('2027-04-01')
    expect(turnoverDay({ startsOn: '2027-04-01' }, '2026-10-02', true)).toBe('2026-10-02')
    expect(turnoverDay({ startsOn: '2027-04-01' }, '2027-04-20', true)).toBe('2027-04-01')
  })
})

describe('the promotion mapping', () => {
  it('classes go in the school’s order, 9 before 10, whatever order they arrive in', () => {
    expect(classOrder(classes).map((c) => c.name)).toEqual(['8', '9', '10'])
    expect(nextClass(classes, 'c8')?.name).toBe('9')
    expect(nextClass(classes, 'c10')).toBeNull()
    expect(nextClass(classes, 'nope')).toBeNull()
    // With no order set, names decide, numerically.
    const flat = classes.map((c) => ({ ...c, sortOrder: 0 }))
    expect(classOrder(flat).map((c) => c.name)).toEqual(['8', '9', '10'])
  })

  it('everyone moves to the next class and the same section letter; the last class graduates', () => {
    const plan = buildPlan(input())
    expect(of(plan, 's1')).toMatchObject({
      action: 'promote',
      fromLabel: '8-A',
      toLabel: '9-A',
      toSectionId: 'n9a',
      exception: false,
    })
    expect(of(plan, 's3')).toMatchObject({ action: 'promote', fromLabel: '9-B', toLabel: '10-B' })
    expect(of(plan, 's5')).toMatchObject({ action: 'promote', toLabel: '10-A' })
    expect(of(plan, 's4')).toMatchObject({ action: 'graduate', toLabel: null, toSectionId: null, rollNo: null })
    expect(plan.totals).toMatchObject({ students: 5, promote: 4, graduate: 1, detain: 0, leave: 0, unplaced: 0 })
    expect(plan.classes).toEqual([
      {
        classId: 'c8',
        className: '8',
        toClassName: '9',
        students: 2,
        promote: 2,
        detain: 0,
        graduate: 0,
        leave: 0,
        placed: 0,
      },
      {
        classId: 'c9',
        className: '9',
        toClassName: '10',
        students: 2,
        promote: 2,
        detain: 0,
        graduate: 0,
        leave: 0,
        placed: 0,
      },
      {
        classId: 'c10',
        className: '10',
        toClassName: null,
        students: 1,
        promote: 0,
        detain: 0,
        graduate: 1,
        leave: 0,
        placed: 0,
      },
    ])
  })

  it('roll numbers in a new section go by name, after the ones already taken there', () => {
    const plan = buildPlan(input({ takenRolls: new Map([['n9a', 3]]) }))
    expect(of(plan, 's2')).toMatchObject({ name: 'Arun Rao', rollNo: 4 })
    expect(of(plan, 's1')).toMatchObject({ name: 'Zoya Rao', rollNo: 5 })
    expect(of(plan, 's3').rollNo).toBe(1)
  })

  it('a detained student stays in the class, a leaver goes nowhere, a detained final-year student does not graduate', () => {
    const plan = buildPlan(
      input({
        decisions: [
          { studentId: 's1', action: 'detain', toSectionId: null },
          { studentId: 's3', action: 'leave', toSectionId: null },
          { studentId: 's4', action: 'detain', toSectionId: null },
        ],
      }),
    )
    expect(of(plan, 's1')).toMatchObject({ action: 'detain', toLabel: '8-A', exception: true, rollNo: 1 })
    expect(of(plan, 's3')).toMatchObject({ action: 'leave', toLabel: null, exception: true })
    expect(of(plan, 's4')).toMatchObject({ action: 'detain', toLabel: '10-A' })
    expect(plan.totals).toMatchObject({ promote: 2, detain: 2, leave: 1, graduate: 0 })
  })

  it('another section counts only when it is of the class the student is going to', () => {
    const chosen = buildPlan(input({ decisions: [{ studentId: 's3', action: 'promote', toSectionId: 'n10a' }] }))
    expect(of(chosen, 's3')).toMatchObject({ toLabel: '10-A', exception: true })
    const wrongClass = buildPlan(input({ decisions: [{ studentId: 's3', action: 'promote', toSectionId: 'n9a' }] }))
    expect(of(wrongClass, 's3')).toMatchObject({ toLabel: '10-B', exception: false })
  })

  it('a student with no section to go to is a problem, never silently dropped or misplaced', () => {
    const plan = buildPlan(input({ toSections: input().toSections.filter((s) => s.id !== 'n10b') }))
    expect(of(plan, 's3')).toMatchObject({
      action: 'promote',
      toSectionId: null,
      toLabel: null,
      problem: 'no_section',
      rollNo: null,
    })
    expect(plan.totals.unplaced).toBe(1)
    // Unless the office chooses one.
    const fixed = buildPlan(
      input({
        toSections: input().toSections.filter((s) => s.id !== 'n10b'),
        decisions: [{ studentId: 's3', action: 'promote', toSectionId: 'n10a' }],
      }),
    )
    expect(of(fixed, 's3')).toMatchObject({ toLabel: '10-A', problem: null })
  })

  it('a student the office already placed in the new year keeps that place', () => {
    const plan = buildPlan(
      input({ placed: new Map([['s1', 'n9b']]), decisions: [{ studentId: 's1', action: 'leave', toSectionId: null }] }),
    )
    expect(of(plan, 's1')).toMatchObject({ action: 'placed', toLabel: '9-B', rollNo: null })
    expect(plan.totals.placed).toBe(1)
  })
})

describe('carry-forward', () => {
  const balances = [
    { studentId: 's1', accountId: 'a1', classId: 'c8', balancePaise: 2_000_000 },
    { studentId: 's2', accountId: 'a2', classId: 'c8', balancePaise: 0 },
    { studentId: 's3', accountId: 'a3', classId: 'c9', balancePaise: -500_000 },
    { studentId: 's4', accountId: 'a4', classId: 'c10', balancePaise: 1_250_050 },
    // Withdrawn during the year: no class now, but still owing.
    { studentId: 'gone', accountId: 'a9', classId: 'c9', balancePaise: 300_000 },
  ]

  it('every balance that is not zero is carried, to the paisa, whoever it belongs to', () => {
    const plan = buildPlan(input({ balances }))
    expect(plan.carries).toEqual([
      // Someone who isn't coming back: under the class they would have gone to (the last class: their own).
      { studentId: 'gone', fromAccountId: 'a9', amountPaise: 300_000, classId: 'c10', carryOnly: true },
      { studentId: 's1', fromAccountId: 'a1', amountPaise: 2_000_000, classId: 'c9', carryOnly: false },
      { studentId: 's3', fromAccountId: 'a3', amountPaise: -500_000, classId: 'c10', carryOnly: false },
      { studentId: 's4', fromAccountId: 'a4', amountPaise: 1_250_050, classId: 'c10', carryOnly: true },
    ])
    const carried = plan.carries.reduce((sum, c) => sum + c.amountPaise, 0)
    expect(carried).toBe(balances.reduce((sum, b) => sum + b.balancePaise, 0))
    expect(plan.totals).toMatchObject({ carriedAccounts: 4, duesPaise: 3_550_050, creditPaise: 500_000 })
    expect(plan.totals.duesPaise - plan.totals.creditPaise).toBe(carried)
  })

  it('a continuing student’s account is opened under the class they go to; a leaver’s under the class they were in', () => {
    const plan = buildPlan(input({ balances, decisions: [{ studentId: 's1', action: 'leave', toSectionId: null }] }))
    expect(plan.carries.find((c) => c.studentId === 's1')).toMatchObject({ classId: 'c9', carryOnly: true })
    // Accounts each class's fee structure must cover: continuing students by their new class, leavers with a balance
    // by their old one.
    expect(plan.feeClasses).toEqual([
      { classId: 'c9', className: '9', accounts: 2 }, // s2 promoted; s1 leaving with dues (they would be in 9)
      { classId: 'c10', className: '10', accounts: 4 }, // s3, s5 promoted; "gone" and s4 with dues
    ])
  })
})

describe('the fingerprint', () => {
  const years = { from: '2026-27', to: '2027-28' }
  const leave = [{ staffId: 't1', leaveTypeId: 'x', typeCode: 'EL', closingHalfDays: 30, carryHalfDays: 30 }]

  it('is the same for the same records in any order', () => {
    const a = buildPlan(input())
    const b = buildPlan(input({ students: [...input().students].reverse(), classes: [...classes].reverse() }))
    expect(planFingerprint(years, a, leave)).toBe(planFingerprint(years, b, leave))
  })

  it('changes with a decision, a balance, a roll number, a leave carry or the years', () => {
    const base = planFingerprint(years, buildPlan(input()), leave)
    const changed = [
      planFingerprint(
        years,
        buildPlan(input({ decisions: [{ studentId: 's1', action: 'detain', toSectionId: null }] })),
        leave,
      ),
      planFingerprint(
        years,
        buildPlan(input({ balances: [{ studentId: 's1', accountId: 'a1', classId: 'c8', balancePaise: 1 }] })),
        leave,
      ),
      planFingerprint(years, buildPlan(input({ takenRolls: new Map([['n9a', 1]]) })), leave),
      planFingerprint(years, buildPlan(input()), [{ ...leave[0]!, carryHalfDays: 28 }]),
      planFingerprint(years, buildPlan(input()), []),
      planFingerprint({ from: '2027-28', to: '2028-29' }, buildPlan(input()), leave),
      planFingerprint(years, buildPlan(input()), leave, ['structure:c9=v2']),
      planFingerprint(years, buildPlan(input()), leave, ['turn=2027-04-01']),
    ]
    for (const other of changed) expect(other).not.toBe(base)
    expect(new Set(changed).size).toBe(changed.length)
  })
})

describe('the student lifecycle’s state machine', () => {
  it('a student leaves from active only and comes back to active only', () => {
    const allowed = STUDENT_STATUSES.flatMap((from) =>
      STUDENT_STATUSES.filter((to) => canTransition(from, to)).map((to) => `${from}>${to}`),
    )
    expect(allowed).toEqual(['active>withdrawn', 'active>graduated', 'withdrawn>active', 'graduated>active'])
    expect(STATUS_TRANSITIONS.withdrawn).not.toContain('graduated')
    expect(eventKindFor('active', 'withdrawn')).toBe('withdrawn')
    expect(eventKindFor('active', 'graduated')).toBe('graduated')
    expect(eventKindFor('withdrawn', 'active')).toBe('reinstated')
    expect(eventKindFor('graduated', 'active')).toBe('reinstated')
    expect(eventKindFor('withdrawn', 'graduated')).toBeNull()
    expect(eventKindFor('active', 'active')).toBeNull()
  })

  it('every kind of event says what it does to the status, within the allowed transitions', () => {
    for (const kind of LIFECYCLE_EVENT_KINDS) {
      const { from, to } = EVENT_STATUS[kind]
      for (const f of from) if (f !== null && f !== to) expect(canTransition(f, to), kind).toBe(true)
    }
  })

  it('a withdrawal’s last day: not in the future, not before the class began, at most 60 days back', () => {
    expect(withdrawalDateProblem('2026-10-02', '2026-10-02', '2026-04-01')).toBeNull()
    expect(withdrawalDateProblem('2026-09-01', '2026-10-02', '2026-04-01')).toBeNull()
    expect(withdrawalDateProblem('2026-10-03', '2026-10-02', '2026-04-01')).toMatch(/future/)
    expect(withdrawalDateProblem('2026-09-01', '2026-10-02', '2026-09-15')).toMatch(/before the student joined/)
    expect(withdrawalDateProblem('2026-08-03', '2026-10-02', '2026-04-01')).toBeNull()
    expect(withdrawalDateProblem('2026-08-02', '2026-10-02', '2026-04-01')).toMatch(/60 days/)
    expect(withdrawalDateProblem('2026-10-02', '2026-10-02', null)).toBeNull()
    expect(daysBetween('2026-08-03', '2026-10-02')).toBe(60)
  })
})
