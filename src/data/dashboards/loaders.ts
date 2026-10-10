// Loaders for Prompt 27's screens: the admin dashboard and the principal's Today (the school dashboard), the lists
// that show a student's attendance and fee status or a staff member's attendance (the per-person figures), the reports
// the viewer reads from the server, and the compliance checks. Each fetches through TanStack Query, writes the answer
// into the dashboards cache (src/store/dashboardsCache.ts) or the people cache's extras, and reports a Loader for
// <LoadGate>; in a mock session nothing is fetched and the loader is ready at once.
//
// A load this role may not make (403) is remembered as refused, so its screen still opens and says "Not shown for
// your role" rather than failing or showing the demo's numbers.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { reportFileName, type ReportExportBody } from '@shared/dashboards'
import { ApiError } from '@/lib/api'
import { useDashboardsCache } from '@/store/dashboardsCache'
import { usePeopleCache, type StaffExtras, type StudentExtras } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { fromQuery, READY, type Loader } from '@/data/loader'
import { bridgeFor } from '@/data/people/bridge'
import { StaleLoadError } from '@/data/people/loaders'
import { attendanceToday } from '@/data/attendance/today'
import { dashboardsApi, type DashboardsApi } from './api'
import { belowThresholdKey } from './keys'

export const dashboardKeys = {
  all: ['dashboards'] as const,
  school: ['dashboards', 'school'] as const,
  students: ['dashboards', 'students'] as const,
  staff: ['dashboards', 'staff'] as const,
  belowThreshold: (threshold: number, sectionId = '') => ['dashboards', 'below-threshold', threshold, sectionId] as const,
  dataGaps: (className = '') => ['dashboards', 'data-gaps', className] as const,
  compliance: ['dashboards', 'compliance'] as const,
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/**
 * The caches for one load, taken when it starts: once a sign-out or role switch resets them, every write through
 * these throws instead of filling the new session with the previous person's figures.
 */
function loadCaches() {
  const generation = useDashboardsCache.getState().generation
  const peopleGeneration = usePeopleCache.getState().generation
  const check = () => {
    if (useDashboardsCache.getState().generation !== generation || usePeopleCache.getState().generation !== peopleGeneration) {
      throw new StaleLoadError('The session changed during the load.')
    }
  }
  return {
    dashboards: () => {
      check()
      return useDashboardsCache.getState()
    },
    people: () => {
      check()
      return usePeopleCache.getState()
    },
  }
}

const refused = (error: unknown) => error instanceof ApiError && error.status === 403

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** The school dashboard: the tiles and the alerts. A role that may not open it loads as null. */
export async function loadSchoolDashboard(api: DashboardsApi = dashboardsApi): Promise<boolean> {
  const cache = loadCaches()
  try {
    const school = await api.school()
    cache.dashboards().putSchool(school)
    return true
  } catch (error) {
    if (!refused(error)) throw error
    cache.dashboards().putSchool(null)
    return false
  }
}

/**
 * Every student's attendance this year and fee status, in the caller's scope, onto the people cache's extras (the
 * people selectors merge them in, so every list and profile shows them). A figure the role may not see is written as
 * "not known", so a screen prints "—" for it and never the mock's number.
 */
export async function loadStudentFigures(api: DashboardsApi = dashboardsApi): Promise<number> {
  const cache = loadCaches()
  let figures: Awaited<ReturnType<DashboardsApi['students']>>
  try {
    figures = await api.students()
  } catch (error) {
    if (!refused(error)) throw error
    cache.dashboards().putStudentFigures({ attendance: false, feeStatus: false, today: '', from: '' })
    return 0
  }
  const b = bridge()
  const extras: Record<string, StudentExtras> = {}
  for (const s of figures.students) {
    const known = figures.shows.attendance && s.attendancePct !== null && s.attendancePct !== undefined
    extras[b.student(s.studentId, s.admissionNo)] = {
      ...(known ? { attendancePct: s.attendancePct!, attendanceDays: s.attendanceDays ?? 0 } : { attendancePct: 0, attendanceDays: 0 }),
      ...(figures.shows.feeStatus && s.feeStatus ? { feeStatus: s.feeStatus, feeKnown: true } : { feeKnown: false }),
    }
  }
  cache.people().mergeExtras(extras, {})
  cache.dashboards().putStudentFigures({ ...figures.shows, today: figures.today, from: figures.from })
  return figures.students.length
}

/** Every staff member's attendance this year, onto the people cache's extras. Refused: nobody has a figure ("—"). */
export async function loadStaffFigures(api: DashboardsApi = dashboardsApi): Promise<number> {
  const cache = loadCaches()
  let figures: Awaited<ReturnType<DashboardsApi['staff']>>
  try {
    figures = await api.staff()
  } catch (error) {
    if (!refused(error)) throw error
    cache.dashboards().putStaffFigures()
    return 0
  }
  const b = bridge()
  const extras: Record<string, StaffExtras> = {}
  for (const s of figures.staff) {
    extras[b.staff(s.staffId, s.employeeId)] = {
      attendancePct: s.attendancePct ?? 0,
      attendanceDays: s.attendancePct === null ? 0 : s.days,
    }
  }
  cache.people().mergeExtras({}, extras)
  cache.dashboards().putStaffFigures()
  return figures.staff.length
}

export async function loadBelowThreshold(threshold: number, sectionId?: string, api: DashboardsApi = dashboardsApi): Promise<number> {
  const cache = loadCaches()
  const key = belowThresholdKey(threshold, sectionId)
  try {
    const report = await api.belowThreshold(threshold, sectionId)
    cache.dashboards().putBelowThreshold(key, report)
    return report.rows.length
  } catch (error) {
    if (!refused(error)) throw error
    cache.dashboards().putBelowThreshold(key, null)
    return 0
  }
}

export async function loadDataGaps(className?: string, api: DashboardsApi = dashboardsApi): Promise<number> {
  const cache = loadCaches()
  try {
    const report = await api.dataGaps(className)
    cache.dashboards().putDataGaps(className ?? '', report)
    return report.rows.length
  } catch (error) {
    if (!refused(error)) throw error
    cache.dashboards().putDataGaps(className ?? '', null)
    return 0
  }
}

export async function loadCompliance(api: DashboardsApi = dashboardsApi): Promise<number> {
  const cache = loadCaches()
  try {
    const compliance = await api.compliance()
    cache.dashboards().putCompliance(compliance)
    return compliance.checks.length
  } catch (error) {
    if (!refused(error)) throw error
    cache.dashboards().putCompliance(null)
    return 0
  }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The server keeps a school's figures for 60 seconds and drops them on the school's own writes, so the app asks again
 * every time a screen opens (and once a minute while it stays open) instead of keeping its own copy for long.
 */
const FRESH = { staleTime: 0, refetchInterval: 60_000 } as const

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true, options: object = {}): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled, ...options })
}

/** The admin dashboard and the principal's Today: held until the school's figures are the server's. */
export function useSchoolDashboardLoader(): Loader {
  const source = useDataSource()
  const school = useApiQuery(dashboardKeys.school, () => loadSchoolDashboard(), true, FRESH)
  return source === 'api' ? fromQuery(school) : READY
}

/** The school's figures on a screen that isn't held for them (the reports' notes). */
export function useSchoolDashboardStatus(): void {
  useApiQuery(dashboardKeys.school, () => loadSchoolDashboard(), true, FRESH)
}

/** A list or profile that shows students' attendance and fee status. Not a gate: the figures fill in when they arrive. */
export function useStudentFiguresStatus(enabled = true): void {
  useApiQuery(dashboardKeys.students, () => loadStudentFigures(), enabled, FRESH)
}

/** The same, as a gate (the principal's People: its "Below 75%" list is made of these figures). */
export function useStudentFiguresLoader(): Loader {
  const source = useDataSource()
  const figures = useApiQuery(dashboardKeys.students, () => loadStudentFigures(), true, FRESH)
  return source === 'api' ? fromQuery(figures) : READY
}

export function useStaffFiguresLoader(): Loader {
  const source = useDataSource()
  const figures = useApiQuery(dashboardKeys.staff, () => loadStaffFigures(), true, FRESH)
  return source === 'api' ? fromQuery(figures) : READY
}

export function useStaffFiguresStatus(enabled = true): void {
  useApiQuery(dashboardKeys.staff, () => loadStaffFigures(), enabled, FRESH)
}

/** The below-threshold report for a level and section (API ids). */
export function useBelowThresholdLoader(threshold: number, sectionId?: string): Loader {
  const source = useDataSource()
  const report = useApiQuery(dashboardKeys.belowThreshold(threshold, sectionId), () => loadBelowThreshold(threshold, sectionId), true, FRESH)
  return source === 'api' ? fromQuery(report) : READY
}

export function useDataGapsLoader(className?: string): Loader {
  const source = useDataSource()
  const report = useApiQuery(dashboardKeys.dataGaps(className), () => loadDataGaps(className), true, FRESH)
  return source === 'api' ? fromQuery(report) : READY
}

export function useComplianceLoader(): Loader {
  const source = useDataSource()
  const compliance = useApiQuery(dashboardKeys.compliance, () => loadCompliance(), true, FRESH)
  return source === 'api' ? fromQuery(compliance) : READY
}

// ── Exports ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Hands a file to the browser under a name. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  // After the click has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * Downloads a report (POST /v1/reports/exports: audited on the server) and saves it under the report's file name,
 * dated by the school's day. Returns the file's name for the toast.
 */
export async function downloadReportExport(body: ReportExportBody, api: DashboardsApi = dashboardsApi): Promise<string> {
  const blob = await api.exportFile(body)
  const name = reportFileName(body.report, useDashboardsCache.getState().school?.today ?? attendanceToday())
  saveBlob(blob, name)
  return name
}
