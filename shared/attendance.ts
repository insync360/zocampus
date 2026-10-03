// Student attendance registers (Prompt 13; PRD ATT-1, ATT-2, ATT-3): the contract between the app and the API, and the
// pure rules both sides use.
//
// A register is one section's attendance on one date: the morning (daily) register (`period: null`) or one period's
// register. It is submitted once (a second submission is refused; a resend of the same submission, with the same
// Idempotency-Key, gets the first answer) and changed afterwards only by a correction with a reason, which is audited.
//
// Ids in requests and responses are the API's ids. Times: `submittedAt` / `at` are instants (ISO); `markedAt` /
// `atTime` are the same instants as IST clock times ("08:55"), which is what the screens show.

export const MARK_STATUSES = ['present', 'absent', 'late', 'halfday', 'leave'] as const
export type MarkStatus = (typeof MARK_STATUSES)[number]

export function isMarkStatus(value: string): value is MarkStatus {
  return (MARK_STATUSES as readonly string[]).includes(value)
}

/** Where a student's starting status in a register came from. */
export type PrefillSource = 'register' | 'leave' | 'morning' | 'default'

/** The reason a correction must give (stored as written; the app offers a fixed list and "Other"). */
export const CORRECTION_REASON_MAX = 200
/** The largest class a register takes in one request. */
export const MAX_REGISTER_STUDENTS = 200
/** The highest period number (bell_periods allows 1–20). */
export const MAX_PERIOD = 20

/**
 * Where one student starts when a register opens (ATT-2):
 * 1. already marked in this register: that mark;
 * 2. approved leave covering the date: leave;
 * 3. a period register: absent or on leave in that day's morning register carries over;
 * 4. everyone else: present.
 */
export function startingStatus(input: {
  existing?: MarkStatus
  onLeave: boolean
  morning?: MarkStatus
  period: number | null
}): { status: MarkStatus; source: PrefillSource } {
  if (input.existing) return { status: input.existing, source: 'register' }
  if (input.onLeave) return { status: 'leave', source: 'leave' }
  if (input.period !== null && (input.morning === 'absent' || input.morning === 'leave')) {
    return { status: input.morning, source: 'morning' }
  }
  return { status: 'present', source: 'default' }
}

export interface PrefillRow {
  studentId: string
  status: MarkStatus
  source: PrefillSource
}

/** startingStatus for every student on the roster, in roster order. */
export function prefillRegister(input: {
  roster: readonly string[]
  period: number | null
  existing: ReadonlyMap<string, MarkStatus>
  leave: ReadonlySet<string>
  morning: ReadonlyMap<string, MarkStatus>
}): PrefillRow[] {
  return input.roster.map((studentId) => ({
    studentId,
    ...startingStatus({
      existing: input.existing.get(studentId),
      onLeave: input.leave.has(studentId),
      morning: input.morning.get(studentId),
      period: input.period,
    }),
  }))
}

export interface RegisterCounts {
  total: number
  /** Present, late and half day: everyone who came. */
  present: number
  late: number
  halfday: number
  absent: number
  leave: number
}

export function registerCounts(statuses: Iterable<MarkStatus>): RegisterCounts {
  const counts: RegisterCounts = { total: 0, present: 0, late: 0, halfday: 0, absent: 0, leave: 0 }
  for (const s of statuses) {
    counts.total += 1
    if (s === 'present' || s === 'late' || s === 'halfday') counts.present += 1
    if (s === 'late') counts.late += 1
    else if (s === 'halfday') counts.halfday += 1
    else if (s === 'absent') counts.absent += 1
    else if (s === 'leave') counts.leave += 1
  }
  return counts
}

/** How a submission's students differ from the section's roster (a register marks every student once). */
export function rosterMismatch(
  roster: readonly string[],
  marked: readonly string[],
): { missing: string[]; extra: string[]; duplicate: string[] } {
  const inRoster = new Set(roster)
  const seen = new Set<string>()
  const duplicate = new Set<string>()
  for (const id of marked) {
    if (seen.has(id)) duplicate.add(id)
    seen.add(id)
  }
  return {
    missing: roster.filter((id) => !seen.has(id)),
    extra: [...seen].filter((id) => !inRoster.has(id)),
    duplicate: [...duplicate],
  }
}

export interface MarkChange {
  studentId: string
  /** null: the student isn't on the register. */
  from: MarkStatus | null
  to: MarkStatus
}

/** The marks a correction really changes. */
export function correctionChanges(
  before: ReadonlyMap<string, MarkStatus>,
  marks: readonly { studentId: string; status: MarkStatus }[],
): MarkChange[] {
  return marks
    .filter((m) => before.get(m.studentId) !== m.status)
    .map((m) => ({ studentId: m.studentId, from: before.get(m.studentId) ?? null, to: m.status }))
}

// ── The API ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiRegisterSection {
  id: string
  className: string
  sectionName: string
  label: string
}

/** Who submitted a register or made a correction. */
export interface ApiAttendanceActor {
  /** Their staff record here, if they have one. */
  staffId: string | null
  /** For the app's demo bridge (staff are matched by employee id). */
  employeeId: string | null
  name: string
}

/** One register without its marks (history rows, Teacher Today's pills). */
export interface ApiRegisterSummary {
  id: string
  section: ApiRegisterSection
  date: string
  /** null: the morning (daily) register. */
  period: number | null
  submittedAt: string
  /** submittedAt as an IST clock time, "08:55". */
  markedAt: string
  markedBy: ApiAttendanceActor
  counts: RegisterCounts
  /** Corrections made since it was submitted. */
  corrections: number
}

export interface ApiRegisterStudent {
  id: string
  admissionNo: string
  firstName: string
  lastName: string | null
  rollNo: number | null
}

export interface ApiRegisterMark {
  studentId: string
  status: MarkStatus
}

export interface ApiCorrection {
  id: string
  registerId: string
  at: string
  /** at as an IST clock time. */
  atTime: string
  by: ApiAttendanceActor
  reason: string
  changes: MarkChange[]
}

export interface ApiRegister extends ApiRegisterSummary {
  marks: ApiRegisterMark[]
  /** Oldest first. */
  correctionList: ApiCorrection[]
}

/** Approved leave covering the register's date (for the leave note on the row). */
export interface ApiRegisterLeave {
  studentId: string
  reason: string
  note: string | null
}

/**
 * GET /attendance/registers/open: everything a screen needs to mark (or show) one register: the roster, the
 * register if it was submitted, and where each student starts.
 */
export interface ApiOpenRegister {
  section: ApiRegisterSection
  date: string
  period: number | null
  /** The section's students on that date, in roll order. */
  roster: ApiRegisterStudent[]
  register: ApiRegister | null
  /** The day's morning register (for a period register), whose absences and leave carry over. */
  morning: { id: string; marks: ApiRegisterMark[] } | null
  leave: ApiRegisterLeave[]
  /** Where each student starts (prefillRegister), in roster order. */
  prefill: PrefillRow[]
}

export interface OpenRegisterQuery {
  sectionId: string
  date: string
  /** Omit for the morning register. */
  period?: number
}

/** POST /attendance/registers */
export interface SubmitRegisterBody {
  sectionId: string
  date: string
  period: number | null
  /** Every student on the roster, once. */
  marks: ApiRegisterMark[]
}

/** POST /attendance/registers/:id/corrections: the marks to change (unchanged ones may be left out). */
export interface CorrectRegisterBody {
  reason: string
  marks: ApiRegisterMark[]
}

/** GET /attendance/registers: registers in the caller's scope, newest first. */
export interface RegisterListQuery {
  /** From this date (inclusive). */
  from: string
  /** To this date (inclusive); defaults to `from`. */
  to?: string
  sectionId?: string
  page?: number
  limit?: number
}
