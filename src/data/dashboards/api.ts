// Calls for the dashboards and reports API (Prompt 27). The contract is shared/dashboards.ts; the server is
// server/src/routes/dashboards.ts.
import type {
  ApiBelowThresholdReport,
  ApiCompliance,
  ApiDataGapsReport,
  ApiSchoolDashboard,
  ApiStaffFigures,
  ApiStudentFigures,
  ReportExportBody,
} from '@shared/dashboards'
import { api, type ApiClient } from '@/lib/api'

export function createDashboardsApi(client: ApiClient = api) {
  return {
    school: () => client.get<ApiSchoolDashboard>('/v1/dashboard/school'),
    students: () => client.get<ApiStudentFigures>('/v1/dashboard/students'),
    staff: () => client.get<ApiStaffFigures>('/v1/dashboard/staff'),
    belowThreshold: (threshold: number, sectionId?: string) =>
      client.get<ApiBelowThresholdReport>('/v1/reports/below-threshold', {
        query: sectionId ? { threshold: String(threshold), sectionId } : { threshold: String(threshold) },
      }),
    dataGaps: (className?: string) =>
      client.get<ApiDataGapsReport>('/v1/reports/data-gaps', className ? { query: { className } } : undefined),
    compliance: () => client.get<ApiCompliance>('/v1/compliance'),
    /** The report as a CSV file (audited on the server before it is written). */
    exportFile: (body: ReportExportBody) => client.postForFile('/v1/reports/exports', body),
  }
}

export type DashboardsApi = ReturnType<typeof createDashboardsApi>
export const dashboardsApi = createDashboardsApi()
