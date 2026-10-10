// How the '@/mock' timetable selectors read the client cache in an API session (Prompt 12). The cache holds what the
// API owns (lessons, substitutions, subject teachers, settings, and the names on them); results are memoized on the
// cache's state, so selectors stay cheap.
import type { Section, Staff, Subject, Substitution, TimetableSettings, TimetableSlot } from '@/mock/types'
import { defaultTimetableSettings } from '@/mock/data/timetableConsole'
import { TODAY_ISO } from '@/mock/data/school'
import { useSession } from '@/store/session'
import { isApiSource } from '@/data/source'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { useTimetableCache, type FreeTeacherRow, type TimetableCacheState, type TimetableTeacherRef } from '@/store/timetableCache'

/** What the timetable selectors read: the mock store's timetable fields, or the cache's. */
export interface TimetableView {
  timetable: TimetableSlot[]
  substitutions: Substitution[]
  subjectTeachers: Record<string, Record<string, string>>
  timetableSettings: TimetableSettings
}

const cache = () => useTimetableCache.getState()

/**
 * The timetable's "today": the demo's fixed day (10 Sep 2026) for the demo school and a dev-switcher session; for a
 * real school the real date in India, so cover is assigned and sent for real days (the API refuses past dates).
 */
export function timetableTodayIso(now: Date = new Date()): string {
  if (!isApiSource() || useSession.getState().school?.subdomain === DEMO_SCHOOL) return TODAY_ISO
  // The server's clock (GET /me's `now`, kept as a skew), not a phone clock that may be off (Prompt 13).
  const skew = useSession.getState().serverSkewMs ?? 0
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(now.getTime() + skew))
}

let key: TimetableCacheState | null = null
let view: TimetableView = { timetable: [], substitutions: [], subjectTeachers: {}, timetableSettings: defaultTimetableSettings }

/** The cache as the selectors' view (a school with nothing saved builds on the default settings). */
export function cachedTimetableView(): TimetableView {
  const c = cache()
  if (c !== key) {
    view = {
      timetable: Object.values(c.slots),
      substitutions: Object.values(c.substitutions),
      subjectTeachers: c.subjectTeachers,
      timetableSettings: c.settings ?? defaultTimetableSettings,
    }
    key = c
  }
  return view
}

/** The school's bell schedule from the API (Prompt 27), or undefined until a timetable load has carried it. */
export const cachedBells = () => cache().bells ?? undefined

/** A real school before anything loaded: nothing at all (never the demo's timetable). */
export const EMPTY_TIMETABLE: TimetableView = { timetable: [], substitutions: [], subjectTeachers: {}, timetableSettings: defaultTimetableSettings }

/** Whether any timetable load has answered (the cache is then the answer, not the mock). */
export const timetableLoaded = () => {
  const { loaded } = cache()
  return loaded.school || loaded.sections.length > 0 || loaded.teachers.length > 0
}
/** Whether the whole school's week is loaded (the console). */
export const schoolTimetableLoaded = () => cache().loaded.school

export const cachedTimetableSection = (id: string): Section | undefined => cache().sections.find((s) => s.id === id)
export const cachedTimetableSections = (): Section[] => cache().sections
export const cachedTimetableSubject = (id: string): Subject | undefined => cache().subjects[id]
export const cachedTimetableSubjects = (): Subject[] => Object.values(cache().subjects).sort((a, b) => a.name.localeCompare(b.name))
export const cachedTimetableTeacher = (id: string): TimetableTeacherRef | undefined => cache().teachers[id]
/** The console's teachers, in the API's order (by name). */
export const cachedTimetableTeachers = (): TimetableTeacherRef[] =>
  cache()
    .teacherOrder.map((id) => cache().teachers[id])
    .filter((t): t is TimetableTeacherRef => Boolean(t))

export const freeKey = (date: string, period: number, subjectId: string) => `${date}|${period}|${subjectId}`
export const cachedFreeTeachers = (date: string, period: number, subjectId: string): FreeTeacherRow[] | undefined =>
  cache().free[freeKey(date, period, subjectId)]

/**
 * A teacher the timetable names, as a staff record with only what the timetable knows (name, designation, subjects).
 * For people the people cache doesn't hold (a teacher's own session can't list the staff).
 */
export function staffFromTimetable(ref: TimetableTeacherRef): Staff {
  return {
    id: ref.id,
    employeeId: ref.employeeId,
    name: ref.name,
    type: 'teaching',
    department: '',
    designation: ref.designation,
    joiningDate: '',
    subjectIds: ref.subjectIds,
    sectionIds: [],
    attendancePct: 0,
    leaveBalance: { CL: 0, SL: 0, EL: 0 },
    salary: { basic: 0, allowances: [], deductions: [] },
  }
}
