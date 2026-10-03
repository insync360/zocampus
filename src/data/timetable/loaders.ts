// Loaders for the timetable screens (Prompt 12). Each screen calls one hook; it fetches through TanStack Query,
// writes the normalized records into the timetable cache (src/store/timetableCache.ts) and reports a Loader for
// <LoadGate>. In a mock session nothing is fetched and the loader is ready at once (the selectors read the store).
//
// The windows of substitutions are counted from the Monday of the timetable's "today": the demo's fixed day (10 Sep
// 2026) for the demo school, the real date for any other school (timetableTodayIso).
import { useQuery } from '@tanstack/react-query'
import { addDaysIso, MAX_RANGE_DAYS } from '@shared/timetable'
import { useSession } from '@/store/session'
import { useTimetableCache } from '@/store/timetableCache'
import { useDataSource } from '@/data/source'
import { fromQuery, READY, type Loader } from '@/data/loader'
import { StaleLoadError } from '@/data/people/loaders'
import { bridgeFor, DEMO_SCHOOL } from '@/data/people/bridge'
import { apiIdOf } from '@/data/people/read'
import { timetableApi, type Range, type TimetableApi } from './api'
import { bundleFrom, idMap, schoolBundleFrom, substitutionFrom } from './normalize'
import { freeKey, timetableTodayIso } from './read'

export const timetableKeys = {
  all: ['timetable'] as const,
  school: ['timetable', 'school'] as const,
  section: (apiId: string) => ['timetable', 'section', apiId] as const,
  mine: ['timetable', 'mine'] as const,
  day: (date: string) => ['timetable', 'day', date] as const,
  free: (date: string, period: number, subjectApiId: string) => ['timetable', 'free', date, period, subjectApiId] as const,
}

const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Monday of the current week (the demo's fixed week for the demo school). */
export function thisMonday(todayIso: string = timetableTodayIso()): string {
  const [y, m, d] = todayIso.split('-').map(Number) as [number, number, number]
  const date = new Date(y, m - 1, d)
  date.setDate(date.getDate() - ((date.getDay() || 7) - 1))
  return isoOf(date)
}

/** The console's window: this week and the next eight (the grid shows four; Substitutions picks dates ahead). */
export const consoleRange = (): Range => ({ from: thisMonday(), to: addDaysIso(thisMonday(), MAX_RANGE_DAYS) })
/** A teacher's or a section's window: this week and next. */
export const weekRange = (): Range => ({ from: thisMonday(), to: addDaysIso(thisMonday(), 13) })

function datesOf(range: Range): string[] {
  const out: string[] = []
  for (let d = range.from; d <= range.to; d = addDaysIso(d, 1)) out.push(d)
  return out
}

const subdomain = () => useSession.getState().school?.subdomain
const bridge = () => bridgeFor(subdomain())
const demo = () => subdomain() === DEMO_SCHOOL

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
export function loadCache() {
  const generation = useTimetableCache.getState().generation
  return () => {
    const state = useTimetableCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** The whole school's week, settings, subject teachers and substitutions (the console). */
export async function loadSchoolTimetable(api: TimetableApi = timetableApi, range: Range = consoleRange()): Promise<number> {
  const cache = loadCache()
  const r = await api.school(range)
  const m = idMap(r, bridge(), demo(), cache().appId)
  cache().ingestSchool(schoolBundleFrom(r, m), datesOf(range))
  return r.slots.length
}

/** One section's week (a parent's child's class; the print view). */
export async function loadSectionTimetable(sectionAppId: string, api: TimetableApi = timetableApi, range: Range = weekRange()): Promise<number> {
  const cache = loadCache()
  const apiId = sectionApiId(sectionAppId)
  if (!apiId) return 0
  const r = await api.section(apiId, range)
  const m = idMap({ sections: [r.section], subjects: r.subjects, teachers: r.teachers }, bridge(), demo(), cache().appId)
  cache().ingestSection(m.section(r.section.id), bundleFrom({ ...r, sections: [r.section] }, m))
  return r.slots.length
}

/** The signed-in teacher's week, and the cover she gives or gets this week and next. */
export async function loadMyTimetable(api: TimetableApi = timetableApi, range: Range = weekRange()): Promise<number> {
  const cache = loadCache()
  const r = await api.mine(range)
  const m = idMap(r, bridge(), demo(), cache().appId)
  const bundle = bundleFrom({ ...r, slots: [...r.slots, ...r.coverSlots] }, m)
  cache().ingestTeacher(m.staff(r.teacherId), bundle)
  return r.slots.length
}

/** One date's substitutions (Substitutions → a date outside the console's window). */
export async function loadDay(date: string, api: TimetableApi = timetableApi): Promise<number> {
  const cache = loadCache()
  const rows = await api.substitutions(date)
  const m = idMap({ sections: [], subjects: [], teachers: [] }, bridge(), demo(), cache().appId)
  cache().ingestDay(date, rows.map((s) => substitutionFrom(s, m)))
  return rows.length
}

/** Free teachers for a lesson on a date, as the API ranks them. */
export async function loadFreeTeachers(date: string, period: number, subjectAppId: string, api: TimetableApi = timetableApi): Promise<number> {
  const cache = loadCache()
  const subjectId = cache().apiId[subjectAppId] ?? subjectAppId
  const rows = await api.freeTeachers(date, period, subjectId)
  const appOf = (apiId: string) => cache().appId[apiId] ?? apiId
  cache().setFree(freeKey(date, period, subjectAppId), rows.map((r) => ({ ...r, teacherId: appOf(r.teacherId) })))
  return rows.length
}


/** A section's API id: from the timetable cache, else the people cache (the parent's child switcher loaded it). */
function sectionApiId(appId: string): string | undefined {
  return useTimetableCache.getState().apiId[appId] ?? apiIdOf(appId)
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** /admin/timetable: the whole school's week. */
export function useAdminTimetableLoader(): Loader {
  const source = useDataSource()
  const school = useQuery({ queryKey: timetableKeys.school, queryFn: () => loadSchoolTimetable(), enabled: source === 'api' })
  return source === 'api' ? fromQuery(school) : READY
}

/** A section's week (parent Learning → Timetable, the print view). */
export function useSectionTimetableLoader(sectionAppId: string | undefined): Loader {
  const source = useDataSource()
  const section = useQuery({
    queryKey: timetableKeys.section(sectionAppId ?? ''),
    queryFn: () => loadSectionTimetable(sectionAppId!),
    enabled: source === 'api' && Boolean(sectionAppId),
  })
  return source === 'api' && sectionAppId ? fromQuery(section) : READY
}

/** The signed-in teacher's week (Teacher Today, Me → Timetable). Only for teachers; other roles are ready at once. */
export function useMyTimetableLoader(): Loader {
  const source = useDataSource()
  const role = useSession((s) => s.serverRole)
  const enabled = source === 'api' && role === 'teacher'
  const mine = useQuery({ queryKey: timetableKeys.mine, queryFn: () => loadMyTimetable(), enabled })
  return enabled ? fromQuery(mine) : READY
}

/**
 * Substitutions: the chosen date's substitutions (when it is outside the console's window) and the free teachers for
 * the chosen lesson. Not a gate: the tab shows "Finding free teachers…" while they load.
 */
export function useSubstitutionDayLoader(date: string, lesson: { period: number; subjectId: string } | undefined): { freeLoading: boolean } {
  const source = useDataSource()
  const inWindow = useTimetableCache((s) => s.loaded.dates.includes(date))
  useQuery({ queryKey: timetableKeys.day(date), queryFn: () => loadDay(date), enabled: source === 'api' && !inWindow })
  const subjectApiId = useTimetableCache((s) => (lesson ? (s.apiId[lesson.subjectId] ?? lesson.subjectId) : ''))
  const hasFree = useTimetableCache((s) => (lesson ? Boolean(s.free[freeKey(date, lesson.period, lesson.subjectId)]) : true))
  const free = useQuery({
    queryKey: timetableKeys.free(date, lesson?.period ?? 0, subjectApiId),
    queryFn: () => loadFreeTeachers(date, lesson!.period, lesson!.subjectId),
    enabled: source === 'api' && Boolean(lesson),
  })
  return { freeLoading: source === 'api' && Boolean(lesson) && !hasFree && free.isFetching }
}
