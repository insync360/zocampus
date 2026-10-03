// Timetable builder logic: the grid's shape, new cells, Auto-fill, Copy to section and Swap.
// Planners only work out the changes; screens write them with updateTimetable (the API checks clashes again). A teacher
// is never in two sections at once.
import {
  bellSchedule,
  getSection,
  getSectionSubjects,
  getSectionTimetable,
  getStaff,
  getSubjectTeacher,
  getTimetable,
  getTimetableClash,
  getTimetableSettings,
  ONCE_A_DAY_SUBJECTS,
  sectionLabel,
  subjectShort,
  SUBJECT_ROOMS,
  getTimetableToday,
  type TimetableSlot,
  type Weekday,
} from '@/mock'
import { parseISODate } from '@/lib/format'

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export interface CellRef {
  sectionId: string
  day: number
  period: number
}

export const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Monday of the week `offset` weeks from this one. */
export function weekStart(offset = 0): Date {
  // The demo's fixed week, or a real school's current week.
  const d = parseISODate(getTimetableToday())
  d.setDate(d.getDate() - ((d.getDay() || 7) - 1) + offset * 7)
  return d
}

/** The date of a weekday (1 = Monday) in the week starting `monday`. */
export function dateInWeek(monday: Date, day: number): Date {
  const d = new Date(monday)
  d.setDate(monday.getDate() + day - 1)
  return d
}

/** The builder's grid: working days and periods from Settings. */
export function gridShape() {
  const s = getTimetableSettings()
  return { days: [...s.workingDays].sort((a, b) => a - b), bells: s.bells.slice(0, s.periodsPerDay), lunchAfter: s.lunchAfter, lunch: s.lunch }
}

export const teacherName = (id?: string) => (id ? (getStaff(id)?.name ?? id) : '')
/** "Priya Sharma" → "Priya S." */
export function shortName(id?: string) {
  const [first, ...rest] = teacherName(id).split(' ')
  return rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first
}

export function roomFor(sectionId: string, subjectId: string) {
  return SUBJECT_ROOMS[subjectId] ?? getSection(sectionId)?.room ?? `Room ${sectionLabel(sectionId)}`
}

export function makeSlot(sectionId: string, day: number, period: number, subjectId: string, teacherId: string): TimetableSlot {
  const bell = getTimetableSettings().bells.find((b) => b.period === period) ?? bellSchedule.find((b) => b.period === period)
  return {
    id: `tt-${sectionId}-${day}-${period}`,
    sectionId,
    day: day as Weekday,
    period,
    startTime: bell?.startTime ?? '',
    endTime: bell?.endTime ?? '',
    subjectId,
    teacherId,
    room: roomFor(sectionId, subjectId),
  }
}

const busyKey = (teacherId: string, day: number, period: number) => `${teacherId}|${day}|${period}`
const allBusy = (exceptSectionId?: string) =>
  new Set(
    getTimetable()
      .filter((t) => t.sectionId !== exceptSectionId)
      .map((t) => busyKey(t.teacherId, t.day, t.period)),
  )

type FillMode = 'spread' | 'strict' | 'quota' | 'over'

/**
 * Fills the section's empty cells round-robin from its subject teachers, never booking a teacher who is busy in that
 * period in another section. Sweeps the whole week once per pass, so periods spread across days:
 *  1. spread: each subject up to its periods a week, at most once a day, never next to the same subject;
 *  2. strict: the same, up to twice a day (once for Hindi, Kannada, Computers, PE, Art, Library);
 *  3. quota: whatever planned periods are still left, anywhere a teacher is free;
 *  4. over (only when every subject has a teacher): a leftover gap goes to any subject whose teacher is free then.
 * Sections with subjects still missing a teacher only get their planned periods; the rest stay empty.
 */
export function planAutoFill(sectionId: string) {
  const { days, bells } = gridShape()
  const existing = getSectionTimetable(sectionId)
  const busy = allBusy()
  const plan = getSectionSubjects(sectionId)
  const subjects = plan.filter((s) => getSubjectTeacher(sectionId, s.subjectId))
  const modes: FillMode[] = subjects.length === plan.length ? ['spread', 'strict', 'quota', 'over'] : ['spread', 'strict', 'quota']
  const remaining = new Map(subjects.map((s) => [s.subjectId, s.perWeek - existing.filter((t) => t.subjectId === s.subjectId).length]))
  const at = new Map(existing.map((t) => [`${t.day}|${t.period}`, t.subjectId]))
  const cells = days.flatMap((day) => bells.map((b) => ({ day, period: b.period })))
  const onDay = (day: number, subjectId: string) => [...at].filter(([k, v]) => k.startsWith(`${day}|`) && v === subjectId).length
  const capFor = (mode: FillMode, subjectId: string) => (mode === 'spread' ? 1 : mode === 'quota' ? Infinity : ONCE_A_DAY_SUBJECTS.has(subjectId) ? 1 : 2)
  const filled: TimetableSlot[] = []
  let next = 0

  for (const mode of modes) {
    for (const { day, period } of cells) {
      if (at.has(`${day}|${period}`)) continue
      const beside = [at.get(`${day}|${period - 1}`), at.get(`${day}|${period + 1}`)]
      let pick = -1
      for (let k = 0; k < subjects.length && pick < 0; k++) {
        const i = (next + k) % subjects.length
        const { subjectId } = subjects[i]
        if (mode !== 'over' && (remaining.get(subjectId) ?? 0) <= 0) continue
        if (busy.has(busyKey(getSubjectTeacher(sectionId, subjectId)!, day, period))) continue
        if (onDay(day, subjectId) >= capFor(mode, subjectId)) continue
        if ((mode === 'spread' || mode === 'strict') && beside.includes(subjectId)) continue
        pick = i
      }
      if (pick < 0) continue
      const { subjectId } = subjects[pick]
      const teacherId = getSubjectTeacher(sectionId, subjectId)!
      filled.push(makeSlot(sectionId, day, period, subjectId, teacherId))
      busy.add(busyKey(teacherId, day, period))
      remaining.set(subjectId, (remaining.get(subjectId) ?? 0) - 1)
      at.set(`${day}|${period}`, subjectId)
      next = pick + 1
    }
  }
  const left: CellRef[] = cells.filter((c) => !at.has(`${c.day}|${c.period}`)).map((c) => ({ sectionId, ...c }))
  filled.sort((a, b) => a.day - b.day || a.period - b.period)
  return { filled, left, unmapped: plan.filter((s) => !getSubjectTeacher(sectionId, s.subjectId)).map((s) => s.subjectId) }
}

/** Copies a section's week onto another: the same subjects, taught by the target's own subject teachers. Busy teachers leave gaps. */
export function planCopy(fromId: string, toId: string) {
  const { days, bells } = gridShape()
  const periods = new Set(bells.map((b) => b.period))
  const source = getSectionTimetable(fromId).filter((t) => days.includes(t.day) && periods.has(t.period))
  const busy = allBusy(toId)
  const cells: TimetableSlot[] = []
  const left: CellRef[] = []
  for (const t of source) {
    const teacherId = getSubjectTeacher(toId, t.subjectId)
    if (!teacherId || busy.has(busyKey(teacherId, t.day, t.period))) {
      left.push({ sectionId: toId, day: t.day, period: t.period })
      continue
    }
    cells.push(makeSlot(toId, t.day, t.period, t.subjectId, teacherId))
    busy.add(busyKey(teacherId, t.day, t.period))
  }
  const clear = getSectionTimetable(toId).map((t) => ({ sectionId: toId, day: t.day, period: t.period }))
  return { cells, clear, left }
}

export interface SwapPlan {
  cells: TimetableSlot[]
  clear: CellRef[]
  summary: string
}

/**
 * Swap for a clash: the teacher comes to this cell, and the section they were teaching gets this cell's old subject with
 * its own subject teacher (if that teacher is free then). Otherwise that period is left empty.
 */
export function planSwap(cell: CellRef, subjectId: string, teacherId: string): SwapPlan | undefined {
  const clash = getTimetableClash(teacherId, cell.day, cell.period, cell.sectionId)
  if (!clash) return undefined
  const other = sectionLabel(clash.sectionId)
  const moving = `${teacherName(teacherId)} moves here from ${other}`
  const mine = makeSlot(cell.sectionId, cell.day, cell.period, subjectId, teacherId)
  const prev = getSectionTimetable(cell.sectionId).find((t) => t.day === cell.day && t.period === cell.period)
  if (prev) {
    const cover = getSubjectTeacher(clash.sectionId, prev.subjectId)
    const coverBusy = getTimetable().some((t) => t.teacherId === cover && t.day === cell.day && t.period === cell.period && t.sectionId !== cell.sectionId && t.sectionId !== clash.sectionId)
    if (cover && cover !== teacherId && !coverBusy) {
      return {
        cells: [mine, makeSlot(clash.sectionId, cell.day, cell.period, prev.subjectId, cover)],
        clear: [],
        summary: `${moving}; ${other} gets ${subjectShort(prev.subjectId)} with ${teacherName(cover)} instead.`,
      }
    }
  }
  return { cells: [mine], clear: [{ sectionId: clash.sectionId, day: cell.day, period: cell.period }], summary: `${moving}; ${other}'s period is left empty to fill.` }
}
