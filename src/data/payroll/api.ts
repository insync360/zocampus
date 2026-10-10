// Calls for Prompt 29's payroll API: runs and their registers, the preview of a month not run yet, salary templates
// and structures, salary bank accounts (masked; one audited call shows a number), payslips and the bank transfer
// sheet. The contract is shared/payroll.ts; the server is server/src/routes/payroll.ts and payroll-setup.ts. Writes
// carry an Idempotency-Key and the CSRF header (src/lib/api.ts).
import type {
  ApiBankAccount,
  ApiMyPayslips,
  ApiPayrollRun,
  ApiPayrollRunDetail,
  ApiPayrollRuns,
  ApiPayslip,
  ApiSalarySetup,
  ApiStaffStructure,
  AssignStructureBody,
  BankAccountBody,
  LockRunBody,
  TemplateChangeBody,
} from '@shared/payroll'
import { api, type ApiClient } from '@/lib/api'

const BASE = '/v1/payroll'
const enc = encodeURIComponent

export function createPayrollApi(client: ApiClient = api) {
  return {
    runs: () => client.get<ApiPayrollRuns>(`${BASE}/runs`),
    /** A month as it stands: its stored run, or (not run yet) worked out without writing anything. */
    preview: (month: string) => client.get<ApiPayrollRunDetail>(`${BASE}/preview`, { query: { month } }),
    createRun: (month: string, idempotencyKey?: string) => client.post<ApiPayrollRun>(`${BASE}/runs`, { month }, { idempotencyKey }),
    calculate: (id: string, idempotencyKey?: string) => client.post<ApiPayrollRunDetail>(`${BASE}/runs/${enc(id)}/calculate`, {}, { idempotencyKey }),
    discard: (id: string, idempotencyKey?: string) => client.delete<{ discarded: true; month: string }>(`${BASE}/runs/${enc(id)}`, { idempotencyKey }),
    lock: (id: string, body: LockRunBody, idempotencyKey?: string) => client.post<ApiPayrollRunDetail>(`${BASE}/runs/${enc(id)}/lock`, body, { idempotencyKey }),
    publish: (id: string, idempotencyKey?: string) => client.post<ApiPayrollRun>(`${BASE}/runs/${enc(id)}/publish`, {}, { idempotencyKey }),
    /** The bank transfer sheet of a locked run (CSV with full account numbers; audited on the server). */
    bankFile: (runId: string) => client.postForFile(`${BASE}/exports/bank-file`, { runId }),

    structures: () => client.get<ApiSalarySetup>(`${BASE}/structures`),
    changeTemplate: (key: string, body: TemplateChangeBody, idempotencyKey?: string) => client.put<ApiSalarySetup>(`${BASE}/templates/${enc(key)}`, body, { idempotencyKey }),
    assignStructure: (staffId: string, body: AssignStructureBody, idempotencyKey?: string) =>
      client.put<{ earliestEffectiveMonth: string | null; structure: ApiStaffStructure | null }>(`${BASE}/structures/${enc(staffId)}`, body, { idempotencyKey }),

    bankAccounts: () => client.get<{ items: ApiBankAccount[] }>(`${BASE}/bank-accounts`),
    saveBankAccount: (staffId: string, body: BankAccountBody, idempotencyKey?: string) => client.put<ApiBankAccount>(`${BASE}/bank-accounts/${enc(staffId)}`, body, { idempotencyKey }),
    revealBankAccount: (staffId: string) => client.post<{ staffId: string; accountNumber: string }>(`${BASE}/bank-accounts/${enc(staffId)}/reveal`, {}),

    myPayslips: () => client.get<ApiMyPayslips>(`${BASE}/payslips/me`),
    staffPayslips: (staffId: string) => client.get<{ items: ApiPayslip[] }>(`${BASE}/payslips`, { query: { staffId } }),
    payslip: (id: string) => client.get<ApiPayslip>(`${BASE}/payslips/${enc(id)}`),
  }
}

export type PayrollApi = ReturnType<typeof createPayrollApi>

export const payrollApi: PayrollApi = createPayrollApi()
