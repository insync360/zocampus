// "Take attendance" on /staff/attendance (teacher feedback, Dec 2026): which of today's registers the button opens.
// Pure rules over registers the screen has already gathered (today's periods from the timetable, the morning register of
// the teacher's own class, and whether each is marked), so they can be tested without the store.

/** One of today's registers for the teacher. No `period` = the morning register. */
export interface TodayRegister {
  sectionId: string
  period?: number
  /** "08:55": when the period starts. The morning register has none and is due from the start of the day. */
  startTime?: string
  subjectId?: string
  marked: boolean
}

export type RegisterState = 'due' | 'later' | 'marked'

/** Marked, due (started and not marked), or later today (not started yet). `now` is the school's clock, "HH:MM". */
export function registerState(r: TodayRegister, now: string): RegisterState {
  if (r.marked) return 'marked'
  return !r.startTime || r.startTime <= now ? 'due' : 'later'
}

export type TakeAttendanceTarget =
  /** Exactly one register is due: the button opens it. */
  | { kind: 'open'; register: TodayRegister }
  /** Anything else: the button lists today's registers by state, to pick one to mark or edit. */
  | { kind: 'choose'; due: TodayRegister[]; later: TodayRegister[]; marked: TodayRegister[] }

/** Morning register first, then by period. */
const order = (a: TodayRegister, b: TodayRegister) => (a.period ?? 0) - (b.period ?? 0) || a.sectionId.localeCompare(b.sectionId)

export function takeAttendanceTarget(registers: TodayRegister[], now: string): TakeAttendanceTarget {
  const sorted = [...registers].sort(order)
  const of = (s: RegisterState) => sorted.filter((r) => registerState(r, now) === s)
  const due = of('due')
  if (due.length === 1) return { kind: 'open', register: due[0]! }
  return { kind: 'choose', due, later: of('later'), marked: of('marked') }
}

/** The mark screen for today's register (no date: MarkAttendance opens today). */
export const takeRegisterUrl = (r: Pick<TodayRegister, 'sectionId' | 'period'>) =>
  `/staff/attendance/mark/${r.sectionId}${r.period ? `?period=${r.period}` : ''}`
