// The year rollover (Prompt 34; PRD CORE-6): the contract and the pure rules, shared by the app (src/data/rollover)
// and the server (server/src/rollover). The plan is worked out by one function, buildPlan, from the school's records
// as they are; the dry run shows it and the commit applies exactly it (the commit works the plan out again under its
// locks and refuses if it is no longer the plan the person reviewed: planFingerprint).
//
// What a rollover does, in one transaction for one school:
//   - every student in a class this year is promoted to the next class (same section letter), detained in the same
//     class, graduated (the last class) or leaves, as the plan says; nothing about this year's enrolment is rewritten
//     except that it is closed;
//   - every fee account's balance (dues, or credit held) becomes an opening balance on the student's account in the
//     new year: a new ledger entry there, never a change to an old one;
//   - leave balances carry forward by each leave type's cap, as a new entry in the new year's leave ledger;
//   - the new year becomes the current one and the old year is archived: read-only from then on.
import type { ISODate } from './types/common'

// ── Academic years ──────────────────────────────────────────────────────────────────────────────────────────────────

/** `upcoming`: made ready, not started. `archived`: rolled over, read-only. `past`: an older year never rolled here. */
export type AcademicYearState = 'upcoming' | 'current' | 'archived' | 'past'

export interface ApiYear {
  id: string
  /** "2026-27" */
  label: string
  startsOn: ISODate
  endsOn: ISODate
  state: AcademicYearState
}

/** GET /v1/academic-years: the school's years, newest first, and the one in use. */
export interface ApiAcademicYears {
  years: ApiYear[]
  current: string | null
}

/** The header that asks for another year's records than the current one's. Reads only for an archived year. */
export const YEAR_HEADER = 'X-Academic-Year'

export const YEAR_LABEL = /^\d{4}-\d{2}$/

/** "2026-27" → "2027-28". */
export function nextYearLabel(label: string): string {
  const start = Number(label.slice(0, 4)) + 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

/** The April-to-March year after the one starting on `startsOn`. */
export function nextYearOf(year: { label: string; startsOn: ISODate }): {
  label: string
  startsOn: ISODate
  endsOn: ISODate
} {
  const start = Number(year.startsOn.slice(0, 4)) + 1
  return { label: nextYearLabel(year.label), startsOn: `${start}-04-01`, endsOn: `${start + 1}-03-31` }
}

/** A date one year on (an instalment's due date in the copied structure): 29 February becomes 28 February. */
export function plusOneYear(date: ISODate): ISODate {
  const year = Number(date.slice(0, 4)) + 1
  const rest = date.slice(4)
  if (rest === '-02-29') return `${year}-02-28`
  return `${year}${rest}`
}

// ── The plan ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the office may decide for a student; anything else follows from the class they are in. */
export const ROLLOVER_DECISIONS = ['promote', 'detain', 'leave'] as const
export type RolloverDecision = (typeof ROLLOVER_DECISIONS)[number]

/**
 * What happens to a student: `promote` to the next class, `detain` in the same class, `graduate` from the last class,
 * `leave` the school, or `placed` (the office already gave them a class in the new year).
 */
export type RolloverAction = 'promote' | 'detain' | 'graduate' | 'leave' | 'placed'

export interface PlanClass {
  id: string
  name: string
  sortOrder: number
}

export interface PlanSection {
  id: string
  classId: string
  name: string
}

export interface PlanStudentInput {
  studentId: string
  admissionNo: string
  firstName: string
  lastName: string | null
  enrolmentId: string
  sectionId: string
}

export interface PlanDecisionInput {
  studentId: string
  action: RolloverDecision
  toSectionId: string | null
}

export interface PlanBalanceInput {
  studentId: string
  accountId: string
  /** The class the old account's fee structure is for. */
  classId: string
  /** The sum of the account's ledger: positive is owed, negative is credit held. */
  balancePaise: number
}

export interface PlanInput {
  classes: readonly PlanClass[]
  /** This year's sections and the new year's. */
  fromSections: readonly PlanSection[]
  toSections: readonly PlanSection[]
  /** Every student with a class this year. */
  students: readonly PlanStudentInput[]
  /** Students who already have a class in the new year (their section there). */
  placed: ReadonlyMap<string, string>
  /** The highest roll number already taken in each of the new year's sections. */
  takenRolls: ReadonlyMap<string, number>
  decisions: readonly PlanDecisionInput[]
  /** Every fee account of this year with its balance. */
  balances: readonly PlanBalanceInput[]
}

export interface PlanStudent {
  studentId: string
  admissionNo: string
  name: string
  enrolmentId: string
  fromSectionId: string
  /** "9-B" */
  fromLabel: string
  fromClassId: string
  action: RolloverAction
  toSectionId: string | null
  /** "10-B"; null for a student who graduates or leaves. */
  toLabel: string | null
  toClassId: string | null
  /** Their roll number in the new section (by name, after the ones already taken); null without a new section. */
  rollNo: number | null
  /** True when the office decided this (detained, leaving, or another section than the usual one). */
  exception: boolean
  /** What stops this student moving: there is no section for them in the new year. */
  problem: 'no_section' | null
}

export interface PlanCarry {
  studentId: string
  fromAccountId: string
  amountPaise: number
  /** The class whose new-year fee structure the account is opened under. */
  classId: string
  /** True when the student has no class in the new year: the account holds only what is brought forward. */
  carryOnly: boolean
}

export interface PlanClassSummary {
  classId: string
  className: string
  /** The class its students move to; null for the last class. */
  toClassName: string | null
  students: number
  promote: number
  detain: number
  graduate: number
  leave: number
  placed: number
}

export interface RolloverPlan {
  students: PlanStudent[]
  classes: PlanClassSummary[]
  carries: PlanCarry[]
  /** Classes that need a fee structure in the new year, with how many accounts each opens. */
  feeClasses: { classId: string; className: string; accounts: number }[]
  totals: {
    students: number
    promote: number
    detain: number
    graduate: number
    leave: number
    placed: number
    /** Students with nowhere to go (a blocker). */
    unplaced: number
    carriedAccounts: number
    duesPaise: number
    creditPaise: number
  }
}

const byText = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })

/** The school's classes in order: by their place in the school's order, then by name ("9" before "10"). */
export function classOrder<T extends PlanClass>(classes: readonly T[]): T[] {
  return [...classes].sort((a, b) => a.sortOrder - b.sortOrder || byText(a.name, b.name) || a.id.localeCompare(b.id))
}

/** The class after this one, or null for the last. */
export function nextClass<T extends PlanClass>(classes: readonly T[], classId: string): T | null {
  const ordered = classOrder(classes)
  const index = ordered.findIndex((c) => c.id === classId)
  return index < 0 ? null : (ordered[index + 1] ?? null)
}

const fullName = (s: { firstName: string; lastName: string | null }) => [s.firstName, s.lastName ?? ''].join(' ').trim()

/**
 * The plan: every student's next class, and every balance that is carried. Pure, and the same for the same records,
 * whatever order they arrive in.
 */
export function buildPlan(input: PlanInput): RolloverPlan {
  const classById = new Map(input.classes.map((c) => [c.id, c]))
  const fromSection = new Map(input.fromSections.map((s) => [s.id, s]))
  const toSection = new Map(input.toSections.map((s) => [s.id, s]))
  const toByClassAndName = new Map(input.toSections.map((s) => [`${s.classId}|${s.name.toLowerCase()}`, s]))
  const decisionOf = new Map(input.decisions.map((d) => [d.studentId, d]))
  const label = (s: PlanSection) => `${classById.get(s.classId)?.name ?? '?'}-${s.name}`

  const students: PlanStudent[] = []
  for (const s of input.students) {
    const from = fromSection.get(s.sectionId)
    if (!from) continue
    const base = {
      studentId: s.studentId,
      admissionNo: s.admissionNo,
      name: fullName(s),
      enrolmentId: s.enrolmentId,
      fromSectionId: from.id,
      fromLabel: label(from),
      fromClassId: from.classId,
      rollNo: null,
    }
    const placedIn = input.placed.get(s.studentId)
    const placedSection = placedIn ? toSection.get(placedIn) : undefined
    if (placedSection) {
      students.push({
        ...base,
        action: 'placed',
        toSectionId: placedSection.id,
        toLabel: label(placedSection),
        toClassId: placedSection.classId,
        exception: false,
        problem: null,
      })
      continue
    }
    const decision = decisionOf.get(s.studentId)
    if (decision?.action === 'leave') {
      students.push({
        ...base,
        action: 'leave',
        toSectionId: null,
        toLabel: null,
        toClassId: null,
        exception: true,
        problem: null,
      })
      continue
    }
    const next = nextClass(input.classes, from.classId)
    const detained = decision?.action === 'detain'
    if (!detained && !next) {
      students.push({
        ...base,
        action: 'graduate',
        toSectionId: null,
        toLabel: null,
        toClassId: null,
        exception: false,
        problem: null,
      })
      continue
    }
    const targetClassId = detained ? from.classId : next!.id
    const usual = toByClassAndName.get(`${targetClassId}|${from.name.toLowerCase()}`)
    const chosen = decision?.toSectionId ? toSection.get(decision.toSectionId) : undefined
    // A chosen section counts only when it is one of the class the student is going to.
    const target = chosen && chosen.classId === targetClassId ? chosen : usual
    students.push({
      ...base,
      action: detained ? 'detain' : 'promote',
      toSectionId: target?.id ?? null,
      toLabel: target ? label(target) : null,
      toClassId: targetClassId,
      exception: detained || (!!target && !!usual && target.id !== usual.id),
      problem: target ? null : 'no_section',
    })
  }

  // Roll numbers in each new section: by name, after the ones already taken there.
  const arriving = new Map<string, PlanStudent[]>()
  for (const s of students) {
    if ((s.action === 'promote' || s.action === 'detain') && s.toSectionId) {
      const list = arriving.get(s.toSectionId) ?? []
      list.push(s)
      arriving.set(s.toSectionId, list)
    }
  }
  for (const [sectionId, list] of arriving) {
    list.sort(
      (a, b) =>
        byText(a.name, b.name) || byText(a.admissionNo, b.admissionNo) || a.studentId.localeCompare(b.studentId),
    )
    let roll = input.takenRolls.get(sectionId) ?? 0
    for (const s of list) s.rollNo = ++roll
  }
  students.sort(
    (a, b) =>
      byText(a.fromLabel, b.fromLabel) ||
      byText(a.name, b.name) ||
      byText(a.admissionNo, b.admissionNo) ||
      a.studentId.localeCompare(b.studentId),
  )

  const byStudent = new Map(students.map((s) => [s.studentId, s]))
  const carries: PlanCarry[] = []
  for (const b of input.balances) {
    if (b.balancePaise === 0) continue
    const s = byStudent.get(b.studentId)
    const continuing =
      !!s && (s.action === 'promote' || s.action === 'detain' || s.action === 'placed') && !!s.toClassId
    carries.push({
      studentId: b.studentId,
      fromAccountId: b.accountId,
      amountPaise: b.balancePaise,
      // Someone who isn't coming back: the class they would have gone to (where they join if they return and are
      // reinstated, so the account can then be billed that class's fees), or their own from the last class.
      classId: continuing ? s!.toClassId! : (nextClass(input.classes, b.classId)?.id ?? b.classId),
      carryOnly: !continuing,
    })
  }
  carries.sort((a, b) => a.studentId.localeCompare(b.studentId) || a.fromAccountId.localeCompare(b.fromAccountId))

  const feeCount = new Map<string, number>()
  for (const s of students) {
    if ((s.action === 'promote' || s.action === 'detain' || s.action === 'placed') && s.toClassId) {
      feeCount.set(s.toClassId, (feeCount.get(s.toClassId) ?? 0) + 1)
    }
  }
  for (const c of carries) if (c.carryOnly) feeCount.set(c.classId, (feeCount.get(c.classId) ?? 0) + 1)
  const feeClasses = classOrder(input.classes)
    .filter((c) => feeCount.has(c.id))
    .map((c) => ({ classId: c.id, className: c.name, accounts: feeCount.get(c.id)! }))

  const classes: PlanClassSummary[] = classOrder(input.classes)
    .map((c) => {
      const mine = students.filter((s) => s.fromClassId === c.id)
      const count = (action: RolloverAction) => mine.filter((s) => s.action === action).length
      return {
        classId: c.id,
        className: c.name,
        toClassName: nextClass(input.classes, c.id)?.name ?? null,
        students: mine.length,
        promote: count('promote'),
        detain: count('detain'),
        graduate: count('graduate'),
        leave: count('leave'),
        placed: count('placed'),
      }
    })
    .filter((c) => c.students > 0)

  const total = (action: RolloverAction) => students.filter((s) => s.action === action).length
  return {
    students,
    classes,
    carries,
    feeClasses,
    totals: {
      students: students.length,
      promote: total('promote'),
      detain: total('detain'),
      graduate: total('graduate'),
      leave: total('leave'),
      placed: total('placed'),
      unplaced: students.filter((s) => s.problem).length,
      carriedAccounts: carries.length,
      duesPaise: carries.reduce((sum, c) => sum + Math.max(0, c.amountPaise), 0),
      creditPaise: carries.reduce((sum, c) => sum + Math.max(0, -c.amountPaise), 0),
    },
  }
}

export interface PlanLeaveCarry {
  staffId: string
  leaveTypeId: string
  typeCode: string
  /** The balance the year closes with, and what of it goes forward (the type's cap). Half days. */
  closingHalfDays: number
  carryHalfDays: number
}

/**
 * Everything the commit will write, as one line of text: two plans with the same fingerprint do the same thing. The
 * server hashes it (planHash); the commit refuses a hash that is no longer the plan's.
 */
export function planFingerprint(
  years: { from: string; to: string },
  plan: Pick<RolloverPlan, 'students' | 'carries'>,
  leave: readonly PlanLeaveCarry[],
  /**
   * Whatever else decides what the commit writes, as `name=value` lines: the dates it uses, the fee structure each
   * class's accounts are opened from (so the amounts charged), the rules and route fees behind them, the riders.
   */
  extras: readonly string[] = [],
): string {
  const students = [...plan.students]
    .sort((a, b) => a.studentId.localeCompare(b.studentId))
    .map(
      (s) =>
        `${s.studentId}:${s.enrolmentId}:${s.action}:${s.toSectionId ?? '-'}:${s.rollNo ?? '-'}:${s.problem ?? ''}`,
    )
  const carries = [...plan.carries]
    .sort((a, b) => a.fromAccountId.localeCompare(b.fromAccountId))
    .map((c) => `${c.fromAccountId}:${c.studentId}:${c.amountPaise}:${c.classId}:${c.carryOnly ? 1 : 0}`)
  const leaves = [...leave]
    .sort((a, b) => a.staffId.localeCompare(b.staffId) || a.typeCode.localeCompare(b.typeCode))
    // By code, not id: a school on the default leave types has no rows (and so no ids) for them until its first write.
    .map((l) => `${l.staffId}:${l.typeCode}:${l.carryHalfDays}`)
  return [
    'v2',
    years.from,
    years.to,
    students.join(','),
    carries.join(','),
    leaves.join(','),
    [...extras].sort().join(','),
  ].join('|')
}

// ── Pre-flight ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A blocker stops the commit until it is put right. A warning is work the old year will be archived with as it
 * stands: the person committing has to tick each one.
 */
export const ROLLOVER_BLOCKERS = [
  'already_rolled',
  'not_prepared',
  'too_early',
  'no_section',
  'no_fee_structure',
  'online_payments_open',
  'online_payments_held',
  'counter_open',
  'balance_too_large',
] as const
export type RolloverBlocker = (typeof ROLLOVER_BLOCKERS)[number]

export const ROLLOVER_WARNINGS = [
  'exams_unpublished',
  'leave_pending',
  'concessions_pending',
  'refunds_pending',
  'payroll_open',
  'late_records',
  'unplaced_active',
  'no_students',
] as const
export type RolloverWarning = (typeof ROLLOVER_WARNINGS)[number]

export interface ApiRolloverCheck<Code extends string = string> {
  code: Code
  /** One line: what is in the way. */
  title: string
  /** What to do about it, or what archiving it means. */
  detail: string
  count: number
  /** The names behind the count, where a short list helps (exam names, class names). */
  items: string[]
}

export interface ApiRolloverPreflight {
  blockers: ApiRolloverCheck<RolloverBlocker>[]
  warnings: ApiRolloverCheck<RolloverWarning>[]
}

/**
 * The rollover opens the day after the year it closes ends: the year's last day is still a school day, with its
 * attendance, leave and fees. (A demo or training school may roll over any day.)
 */
export function rolloverOpensOn(fromYear: { endsOn: ISODate }): ISODate {
  const next = new Date(`${fromYear.endsOn}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return next.toISOString().slice(0, 10)
}

/**
 * The day the classes turn over: old places end and new ones begin on it (an enrolment's end is the first day the
 * student is no longer on the register). The new year's first day; for a demo or training school rolling over early,
 * today.
 */
export function turnoverDay(toYear: { startsOn: ISODate }, today: ISODate, practice: boolean): ISODate {
  return practice && today < toYear.startsOn ? today : toYear.startsOn
}

// ── The API's shapes ────────────────────────────────────────────────────────────────────────────────────────────────

export type RolloverRunStatus = 'none' | 'draft' | 'committed'

export interface ApiRolloverSummary {
  students: number
  promoted: number
  detained: number
  graduated: number
  left: number
  placed: number
  feeAccounts: number
  carriedAccounts: number
  /** Field rule: fee_dues. */
  duesPaise?: number
  /** Field rule: fee_dues. */
  creditPaise?: number
  riders: number
  leaveEntries: number
  leaveHalfDays: number
  /**
   * Hostel: continuing boarders whose hostel fee couldn't be charged (Hostel off, or the room's category has no namesake
   * in the new year). Present only when there are some: charge each from the allotment.
   */
  hostelUncharged?: number
}

/** GET /v1/rollover: where the school stands. */
export interface ApiRolloverStatus {
  fromYear: ApiYear | null
  /** The year after: its label and dates always; `id` only once it has been made ready. */
  toYear: { id: string | null; label: string; startsOn: ISODate; endsOn: ISODate } | null
  status: RolloverRunStatus
  /** The first day the commit is allowed (null: any day). */
  opensOn: ISODate | null
  today: ISODate
  /** What the new year has been given so far. */
  prepared: {
    sections: number
    timetableLessons: number
    feeStructures: number
    routeFees: number
  } | null
  /** The last rollover the school committed. */
  last: {
    fromYear: string
    toYear: string
    committedAt: string
    committedByName: string
    summary: ApiRolloverSummary
  } | null
}

/** POST /v1/rollover/prepare. */
export interface PrepareRolloverBody {
  /** Copy this year's timetable and subject teachers into the new year's sections (those that have none). */
  copyTimetable?: boolean
}

export interface ApiPlanStudent extends Omit<PlanStudent, 'enrolmentId' | 'fromClassId' | 'toClassId'> {
  /** "9": the class they are in, and the class they go to (null for a student who graduates or leaves). */
  fromClassName: string
  toClassName: string | null
  /** What is carried to the new year: owed (positive) or credit (negative). Field rule: fee_dues. */
  carryPaise?: number
}

/** GET /v1/rollover/plan: the dry run. Nothing is written. */
export interface ApiRolloverPlan {
  fromYear: string
  toYear: string
  /** What the commit must be given back: it changes whenever the plan does. */
  planHash: string
  classes: PlanClassSummary[]
  students: ApiPlanStudent[]
  /** The new year's sections, for choosing another one for a student. */
  sections: { id: string; label: string; className: string }[]
  totals: Omit<RolloverPlan['totals'], 'duesPaise' | 'creditPaise'> & {
    /** Field rule: fee_dues. */
    duesPaise?: number
    /** Field rule: fee_dues. */
    creditPaise?: number
  }
  fees: {
    /** Fee accounts the commit opens in the new year: one per continuing student, and one per leaver with a balance. */
    accounts: number
    carryOnlyAccounts: number
    classes: { className: string; accounts: number; hasStructure: boolean; annualPaise: number | null }[]
    /** Bus riders whose route continues in the new year. */
    riders: number
  }
  leave: {
    staff: number
    types: { typeCode: string; staff: number; halfDays: number }[]
  }
  preflight: ApiRolloverPreflight
}

/** PUT /v1/rollover/decisions: the exceptions. `promote` with no section puts a student back on the usual path. */
export interface RolloverDecisionsBody {
  decisions: { studentId: string; action: RolloverDecision; toSectionId?: string | null; note?: string }[]
}

/** POST /v1/rollover/commit. */
export interface CommitRolloverBody {
  /** The plan the person reviewed. */
  planHash: string
  /** The new year's label, typed by the person committing ("2027-28"). */
  confirm: string
  /** Every warning showing, ticked. */
  acknowledged: string[]
}

export interface ApiRolloverCommit {
  /** False when the school had already been rolled over: nothing was written. */
  committed: boolean
  fromYear: string
  toYear: string
  summary: ApiRolloverSummary
}

/** What the commit asks the person to type: the new year's label. */
export function confirmationPhrase(toYear: string): string {
  return toYear
}
