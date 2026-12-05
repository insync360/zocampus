// The timetable contract (Prompt 12; PRD ATT-7), shared by the app and the API: response and request shapes, the
// default settings, and the pure rules both sides run.
//
//   - Clashes: a teacher is never in two sections in the same period. The console checks as you edit; the API checks
//     again on every save (findClashes over the week the save would leave), and the database holds it too (a unique
//     index on teacher × day × period).
//   - Free teachers for a period: not away, not teaching then, not already covering then; same subject first, then
//     the lowest load (periods a week plus cover already taken that day), then by name.
//   - Settings: the builder's school day (periods, timings, lunch, working days).

/** 1 = Monday … 6 = Saturday (Sunday is never a school day). */
export type TimetableDay = 1 | 2 | 3 | 4 | 5 | 6
export const TIMETABLE_DAYS: readonly TimetableDay[] = [1, 2, 3, 4, 5, 6]
/** The most periods a day the builder offers. */
export const MAX_PERIODS = 12
/** How far ahead (and back) a substitutions read may reach, in days. */
export const MAX_RANGE_DAYS = 62

export interface Bell {
  period: number
  /** "08:30" */
  startTime: string
  endTime: string
}

export interface TimetableSettingsBody {
  periodsPerDay: number
  /** One entry per period, in order. */
  bells: Bell[]
  /** Lunch comes after this period. */
  lunchAfter: number
  lunch: { startTime: string; endTime: string }
  workingDays: TimetableDay[]
}

/** A school with no settings saved yet builds on these (the demo school's day: 8 periods, 8:30 to 3:30). */
export const DEFAULT_TIMETABLE_SETTINGS: TimetableSettingsBody = {
  periodsPerDay: 8,
  bells: [
    { period: 1, startTime: '08:30', endTime: '09:15' },
    { period: 2, startTime: '09:15', endTime: '10:00' },
    { period: 3, startTime: '10:00', endTime: '10:45' },
    { period: 4, startTime: '10:45', endTime: '11:30' },
    { period: 5, startTime: '12:10', endTime: '13:00' },
    { period: 6, startTime: '13:00', endTime: '13:50' },
    { period: 7, startTime: '13:50', endTime: '14:40' },
    { period: 8, startTime: '14:40', endTime: '15:30' },
  ],
  lunchAfter: 4,
  lunch: { startTime: '11:30', endTime: '12:10' },
  workingDays: [1, 2, 3, 4, 5, 6],
}

// ── Responses ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiTimetableSlot {
  id: string
  sectionId: string
  day: TimetableDay
  period: number
  subjectId: string
  teacherId: string
  room: string | null
  /** From the school's bell schedule ("" when the school has none for that period). */
  startTime: string
  endTime: string
}

export interface ApiSubstitution {
  id: string
  /** YYYY-MM-DD */
  date: string
  sectionId: string
  period: number
  subjectId: string
  absentTeacherId: string
  substituteId: string
  /** When it was assigned, as "HH:mm" in IST. */
  assignedAt: string
  /** "Notify teachers" has been sent for it. */
  notified: boolean
}

export interface ApiSubjectTeacher {
  sectionId: string
  subjectId: string
  teacherId: string
}

/** This year's sections, with the natural key the app uses to recognise them. */
export interface TimetableSection {
  id: string
  className: string
  sectionName: string
  room: string | null
  classTeacherId: string | null
}

export interface TimetableSubject {
  id: string
  name: string
  code: string
  shortName: string | null
}

/** A teacher named on the timetable (names only: no contact details). */
export interface TimetableTeacher {
  id: string
  employeeId: string
  name: string
  designation: string | null
  /** Subjects they teach here: their subject-teacher mappings and lessons. */
  subjectIds: string[]
}

/** GET /timetable: the whole school's week, for the console. */
export interface SchoolTimetable {
  settings: TimetableSettingsBody
  /** Whether the settings are the school's own (false: the defaults, nothing saved yet). */
  settingsSaved: boolean
  /** The school's bell schedule (every screen but the builder uses it). */
  bells: Bell[]
  sections: TimetableSection[]
  subjects: TimetableSubject[]
  /** Teaching staff who haven't left, by name. */
  teachers: TimetableTeacher[]
  slots: ApiTimetableSlot[]
  subjectTeachers: ApiSubjectTeacher[]
  /** Substitutions from `from` to `to`. */
  substitutions: ApiSubstitution[]
}

/** GET /timetable/sections/:id: one section's week (a parent sees their child's). */
export interface SectionTimetable {
  section: TimetableSection
  bells: Bell[]
  subjects: TimetableSubject[]
  /** The teachers on this section's week (names only). */
  teachers: TimetableTeacher[]
  slots: ApiTimetableSlot[]
  substitutions: ApiSubstitution[]
}

/** GET /timetable/teachers/:id: a teacher's week, and the cover they give or get from `from` to `to`. */
export interface TeacherTimetable {
  teacherId: string
  bells: Bell[]
  sections: TimetableSection[]
  subjects: TimetableSubject[]
  teachers: TimetableTeacher[]
  /** Their own lessons. */
  slots: ApiTimetableSlot[]
  /** The lessons they cover for someone else (other teachers' slots), so their day shows them. */
  coverSlots: ApiTimetableSlot[]
  /** Substitutions they take or that cover them. */
  substitutions: ApiSubstitution[]
}

export interface FreeTeacher {
  teacherId: string
  /** Periods a week, plus cover already taken that day. */
  load: number
  sameSubject: boolean
}

/** PUT /timetable/cells: the touched sections' lessons after the save. */
export interface CellsSaved {
  sectionIds: string[]
  slots: ApiTimetableSlot[]
}

/** POST /timetable/substitutions/notify */
export interface NotifyResult {
  /** Substitutions marked as sent. */
  periods: number
  /** Teachers told (one message each). */
  substitutes: number
}

// ── Requests ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CellRefBody {
  sectionId: string
  day: TimetableDay
  period: number
}

export interface CellBody extends CellRefBody {
  subjectId: string
  teacherId: string
  room?: string | null
}

/** PUT /timetable/cells: lessons to write (each replaces its cell) and cells to empty, in one save. */
export interface CellsBody {
  cells: CellBody[]
  clear: CellRefBody[]
}

export interface SubjectTeacherBody {
  sectionId: string
  subjectId: string
  /** null removes the mapping. */
  teacherId: string | null
}

export interface NewSubstitutionBody {
  date: string
  sectionId: string
  period: number
  substituteId: string
}

export interface NotifyBody {
  date: string
}

/** The details of a 409 timetable_clash. */
export interface ClashDetail {
  teacherId: string
  day: number
  period: number
  sectionIds: string[]
}

// ── Rules ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CellKey {
  sectionId: string
  day: number
  period: number
}

export interface Lesson extends CellKey {
  subjectId: string
  teacherId: string
  room?: string | null
}

const cellKey = (c: CellKey) => `${c.sectionId}|${c.day}|${c.period}`

/** The week after a save: listed cells are emptied, then each written lesson replaces whatever was in its cell. */
export function applyCellChanges<T extends Lesson>(
  week: readonly T[],
  change: { cells: readonly T[]; clear: readonly CellKey[] },
): T[] {
  const drop = new Set([...change.clear, ...change.cells].map(cellKey))
  return [...week.filter((l) => !drop.has(cellKey(l))), ...change.cells]
}

/** Cells written more than once in one save. */
export function duplicateCells(cells: readonly CellKey[]): CellKey[] {
  const seen = new Set<string>()
  const out: CellKey[] = []
  for (const c of cells) {
    const k = cellKey(c)
    if (seen.has(k) && !out.some((o) => cellKey(o) === k))
      out.push({ sectionId: c.sectionId, day: c.day, period: c.period })
    seen.add(k)
  }
  return out
}

export interface Clash {
  teacherId: string
  day: number
  period: number
  sectionIds: string[]
}

/**
 * Teachers who are in two or more sections in the same day and period. With `touched`, only clashes that involve one
 * of those cells (what a save changed), so an old problem elsewhere doesn't block an unrelated edit.
 */
export function findClashes(week: readonly Lesson[], touched?: readonly CellKey[]): Clash[] {
  const byTeacherPeriod = new Map<string, Lesson[]>()
  for (const l of week) {
    const k = `${l.teacherId}|${l.day}|${l.period}`
    byTeacherPeriod.set(k, [...(byTeacherPeriod.get(k) ?? []), l])
  }
  const touchedKeys = touched ? new Set(touched.map(cellKey)) : null
  const clashes: Clash[] = []
  for (const lessons of byTeacherPeriod.values()) {
    const sectionIds = [...new Set(lessons.map((l) => l.sectionId))].sort()
    if (sectionIds.length < 2) continue
    if (touchedKeys && !lessons.some((l) => touchedKeys.has(cellKey(l)))) continue
    const first = lessons[0]!
    clashes.push({ teacherId: first.teacherId, day: first.day, period: first.period, sectionIds })
  }
  return clashes.sort((a, b) => a.day - b.day || a.period - b.period || a.teacherId.localeCompare(b.teacherId))
}

export interface DaySubstitution {
  sectionId: string
  period: number
  absentTeacherId: string
  substituteId: string
}

export interface FreeTeachersInput {
  teachers: readonly { id: string; name: string }[]
  /** The school's week. */
  week: readonly Lesson[]
  subjectTeachers: readonly ApiSubjectTeacher[]
  /** The date's substitutions. */
  substitutions: readonly DaySubstitution[]
  day: number
  period: number
  subjectId: string
  /** Teachers known to be away that day (leave, absence) besides those being covered. */
  away?: readonly string[]
}

/** Teachers free in a period on a date: same subject first, then the lowest load, then by name. */
export function freeTeachers(input: FreeTeachersInput): FreeTeacher[] {
  const away = new Set([...(input.away ?? []), ...input.substitutions.map((s) => s.absentTeacherId)])
  const busy = new Set(
    input.week.filter((l) => l.day === input.day && l.period === input.period).map((l) => l.teacherId),
  )
  for (const s of input.substitutions) if (s.period === input.period) busy.add(s.substituteId)
  const teaches = new Set<string>()
  for (const l of input.week) if (l.subjectId === input.subjectId) teaches.add(l.teacherId)
  for (const m of input.subjectTeachers) if (m.subjectId === input.subjectId) teaches.add(m.teacherId)
  const weekly = new Map<string, number>()
  for (const l of input.week) weekly.set(l.teacherId, (weekly.get(l.teacherId) ?? 0) + 1)
  const cover = new Map<string, number>()
  for (const s of input.substitutions) cover.set(s.substituteId, (cover.get(s.substituteId) ?? 0) + 1)
  return input.teachers
    .filter((t) => !away.has(t.id) && !busy.has(t.id))
    .map((t) => ({
      teacherId: t.id,
      name: t.name,
      load: (weekly.get(t.id) ?? 0) + (cover.get(t.id) ?? 0),
      sameSubject: teaches.has(t.id),
    }))
    .sort((a, b) => Number(b.sameSubject) - Number(a.sameSubject) || a.load - b.load || a.name.localeCompare(b.name))
    .map(({ teacherId, load, sameSubject }) => ({ teacherId, load, sameSubject }))
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

/** What is wrong with the builder's settings, in words (empty when they can be saved). */
export function settingsProblems(s: TimetableSettingsBody): string[] {
  const problems: string[] = []
  const n = s.periodsPerDay
  // At least two: lunch comes after one of them.
  if (!Number.isInteger(n) || n < 2 || n > MAX_PERIODS)
    problems.push(`Choose between 2 and ${MAX_PERIODS} periods a day.`)
  if (s.bells.length !== n || s.bells.some((b, i) => b.period !== i + 1))
    problems.push(`There must be one timing for each of the ${n} periods.`)
  if (!Number.isInteger(s.lunchAfter) || s.lunchAfter < 1 || s.lunchAfter >= n)
    problems.push(`Lunch must come after one of periods 1 to ${n - 1}.`)
  const times = [...s.bells.flatMap((b) => [b.startTime, b.endTime]), s.lunch.startTime, s.lunch.endTime]
  if (times.some((t) => !HHMM.test(t))) problems.push('Times must be written as HH:MM.')
  if (problems.length) return problems
  s.bells.forEach((b, i) => {
    if (b.endTime <= b.startTime) problems.push(`Period ${b.period} ends before it starts.`)
    const prev = s.bells[i - 1]
    if (prev) {
      const afterLunch = prev.period === s.lunchAfter
      const prevEnd = afterLunch ? s.lunch.endTime : prev.endTime
      if (b.startTime < prevEnd)
        problems.push(`Period ${b.period} starts before ${afterLunch ? 'lunch' : `period ${prev.period}`} ends.`)
    }
  })
  const beforeLunch = s.bells.find((b) => b.period === s.lunchAfter)
  if (s.lunch.endTime <= s.lunch.startTime) problems.push('Lunch ends before it starts.')
  else if (beforeLunch && s.lunch.startTime < beforeLunch.endTime)
    problems.push(`Lunch starts before period ${beforeLunch.period} ends.`)
  if (!s.workingDays.length) problems.push('Choose at least one working day.')
  else if (new Set(s.workingDays).size !== s.workingDays.length) problems.push('Each working day can be listed once.')
  else if (s.workingDays.some((d) => !TIMETABLE_DAYS.includes(d))) problems.push('Working days are Monday to Saturday.')
  return problems
}

/** "2026-09-10" → 4 (Thursday); 0 for Sunday. Calendar arithmetic only, no time zone. */
export function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** Whether a string is a real calendar date written YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** Days from `from` to `to` (to − from), for YYYY-MM-DD dates. */
export function daysBetween(from: string, to: string): number {
  const at = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((at(to) - at(from)) / 86_400_000)
}

/** YYYY-MM-DD plus `days`. */
export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** Monday of the week that holds `iso` (a Sunday belongs to the week before it, as the timetable's days run Monday to Saturday). */
export function mondayOf(iso: string): string {
  return addDaysIso(iso, -((weekdayOf(iso) || 7) - 1))
}

/** The window a section's or a teacher's timetable is read for: this week and the next (Monday plus 13 days). */
export function weekRange(todayIso: string): { from: string; to: string } {
  const from = mondayOf(todayIso)
  return { from, to: addDaysIso(from, 13) }
}

/** The period in progress at `time` ("HH:mm", IST) under the school's bells, or null between periods and outside the day. */
export function periodAt(bells: readonly Bell[], time: string): number | null {
  return bells.find((b) => b.startTime <= time && time < b.endTime)?.period ?? null
}
