// The payroll calls now live in shared/api/endpoints/payroll.ts (used by the web and the native app). This file keeps
// the web's singleton on the browser client, plus bankFile: the bank transfer sheet, a download that needs the
// browser's Blob.
import { createPayrollApi as createShared } from '@shared/api/endpoints/payroll'
import { api, type ApiClient } from '@/lib/api'

export function createPayrollApi(client: ApiClient = api) {
  return {
    ...createShared(client),
    /** The bank transfer sheet of a locked run (CSV with full account numbers; audited on the server). */
    bankFile: (runId: string) => client.postForFile('/v1/payroll/exports/bank-file', { runId }),
  }
}

export type PayrollApi = ReturnType<typeof createPayrollApi>

export const payrollApi: PayrollApi = createPayrollApi()
