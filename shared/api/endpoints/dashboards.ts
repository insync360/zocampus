// Moved from src/data/dashboards/api.ts (native app Phase 2): the web and the app call the dashboards and reports API
// (Prompt 27) through the same factory. The CSV export is a file download, so it stays on the web
// (src/data/dashboards/api.ts). The contract is shared/dashboards.ts; the server is server/src/routes/dashboards.ts.
import type {
  ApiBelowThresholdReport,
  ApiCompliance,
  ApiDataGapsReport,
  ApiSchoolDashboard,
  ApiStaffFigures,
  ApiStudentFigures,
} from '../../dashboards'
import type { EndpointClient } from './client'

export function createDashboardsApi(client: EndpointClient) {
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
  }
}

export type DashboardsApi = ReturnType<typeof createDashboardsApi>
