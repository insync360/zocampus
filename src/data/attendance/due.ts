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
export function todayRegisters({ schoolDay, ownSectionIds, fallbackSectionIds, periods, isMarked }: TodayRegistersInput): TodayRegister[] {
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
const order = (a: TodayRegister, b: TodayRegister) => (a.period ?? 0) - (b.period ?? 0) || a.sectionId.localeCompare(b.sectionId)

export function takeAttendanceTarget(registers: TodayRegister[], now: string): TakeAttendanceTarget {
  const sorted = [...registers].sort(order)
  const of = (s: RegisterState) => sorted.filter((r) => registerState(r, now) === s)
  const due = of('due')
  if (due.length === 1) return { kind: 'open', register: due[0]! }
  return { kind: 'choose', due, later: of('later'), marked: of('marked'), optional: of('optional') }
}

/** The mark screen for today's register (no date: MarkAttendance opens today). */
export const takeRegisterUrl = (r: Pick<TodayRegister, 'sectionId' | 'period'>) =>
  `/staff/attendance/mark/${r.sectionId}${r.period ? `?period=${r.period}` : ''}`
