// Attendance for the office and the parents, student leave and staff check-ins (Prompt 14; PRD ATT-4, ATT-5, ATT-6):
// the contract between the app and the API, and the pure rules both sides use. The registers themselves are
// shared/attendance.ts (Prompt 13).
//
// Ids in requests and responses are the API's ids. Dates are YYYY-MM-DD (IST days); `…At` fields are instants (ISO)
// and `…Time` / `markedAt` fields the same instants as IST clock times ("08:55"), which is what the screens show.
import type { StatusKey } from './types/status'
import type {
  ApiAttendanceActor,
  ApiCorrection,
  ApiRegisterSection,
  ApiRegisterStudent,
  ApiRegisterSummary,
  MarkStatus,
} from './attendance'

// ── The daily view (ATT-5) ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A student's day is the latest register of that day: the highest period's, else the morning register's. So a student
 * marked absent in period 6 is absent for the day, whatever the morning said (the parent sees the absence).
 */
export function latestOfDay<T extends { period: number | null }>(marks: readonly T[]): T | undefined {
  let latest: T | undefined
  for (const m of marks) {
    if (!latest || (m.period ?? 0) >= (latest.period ?? 0)) latest = m
  }
  return latest
}

/**
 * Attendance as a whole percentage: present and late count a day, a half day half, absent and leave nothing. Null when
 * there are no days (the screens show "—").
 */
export function attendancePercent(statuses: Iterable<MarkStatus>): number | null {
  let days = 0
  let score = 0
  for (const s of statuses) {
    days += 1
    score += s === 'present' || s === 'late' ? 1 : s === 'halfday' ? 0.5 : 0
  }
  return days ? Math.round((score / days) * 100) : null
}

/** One school day of a student: the latest register's mark. */
export interface ApiStudentDay {
  date: string
  /** The register the day comes from (null: the morning register). */
  period: number | null
  status: MarkStatus
  /** When that register was submitted, IST clock time. */
  markedAt: string
  markedBy: ApiAttendanceActor
}

/** GET /attendance/students/:id/days?from=&to= */
export interface ApiStudentDays {
  student: ApiRegisterStudent
  from: string
  to: string
  /** Oldest first, one per day that has a register. */
  days: ApiStudentDay[]
}

/** GET /attendance/sections/:id/month?month=YYYY-MM: the monthly register (students × days). */
export interface ApiSectionMonth {
  section: ApiRegisterSection
  month: string
  /** Everyone on the section's roster at any time that month, in roll order. */
  roster: ApiRegisterStudent[]
  /** Each student's day in this section's registers (the latest register of the day). */
  days: { studentId: string; date: string; period: number | null; status: MarkStatus }[]
  /** Approved leave overlapping the month (an absence it covers shows as leave). */
  leave: ApiLeaveRequest[]
}

// ── The console's Today (ATT-4) ───────────────────────────────────────────────────────────────────────────────────

/** A section on ZoCampus without students yet: the morning head count from the paper register. */
export interface ApiHeadcount {
  id: string
  sectionId: string
  date: string
  present: number
  total: number
  recordedAt: string
  /** recordedAt as an IST clock time. */
  markedAt: string
  recordedBy: ApiAttendanceActor
}

/** PUT /attendance/headcounts: records (or re-counts) a section's head count for a day. */
export interface RecordHeadcountBody {
  sectionId: string
  date: string
  present: number
  total: number
}

/** The largest class a head count takes. */
export const MAX_HEADCOUNT = 500

/** One section on a day: its morning register, or its head count when its students aren't on ZoCampus. */
export interface ApiSectionDay {
  section: ApiRegisterSection
  classTeacher: ApiAttendanceActor | null
  /** Students on the section's roster that day. */
  enrolled: number
  morning: ApiRegisterSummary | null
  headcount: ApiHeadcount | null
  /** A section on paper: the class size at its latest head count up to that day (the next count's default). */
  lastHeadcountTotal: number | null
}

export interface ApiAbsentee {
  student: ApiRegisterStudent
  sectionId: string
  /** The register that made the day absent (null: the morning register). */
  period: number | null
}

/** GET /attendance/overview?date= */
export interface ApiAttendanceOverview {
  date: string
  /** This year's sections, in class order. */
  sections: ApiSectionDay[]
  /** Students absent that day in the daily view, in section and roll order. */
  absentees: ApiAbsentee[]
}

/** A section counts as marked for the day once its morning register or its head count is in. */
export function isSectionMarked(day: Pick<ApiSectionDay, 'morning' | 'headcount'>): boolean {
  return day.morning !== null || day.headcount !== null
}

/** "Sections marked": the dashboard's and the Today tab's count, from the same rule. */
export function sectionsMarked(days: readonly Pick<ApiSectionDay, 'morning' | 'headcount'>[]): {
  marked: number
  total: number
} {
  return { marked: days.filter(isSectionMarked).length, total: days.length }
}

/** GET /attendance/corrections: one correction with where it was made and the students it changed. */
export interface ApiCorrectionEntry extends ApiCorrection {
  section: ApiRegisterSection
  /** The register's date and period. */
  date: string
  period: number | null
  /** The students in `changes`. */
  students: ApiRegisterStudent[]
}

// ── What a parent's calendar shows (moved here from the web's AttendanceCalendar and office-loaders) ───────────────

/** The academic year's first day (1 April) for a date. */
export function yearStartOf(date: string): string {
  const year = Number(date.slice(0, 4))
  return `${Number(date.slice(5, 7)) >= 4 ? year : year - 1}-04-01`
}

/** The status band of an attendance percentage: 90 and over is good, 75 up to 90 needs attention, under 75 is bad. */
export function attendanceBand(pct: number): 'good' | 'warn' | 'bad' {
  if (pct >= 90) return 'good'
  if (pct >= 75) return 'warn'
  return 'bad'
}

/** What a calendar day is: a register status, or a holiday (no register). */
export type DayKind = MarkStatus | 'holiday'

/** Which colour a day's dot takes. `leave` is the Students module's blue; `halfday` a half-filled green dot. */
export type DayDot = 'good' | 'bad' | 'warn' | 'leave' | 'halfday' | 'holiday'

/** A day's pill colour and dot colour: status colours, blue for approved leave, grey for holidays. */
export const DAY_META: Record<DayKind, { pill: StatusKey; dot: DayDot }> = {
  present: { pill: 'good', dot: 'good' },
  absent: { pill: 'bad', dot: 'bad' },
  late: { pill: 'warn', dot: 'warn' },
  leave: { pill: 'neutral', dot: 'leave' },
  halfday: { pill: 'warn', dot: 'halfday' },
  holiday: { pill: 'neutral', dot: 'holiday' },
}

/** The request (not declined) that covers a date, if any. */
export function leaveCoveringDay<T extends { from: string; to: string; status: string }>(
  leaves: readonly T[],
  date: string,
): T | undefined {
  return leaves.find((l) => l.status !== 'declined' && leaveCovers(l, date))
}

/** An absence covered by an approved request shows as approved leave; every other day is its register status. */
export function dayKindOf(status: MarkStatus, leave?: { status: string }): DayKind {
  if ((status === 'absent' || status === 'leave') && leave?.status === 'approved') return 'leave'
  return status
}

// ── Student leave (ATT-5) ─────────────────────────────────────────────────────────────────────────────────────────

export const LEAVE_STATUSES = ['pending', 'approved', 'declined'] as const
export type LeaveStatus = (typeof LEAVE_STATUSES)[number]

export const LEAVE_REASON_MAX = 60
export const LEAVE_NOTE_MAX = 500
/** The longest request: from and to at most 31 days apart. */
export const LEAVE_MAX_SPAN_DAYS = 31
/** How far back a parent may explain an absence, and how far ahead apply. */
export const LEAVE_PAST_DAYS = 60
export const LEAVE_FUTURE_DAYS = 90

export interface ApiLeaveStudent extends ApiRegisterStudent {
  /** The student's section this year (null: not enrolled). */
  sectionId: string | null
}

export interface ApiLeaveRequest {
  id: string
  student: ApiLeaveStudent
  from: string
  to: string
  reason: string
  note: string | null
  status: LeaveStatus
  appliedAt: string
  /** appliedAt as an IST date. */
  appliedOn: string
  /** The guardian who applied (null id: someone without a guardian record here). */
  appliedBy: { guardianId: string | null; name: string }
  decidedAt: string | null
  decidedBy: ApiAttendanceActor | null
}

/** POST /attendance/leave */
export interface ApplyLeaveBody {
  studentId: string
  from: string
  to: string
  reason: string
  note?: string | null
}

/** POST /attendance/leave/:id/decision */
export interface DecideLeaveBody {
  decision: 'approved' | 'declined'
}

/** GET /attendance/leave: requests in the caller's scope, newest first. */
export interface LeaveListQuery {
  studentId?: string
  status?: LeaveStatus
  page?: number
  limit?: number
}

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000

/** Days from `from` to `to` (0: the same day). */
export function daysBetween(from: string, to: string): number {
  return Math.round(dayNumber(to) - dayNumber(from))
}

/** Whether a request covers a date (any status; callers filter by status). */
export function leaveCovers(leave: { from: string; to: string }, date: string): boolean {
  return leave.from <= date && date <= leave.to
}

/** Whether two date ranges share a day. */
export function rangesOverlap(a: { from: string; to: string }, b: { from: string; to: string }): boolean {
  return a.from <= b.to && b.from <= a.to
}

/** Which rule a leave request's dates break on `today` (the screens translate it), or null. */
export type LeaveDatesProblemKind = 'order' | 'span' | 'past' | 'future'

export function leaveDatesProblemKind(
  range: { from: string; to: string },
  today: string,
): LeaveDatesProblemKind | null {
  if (range.to < range.from) return 'order'
  if (daysBetween(range.from, range.to) > LEAVE_MAX_SPAN_DAYS) return 'span'
  if (daysBetween(range.from, today) > LEAVE_PAST_DAYS) return 'past'
  if (daysBetween(today, range.to) > LEAVE_FUTURE_DAYS) return 'future'
  return null
}

/** Why a leave request's dates can't be accepted on `today`, or null. */
export function leaveDatesProblem(range: { from: string; to: string }, today: string): string | null {
  switch (leaveDatesProblemKind(range, today)) {
    case 'order':
      return 'The last day is before the first.'
    case 'span':
      return `Apply for at most ${LEAVE_MAX_SPAN_DAYS + 1} days at a time.`
    case 'past':
      return `Leave can be explained up to ${LEAVE_PAST_DAYS} days back.`
    case 'future':
      return `Leave can be applied up to ${LEAVE_FUTURE_DAYS} days ahead.`
    case null:
      return null
  }
}

// ── Staff check-in and out (ATT-6) ────────────────────────────────────────────────────────────────────────────────

export const STAFF_DAY_STATUSES = ['present', 'late', 'halfday', 'absent', 'leave'] as const
export type StaffDayStatus = (typeof STAFF_DAY_STATUSES)[number]
/** app: the person's own check-in; device: a biometric device; manual: the office, with a reason. */
export const STAFF_DAY_SOURCES = ['app', 'device', 'manual'] as const
export type StaffDaySource = (typeof STAFF_DAY_SOURCES)[number]

/** A check-in after the school day starts (the first bell, else this) is late. */
export const DEFAULT_DAY_START = '08:30'
export const STAFF_REASON_MAX = 200

/** Present or late, for a check-in at `time` ("08:21") when the day starts at `dayStart`. */
export function checkInStatus(time: string, dayStart: string = DEFAULT_DAY_START): 'present' | 'late' {
  return time > dayStart ? 'late' : 'present'
}

/** Statuses with check-in times (someone who was away has none). */
export function statusHasTimes(status: StaffDayStatus): boolean {
  return status !== 'absent' && status !== 'leave'
}

export interface ApiStaffDay {
  staffId: string
  /** For the app's demo bridge (staff are matched by employee id). */
  employeeId: string
  date: string
  status: StaffDayStatus
  /** "08:21", IST */
  checkIn: string | null
  checkOut: string | null
  source: StaffDaySource
  /** A manual entry's reason. */
  reason: string | null
  /** Who recorded a manual entry (name as it was). */
  recordedByName: string | null
  /** When the row was last written, IST clock time. */
  recordedAtTime: string
}

/** POST /attendance/staff-days/me/check-in and /check-out: the day the person is checking in on (today). */
export interface CheckInBody {
  date: string
}

/** PUT /attendance/staff-days/:staffId/:date: the office's manual entry. */
export interface StaffDayEntryBody {
  status: StaffDayStatus
  checkIn?: string | null
  checkOut?: string | null
  reason: string
}

/** Why a staff day can't be recorded as given, or null (times as "HH:MM"). */
export function staffDayProblem(entry: {
  status: StaffDayStatus
  checkIn?: string | null
  checkOut?: string | null
}): string | null {
  if (!statusHasTimes(entry.status)) {
    return entry.checkIn || entry.checkOut ? 'Someone absent or on leave has no check-in time.' : null
  }
  if (!entry.checkIn) return 'Enter the check-in time.'
  if (entry.checkOut && entry.checkOut < entry.checkIn) return 'Check-out must be after check-in.'
  return null
}
