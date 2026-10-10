// The client cache for Prompt 27's dashboards and reports from the API (docs/backend/ui-migration-pattern.md): the
// school dashboard (tiles and "Needs attention"), the reports the viewer reads from the server, and the compliance
// checks. Loaders (src/data/dashboards/loaders.ts) write here; the '@/mock' selectors (getSchoolFigures,
// getAttentionAlerts, getStudentsBelow75 …) read it in a real (API) session. A dev-switcher session never touches it.
// The answers are kept as the API gave them (API ids, paise); src/data/dashboards/read.ts turns them into what the
// screens show. The per-person figures go onto the people cache's extras instead, where the people selectors read them.
import { create } from 'zustand'
import type { ApiBelowThresholdReport, ApiCompliance, ApiDataGapsReport, ApiSchoolDashboard } from '@shared/dashboards'

export interface DashboardsCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  /** The school dashboard; null when this role may not open it (403). Undefined until asked. */
  school: ApiSchoolDashboard | null | undefined
  /** The per-student figures have been loaded, and what the role may see of them. */
  studentFigures: { attendance: boolean; feeStatus: boolean; today: string; /** The first day the figures count from. */ from: string } | undefined
  staffFigures: boolean
  /** "threshold|sectionId" → the report; null when refused. */
  belowThreshold: Record<string, ApiBelowThresholdReport | null>
  /** className ('' = every class) → the report; null when refused. */
  dataGaps: Record<string, ApiDataGapsReport | null>
  compliance: ApiCompliance | null | undefined
  putSchool: (school: ApiSchoolDashboard | null) => void
  putStudentFigures: (shows: { attendance: boolean; feeStatus: boolean; today: string; from: string }) => void
  putStaffFigures: () => void
  putBelowThreshold: (key: string, report: ApiBelowThresholdReport | null) => void
  putDataGaps: (key: string, report: ApiDataGapsReport | null) => void
  putCompliance: (compliance: ApiCompliance | null) => void
  reset: () => void
}

const empty = () => ({
  school: undefined as ApiSchoolDashboard | null | undefined,
  studentFigures: undefined as DashboardsCacheState['studentFigures'],
  staffFigures: false,
  belowThreshold: {} as Record<string, ApiBelowThresholdReport | null>,
  dataGaps: {} as Record<string, ApiDataGapsReport | null>,
  compliance: undefined as ApiCompliance | null | undefined,
})

export const useDashboardsCache = create<DashboardsCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  putSchool: (school) => set({ school }),
  putStudentFigures: (studentFigures) => set({ studentFigures }),
  putStaffFigures: () => set({ staffFigures: true }),
  putBelowThreshold: (key, report) => set((s) => ({ belowThreshold: { ...s.belowThreshold, [key]: report } })),
  putDataGaps: (key, report) => set((s) => ({ dataGaps: { ...s.dataGaps, [key]: report } })),
  putCompliance: (compliance) => set({ compliance }),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
