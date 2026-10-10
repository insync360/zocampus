// Loaders for Prompt 14's screens: the console's attendance (Today, Monthly register, Corrections, Staff), the print
// register, the dashboard's registers, the parent's Home tile and calendar, the teacher's leave requests, and staff
// check-ins. Each screen calls one hook; it fetches through TanStack Query, writes the normalized records into the
// cache (src/store/attendanceOfficeCache.ts) and reports a Loader for <LoadGate>. In a mock session nothing is fetched
// and the loader is ready at once (the selectors read the mock store).
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { attendancePercent } from '@shared/attendance-office'
import { ApiError } from '@/lib/api'
import { useAttendanceCache } from '@/store/attendanceCache'
import { useAttendanceOfficeCache } from '@/store/attendanceOfficeCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useDashboardsCache } from '@/store/dashboardsCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { bridgeFor } from '@/data/people/bridge'
import { loadRoster, loadStaff, peopleKeys, StaleLoadError } from '@/data/people/loaders'
import { apiIdOf, cachedScopedSectionIds } from '@/data/people/read'
import { attendanceKeys, loadOpenRegister, loadRegistersOn } from './loaders'
import { officeApi, type OfficeApi } from './office-api'
import { correctionRowsFrom, dayFrom, leaveFrom, monthFrom, overviewFrom, staffDayFrom } from './office-normalize'
import { attendanceToday } from './today'

export const officeKeys = {
  overview: (date: string) => ['attendance', 'office', 'overview', date] as const,
  month: (sectionId: string, month: string) => ['attendance', 'office', 'month', sectionId, month] as const,
  days: (studentId: string, from: string, to: string) => ['attendance', 'office', 'days', studentId, from, to] as const,
  leave: (scope: string) => ['attendance', 'office', 'leave', scope] as const,
  corrections: (from: string, to: string) => ['attendance', 'office', 'corrections', from, to] as const,
  staffDays: (from: string, to: string, staffId = '') => ['attendance', 'office', 'staff-days', from, to, staffId] as const,
  myStaffDays: (from: string, to: string) => ['attendance', 'office', 'staff-days', 'me', from, to] as const,
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
function officeLoadCache() {
  const generation = useAttendanceOfficeCache.getState().generation
  return () => {
    const state = useAttendanceOfficeCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

/** The academic year's first day (1 April) for a date. */
export function yearStartOf(date: string): string {
  const year = Number(date.slice(0, 4))
  return `${Number(date.slice(5, 7)) >= 4 ? year : year - 1}-04-01`
}

/** A section's API id: from the console's Today, the registers seen, or the caller's sections (people). */
export function officeSectionApiId(sectionId: string): string | undefined {
  return useAttendanceOfficeCache.getState().ids.section[sectionId] ?? useAttendanceCache.getState().ids.section[sectionId] ?? apiIdOf(sectionId)
}

/** A student's API id: from the people cache (the parent's children, a teacher's class), or the registers seen. */
export function officeStudentApiId(studentId: string): string | undefined {
  return apiIdOf(studentId) ?? useAttendanceOfficeCache.getState().ids.student[studentId] ?? useAttendanceCache.getState().ids.student[studentId]
}

/** A staff member's API id: from the people cache, or the staff days seen. */
export function officeStaffApiId(staffId: string): string | undefined {
  return apiIdOf(staffId) ?? useAttendanceOfficeCache.getState().ids.staff[staffId]
}

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The console's Today for a date: every section's morning register or head count, and who is absent. A refusal (a
 * role that may not read the whole school) loads as null, so the screens show nothing rather than the demo's.
 */
export async function loadOverview(date: string, api: OfficeApi = officeApi): Promise<boolean> {
  const cache = officeLoadCache()
  try {
    const { overview, sectionIds, studentIds } = overviewFrom(await api.overview(date), bridge())
    cache().mapIds({ section: sectionIds, student: studentIds })
    // The register screens open a section by its API id (Prompt 13's cache).
    useAttendanceCache.getState().mapIds({ section: sectionIds })
    cache().ingestOverview(date, overview)
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      cache().ingestOverview(date, null)
      return false
    }
    throw error
  }
}

/** A section's monthly register (the console's tab and the print view). A section the API refuses loads empty. */
export async function loadSectionMonth(sectionId: string, month: string, api: OfficeApi = officeApi): Promise<boolean> {
  const cache = officeLoadCache()
  const apiId = officeSectionApiId(sectionId)
  const key = `${sectionId}|${month}`
  const range = { from: `${month}-01`, to: `${month}-31` }
  if (!apiId) {
    cache().ingestMonth(key, [], range, [])
    return false
  }
  try {
    const m = monthFrom(await api.sectionMonth(apiId, month), bridge())
    cache().mapIds({ student: m.studentIds, section: { [sectionId]: apiId } })
    cache().ingestMonth(key, m.roster, range, m.days)
    cache().ingestLeave(m.leave)
    return true
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      cache().ingestMonth(key, [], range, [])
      return false
    }
    throw error
  }
}

/**
 * A student's days between two dates (the parent's calendar and Home tile). The term's percentage goes on the student
 * (the Home tile reads `attendancePct`), computed from the days with the shared rule.
 */
export async function loadStudentDays(studentId: string, from: string, to: string, api: OfficeApi = officeApi): Promise<number> {
  const cache = officeLoadCache()
  const apiId = officeStudentApiId(studentId)
  if (!apiId) {
    cache().ingestDays(studentId, { from, to }, [])
    return 0
  }
  const b = bridge()
  let result: Awaited<ReturnType<OfficeApi['studentDays']>>
  try {
    result = await api.studentDays(apiId, from, to)
  } catch (error) {
    // Refused (Attendance switched off for the role) or gone: no days, not a broken page.
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      cache().ingestDays(studentId, { from, to }, [])
      return 0
    }
    throw error
  }
  const days = result.days.map((d) => dayFrom(studentId, d, b))
  cache().ingestDays(studentId, { from, to }, days)
  const pct = attendancePercent(days.map((d) => d.status as Exclude<typeof d.status, 'holiday'>))
    // The server's per-student figures (Prompt 27) count from the school's own academic year. These days are the same
  // figure, and fresher after a correction, when they count from the same day; counted from another day (a school
  // whose year doesn't start on 1 April) they must not overwrite it with a different year's.
  const figures = useDashboardsCache.getState().studentFigures
  if (!figures || !figures.from || figures.from === from) {
    usePeopleCache.getState().setStudentExtras(studentId, { attendancePct: pct ?? 0, attendanceDays: days.length })
  }
  return days.length
}

/** Leave requests in the caller's scope (all, or one student's). */
export async function loadLeave(studentId?: string, api: OfficeApi = officeApi): Promise<number> {
  const cache = officeLoadCache()
  const apiId = studentId ? officeStudentApiId(studentId) : undefined
  if (studentId && !apiId) {
    cache().ingestLeave([], [studentId])
    return 0
  }
  let list: Awaited<ReturnType<OfficeApi['leave']>>
  try {
    list = await api.leave(apiId ? { studentId: apiId } : {})
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      cache().ingestLeave([], [studentId ?? '*'])
      return 0
    }
    throw error
  }
  const b = bridge()
  cache().mapIds({ student: Object.fromEntries(list.map((l) => [b.student(l.student.id, l.student.admissionNo), l.student.id])) })
  cache().ingestLeave(
    list.map((l) => leaveFrom(l, b)),
    [studentId ?? '*'],
  )
  return list.length
}

/** The corrections audit between two dates. */
export async function loadCorrections(from: string, to: string, api: OfficeApi = officeApi): Promise<number> {
  const cache = officeLoadCache()
  const list = await api.corrections(from, to)
  const b = bridge()
  cache().ingestCorrections(
    from,
    to,
    list.flatMap((k) => correctionRowsFrom(k, b)),
  )
  return list.length
}

function ingestStaff(items: Parameters<typeof staffDayFrom>[0][], loaded: { from: string; to: string; staffId?: string }) {
  const cache = officeLoadCache()
  const b = bridge()
  const days = items.map((d) => staffDayFrom(d, b))
  cache().mapIds({ staff: Object.fromEntries(items.map((d, i) => [days[i]!.staffId, d.staffId])) })
  cache().ingestStaffDays(days, loaded)
}

/** The whole staff's days between two dates (the console's Staff tab), or one person's (their profile). */
export async function loadStaffDays(from: string, to: string, staffId?: string, api: OfficeApi = officeApi): Promise<number> {
  const apiId = staffId ? officeStaffApiId(staffId) : undefined
  if (staffId && !apiId) {
    officeLoadCache()().ingestStaffDays([], { from, to, staffId })
    return 0
  }
  const { items } = await api.staffDays(from, to, apiId)
  ingestStaff(items, { from, to, ...(staffId ? { staffId } : {}) })
  return items.length
}

/** The signed-in person's own days (Teacher Today's check-in, My attendance). */
export async function loadMyStaffDays(staffId: string, from: string, to: string, api: OfficeApi = officeApi): Promise<number> {
  try {
    const { items } = await api.myStaffDays(from, to)
    ingestStaff(items, { from, to, staffId })
    return items.length
  } catch (error) {
    // No staff record here (403): nobody to check in.
    if (error instanceof ApiError && error.status === 403) {
      officeLoadCache()().ingestStaffDays([], { from, to, staffId })
      return 0
    }
    throw error
  }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

const WAITING: Loader = { status: 'pending', error: null, retry: () => undefined }

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled })
}

/** The console's Today (and the dashboard's registers): the overview and the day's registers. */
export function useAttendanceTodayLoader(): Loader {
  const source = useDataSource()
  const date = attendanceToday()
  const overview = useApiQuery(officeKeys.overview(date), () => loadOverview(date))
  const registers = useApiQuery(attendanceKeys.day(date), () => loadRegistersOn(date))
  return source === 'api' ? combineLoaders(fromQuery(overview), fromQuery(registers)) : READY
}

/** The dashboard: the overview only (a role that can't read it sees no registers rather than an error). */
export function useOverviewLoader(enabled = true): Loader {
  const source = useDataSource()
  const date = attendanceToday()
  const overview = useApiQuery(officeKeys.overview(date), () => loadOverview(date), enabled)
  return source === 'api' && enabled ? fromQuery(overview) : READY
}

/** The monthly register for a section (the console tab; the print view also needs Today's section ids). */
export function useSectionMonthLoader(sectionId: string, month: string, withOverview = false): Loader {
  const source = useDataSource()
  const date = attendanceToday()
  const overview = useApiQuery(officeKeys.overview(date), () => loadOverview(date), withOverview)
  const ready = !withOverview || overview.isSuccess
  const wanted = Boolean(sectionId && month)
  const month_ = useApiQuery(officeKeys.month(sectionId, month), () => loadSectionMonth(sectionId, month), ready && wanted)
  if (source !== 'api') return READY
  // Nothing to load (no section, a malformed month): the screen shows its own empty state.
  return combineLoaders(withOverview ? fromQuery(overview) : READY, !wanted ? READY : ready ? fromQuery(month_) : WAITING)
}

/** The parent's Home tile and calendar: the child's days this academic year and their leave requests. */
export function useChildAttendanceLoader(childId: string | undefined, enabled = true): Loader {
  const source = useDataSource()
  const to = attendanceToday()
  const from = yearStartOf(to)
  const on = enabled && Boolean(childId)
  const days = useApiQuery(officeKeys.days(childId ?? '', from, to), () => loadStudentDays(childId!, from, to), on)
  const leave = useApiQuery(officeKeys.leave(`student:${childId ?? ''}`), () => loadLeave(childId!), on)
  return source === 'api' && on ? combineLoaders(fromQuery(days), fromQuery(leave)) : READY
}

/** Every leave request in the caller's scope (the principal's and the office's read-only student profiles). */
export function useSchoolLeaveLoader(): Loader {
  const source = useDataSource()
  const leave = useApiQuery(officeKeys.leave('scope'), () => loadLeave())
  return source === 'api' ? fromQuery(leave) : READY
}

/**
 * The teacher's Students: the leave requests of her class (Requests) and this month's days of her class-teacher
 * sections (the profile's month), after her roster (people) has placed her sections.
 */
export function useTeacherAttendanceLoader(): Loader {
  const source = useDataSource()
  const month = attendanceToday().slice(0, 7)
  const roster = useApiQuery(peopleKeys.roster, () => loadRoster())
  const leave = useApiQuery(officeKeys.leave('scope'), () => loadLeave())
  const sections = roster.isSuccess ? (cachedScopedSectionIds() ?? []) : []
  const months = useApiQuery(
    ['attendance', 'office', 'months', month, ...sections],
    () => Promise.all(sections.map((s) => loadSectionMonth(s, month))),
    roster.isSuccess,
  )
  if (source !== 'api') return READY
  return combineLoaders(fromQuery(roster), fromQuery(leave), roster.isSuccess ? fromQuery(months) : WAITING)
}

/** The console's Corrections: this academic year's. */
export function useCorrectionsLoader(): Loader {
  const source = useDataSource()
  const to = attendanceToday()
  const from = yearStartOf(to)
  const corrections = useApiQuery(officeKeys.corrections(from, to), () => loadCorrections(from, to))
  return source === 'api' ? fromQuery(corrections) : READY
}

/** The console's Staff tab: the staff list (people) and everyone's day today. */
export function useStaffTodayLoader(): Loader {
  const source = useDataSource()
  const date = attendanceToday()
  const staff = useApiQuery(peopleKeys.staffList, () => loadStaff())
  const days = useApiQuery(officeKeys.staffDays(date, date), () => loadStaffDays(date, date))
  return source === 'api' ? combineLoaders(fromQuery(staff), fromQuery(days)) : READY
}

/** A staff member's days this academic year (the console's staff profile, Attendance tab). */
export function useStaffYearLoader(staffId: string, enabled = true): Loader {
  const source = useDataSource()
  const to = attendanceToday()
  const from = yearStartOf(to)
  const on = enabled && Boolean(staffId)
  const days = useApiQuery(officeKeys.staffDays(from, to, staffId), () => loadStaffDays(from, to, staffId), on)
  return source === 'api' && on ? fromQuery(days) : READY
}

/** The signed-in person's own days this academic year (Teacher Today's check-in, My attendance). */
export function useMyStaffDaysLoader(staffId: string | undefined): Loader {
  const source = useDataSource()
  const to = attendanceToday()
  const from = yearStartOf(to)
  const days = useApiQuery(officeKeys.myStaffDays(from, to), () => loadMyStaffDays(staffId!, from, to), Boolean(staffId))
  return source === 'api' && staffId ? fromQuery(days) : READY
}

/**
 * The console's register panel: the register to mark or correct (roster, marks, the morning's and approved leave),
 * opened with the office's own scope, once Today has placed the section's API id.
 */
export function useOpenRegisterLoader(sectionId: string, period: number | undefined, enabled = true): Loader {
  const source = useDataSource()
  const date = attendanceToday()
  const open = useApiQuery(attendanceKeys.open(sectionId, date, period), () => loadOpenRegister(sectionId, date, period), enabled && Boolean(sectionId))
  return source === 'api' && enabled ? fromQuery(open) : READY
}
