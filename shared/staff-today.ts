// Staff Today's pure rules, shared by the web and the native app (moved from the web's src/data/attendance/due.ts and
// staff-month.ts in native app Phase 2, lane T1):
//   - which of today's registers are due ("Take attendance"),
//   - the periods a teacher teaches on a date (her own week, the cover she gives, less what someone covers for her),
//   - a staff member's month at a glance (the non-teaching staff's Today).
// Pure over data the screen has already gathered, so they are tested without React or the API.
import type { ApiSubstitution, ApiTimetableSlot } from './timetable'
import { weekdayOf } from './timetable'

// ── Today's registers ────────────────────────────────────────────────────────────────────────────────────────────

/** One of today's registers for the teacher. No `period` = the morning register. */
export interface TodayRegister {
  sectionId: string
  period?: number
  /** "08:55": when the period starts. The morning register has none and is due from the start of the day. */
  startTime?: string
  subjectId?: string
  marked: boolean
  /** Not a school day (a Sunday or a holiday): listed to open or edit, never due. */
  offDay?: boolean
}

export type RegisterState = 'due' | 'later' | 'marked' | 'optional'

/**
 * Marked, due (started and not marked), later today (not started yet), or optional (a register on a day the school is
 * closed: there to open, never counted as due). `now` is the school's clock, "HH:MM".
 */
export function registerState(r: TodayRegister, now: string): RegisterState {
  if (r.marked) return 'marked'
  if (r.offDay) return 'optional'
  return !r.startTime || r.startTime <= now ? 'due' : 'later'
}

export interface TodayRegistersInput {
  /** False on a Sunday or a holiday. */
  schoolDay: boolean
  /** The sections she is class teacher of (whose morning register she marks). */
  ownSectionIds: string[]
  /** Her classes, for when she has no own class. */
  fallbackSectionIds: string[]
  /** Today's periods from the timetable (the timetable doesn't know about holidays). */
  periods: Omit<TodayRegister, 'marked' | 'offDay'>[]
  isMarked: (sectionId: string, period?: number) => boolean
}

/**
 * Today's registers for the teacher: on a school day, her own class's morning register and each period she teaches.
 * On a Sunday or a holiday nothing is due: the periods are dropped and her classes' morning registers are listed to
 * open or edit. On a school day with nothing on the timetable, her classes' morning registers (due).
 */
export function todayRegisters({
  schoolDay,
  ownSectionIds,
  fallbackSectionIds,
  periods,
  isMarked,
}: TodayRegistersInput): TodayRegister[] {
  const fallback = ownSectionIds.length ? ownSectionIds : fallbackSectionIds
  if (!schoolDay) return fallback.map((sectionId) => ({ sectionId, marked: isMarked(sectionId), offDay: true }))
  const registers: TodayRegister[] = [
    ...ownSectionIds.map((sectionId) => ({ sectionId, marked: isMarked(sectionId) })),
    ...periods.map((p) => ({ ...p, marked: isMarked(p.sectionId, p.period) })),
  ]
  return registers.length ? registers : fallback.map((sectionId) => ({ sectionId, marked: isMarked(sectionId) }))
}

export type TakeAttendanceTarget =
  /** Exactly one register is due: the button opens it. */
  | { kind: 'open'; register: TodayRegister }
  /** Anything else: the button lists today's registers by state, to pick one to mark or edit. */
  | { kind: 'choose'; due: TodayRegister[]; later: TodayRegister[]; marked: TodayRegister[]; optional: TodayRegister[] }

/** Morning register first, then by period. */
const order = (a: TodayRegister, b: TodayRegister) =>
  (a.period ?? 0) - (b.period ?? 0) || a.sectionId.localeCompare(b.sectionId)

export function takeAttendanceTarget(registers: TodayRegister[], now: string): TakeAttendanceTarget {
  const sorted = [...registers].sort(order)
  const of = (s: RegisterState) => sorted.filter((r) => registerState(r, now) === s)
  const due = of('due')
  if (due.length === 1) return { kind: 'open', register: due[0]! }
  return { kind: 'choose', due, later: of('later'), marked: of('marked'), optional: of('optional') }
}

// ── A teacher's periods on a date ────────────────────────────────────────────────────────────────────────────────

export interface TeacherPeriod {
  sectionId: string
  period: number
  subjectId: string
  room: string | null
  startTime: string
  endTime: string
  /** A period she covers for an absent colleague: their staff id ("Sub for …"). */
  subFor?: string
}

/**
 * Her periods on `date` (YYYY-MM-DD) from GET /timetable/me: her own lessons on that weekday, less the ones a
 * substitute takes that day, plus the cover she gives that day. In period order; none on a Sunday.
 */
export function teacherPeriodsOn(
  week: {
    teacherId: string
    slots: readonly ApiTimetableSlot[]
    coverSlots: readonly ApiTimetableSlot[]
    substitutions: readonly ApiSubstitution[]
  },
  date: string,
): TeacherPeriod[] {
  const day = weekdayOf(date)
  if (day === 0) return []
  const today = week.substitutions.filter((s) => s.date === date)
  const coveredForHer = (slot: ApiTimetableSlot) =>
    today.some(
      (s) =>
        s.absentTeacherId === week.teacherId &&
        s.substituteId !== week.teacherId &&
        s.sectionId === slot.sectionId &&
        s.period === slot.period,
    )
  const of = (slot: ApiTimetableSlot, subFor?: string): TeacherPeriod => ({
    sectionId: slot.sectionId,
    period: slot.period,
    subjectId: slot.subjectId,
    room: slot.room,
    startTime: slot.startTime,
    endTime: slot.endTime,
    ...(subFor ? { subFor } : {}),
  })
  const own = week.slots.filter((s) => s.day === day && !coveredForHer(s)).map((s) => of(s))
  const cover = today
    .filter((s) => s.substituteId === week.teacherId)
    .flatMap((s) => {
      const slot = week.coverSlots.find((c) => c.day === day && c.sectionId === s.sectionId && c.period === s.period)
      return slot ? [of(slot, s.absentTeacherId)] : []
    })
  return [...own, ...cover].sort((a, b) => a.period - b.period || a.sectionId.localeCompare(b.sectionId))
}

// ── A staff member's month ───────────────────────────────────────────────────────────────────────────────────────

export interface StaffMonthSummary {
  /** Working days with a record this month. */
  days: number
  present: number
  late: number
  leave: number
  absent: number
}

/**
 * Days recorded in `month` ("YYYY-MM") and how many were present, late, on leave or absent. Holidays are not working
 * days, so they are left out; a half day counts as half a day present. Records from other months are ignored.
 */
export function staffMonthSummary(
  records: readonly { date: string; status: string }[],
  month: string,
): StaffMonthSummary {
  const summary: StaffMonthSummary = { days: 0, present: 0, late: 0, leave: 0, absent: 0 }
  for (const r of records) {
    if (!r.date.startsWith(`${month}-`) || r.status === 'holiday') continue
    summary.days += 1
    if (r.status === 'present') summary.present += 1
    else if (r.status === 'halfday') summary.present += 0.5
    else if (r.status === 'late') summary.late += 1
    else if (r.status === 'leave') summary.leave += 1
    else if (r.status === 'absent') summary.absent += 1
  }
  return summary
}
