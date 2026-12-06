// The dashboards and reports calls now live in shared/api/endpoints/dashboards.ts (used by the web and the native app).
// This file keeps the web's singleton on the browser client, plus exportFile: a CSV download that needs the browser's
// Blob.
import { createDashboardsApi as createShared } from '@shared/api/endpoints/dashboards'
import type { ReportExportBody } from '@shared/dashboards'
import { api, type ApiClient } from '@/lib/api'

export function createDashboardsApi(client: ApiClient = api) {
  return {
    ...createShared(client),
    /** The report as a CSV file (audited on the server before it is written). */
    exportFile: (body: ReportExportBody) => client.postForFile('/v1/reports/exports', body),
  }
}

export type DashboardsApi = ReturnType<typeof createDashboardsApi>
export const dashboardsApi = createDashboardsApi()
