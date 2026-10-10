// How the '@/mock' selectors read Prompt 27's API answers (src/store/dashboardsCache.ts): the school dashboard as
// figures a tile can print, the alerts in the app's shape, and the server's reports and compliance checks.
//
// A figure is 'ready' (a value), 'hidden' (this role may not see it: the screen says "Not shown for your role") or
// 'loading' (not answered yet). A screen prints a number only for 'ready', and "—" otherwise: never 0 or 0% for a
// figure it doesn't have.
import type {
  ApiAttentionAlert,
  ApiBelowThresholdReport,
  ApiCompliance,
  ApiDataGapsReport,
  ApiSchoolDashboard,
  DashboardBlock,
} from '@shared/dashboards'
import { useDashboardsCache } from '@/store/dashboardsCache'
import { belowThresholdKey } from './keys'

const cache = () => useDashboardsCache.getState()

export type Figure<T> = { state: 'ready'; value: T } | { state: 'hidden' } | { state: 'loading' }

export interface SchoolFigures {
  /** The day the figures are for (the school's day); undefined until they load. */
  today?: string
  students: Figure<{ count: number; sections: number }>
  attendance: Figure<{
    /** present ÷ strength over the registers in (0–1); null until one is. */
    rate: number | null
    present: number
    total: number
    sections: number
    sectionsMarked: number
    absentToday: number
    belowThreshold: number
    threshold: number
    /** Students with a register day this year (the ones a "below" count is out of). */
    studentsCounted: number
  }>
  /** `rate` is null until anyone's day is recorded today. */
  staff: Figure<{ present: number; total: number; teaching: number; rate: number | null }>
  /** Whole percentages; null when the school has no plans. */
  syllabus: Figure<{ actualPct: number | null; expectedPct: number | null; plans: number }>
}

export const ready = <T>(value: T): Figure<T> => ({ state: 'ready', value })
const HIDDEN = { state: 'hidden' } as const
const LOADING = { state: 'loading' } as const

/** Whether the school dashboard has been asked for and answered (including "refused"). */
export const schoolDashboardLoaded = () => cache().school !== undefined
export const cachedSchoolDashboard = (): ApiSchoolDashboard | null | undefined => cache().school

function block<T>(school: ApiSchoolDashboard, name: DashboardBlock, value: T | undefined): Figure<T> {
  // Named as hidden, or simply absent (no fee year yet): either way there is no figure to print.
  return value === undefined || school.hidden.includes(name) ? HIDDEN : ready(value)
}

/** The school's figures from the API. Before the answer: loading. Refused altogether: every figure hidden. */
export function cachedSchoolFigures(): SchoolFigures {
  const school = cache().school
  if (school === undefined) return { students: LOADING, attendance: LOADING, staff: LOADING, syllabus: LOADING }
  if (school === null) return { students: HIDDEN, attendance: HIDDEN, staff: HIDDEN, syllabus: HIDDEN }
  return {
    today: school.today,
    students: block(school, 'students', school.students),
    attendance: block(school, 'attendance', school.attendance),
    staff: block(school, 'staff', school.staff),
    syllabus: block(school, 'syllabus', school.syllabus),
  }
}

export const cachedAlerts = (): ApiAttentionAlert[] => cache().school?.alerts ?? []

/** The school's day and clock ("HH:MM") as the server's dashboard gave them. */
export const dashboardDay = (): string | undefined => cache().school?.today
export const dashboardTime = (): string | undefined => cache().school?.time

export const studentFiguresLoaded = () => cache().studentFigures !== undefined
/** What the per-student figures show for this role (undefined until they load). */
export const studentFiguresShown = () => cache().studentFigures
export const staffFiguresLoaded = () => cache().staffFigures

/** The below-threshold report for a level and section; null = refused, undefined = not loaded. */
export const cachedBelowThreshold = (threshold: number, sectionId?: string): ApiBelowThresholdReport | null | undefined =>
  cache().belowThreshold[belowThresholdKey(threshold, sectionId)]

export const cachedDataGaps = (className?: string): ApiDataGapsReport | null | undefined => cache().dataGaps[className ?? '']

export const cachedCompliance = (): ApiCompliance | null | undefined => cache().compliance
