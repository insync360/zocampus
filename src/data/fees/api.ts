// Calls for the fees API (Prompts 16–17). The contracts are shared/fee-setup.ts and shared/fee-counter.ts; the server is
// server/src/routes/fees.ts and fees-counter.ts. Writes carry an Idempotency-Key (a fresh one per call unless the
// caller passes one: the counter keeps one per opening of its form) and the CSRF header (src/lib/api.ts).
import type {
  ApiClosingsPage,
  ApiDayClosing,
  ApiDayEnd,
  ApiReceipt,
  CancelReceiptBody,
  CollectBody,
  DepositBody,
} from '@shared/fee-counter'
import type {
  ApiClassFees,
  ApiFeeAccount,
  ApiFeeSetup,
  ApiRouteFee,
  FeeStructureBody,
  GenerateAccountsBody,
  GenerateAccountsResult,
  RouteFeeBody,
} from '@shared/fee-setup'
import { api, type ApiClient } from '@/lib/api'

export function createFeesApi(client: ApiClient = api) {
  return {
    setup: () => client.get<ApiFeeSetup>('/v1/fees/setup'),
    saveStructure: (classId: string, body: FeeStructureBody) => client.put<ApiClassFees>(`/v1/fees/structures/${classId}`, body),
    saveRouteFee: (id: string, body: RouteFeeBody) => client.put<ApiRouteFee>(`/v1/fees/route-fees/${id}`, body),
    generateAccounts: (body: GenerateAccountsBody) => client.post<GenerateAccountsResult>('/v1/fees/accounts/generate', body),
    // Prompt 17: the counter, receipts and day-end.
    account: (studentId: string) => client.get<ApiFeeAccount>(`/v1/fees/accounts/${studentId}`),
    collect: (body: CollectBody, idempotencyKey: string) => client.post<ApiReceipt>('/v1/fees/counter/collect', body, { idempotencyKey }),
    receipt: (id: string) => client.get<ApiReceipt>(`/v1/fees/receipts/${id}`),
    cancelReceipt: (id: string, body: CancelReceiptBody, idempotencyKey: string) =>
      client.post<ApiReceipt>(`/v1/fees/receipts/${id}/cancel`, body, { idempotencyKey }),
    dayEnd: (date?: string) => client.get<ApiDayEnd>('/v1/fees/day-end', date ? { query: { date } } : undefined),
    closeDay: (idempotencyKey: string) => client.post<ApiDayEnd>('/v1/fees/day-end/close', {}, { idempotencyKey }),
    closings: (before?: string) => client.get<ApiClosingsPage>('/v1/fees/day-closings', { query: { before, limit: 60 } }),
    recordDeposit: (closingId: string, body: DepositBody, idempotencyKey: string) =>
      client.post<ApiDayClosing>(`/v1/fees/day-closings/${closingId}/deposits`, body, { idempotencyKey }),
  }
}

export type FeesApi = ReturnType<typeof createFeesApi>

export const feesApi: FeesApi = createFeesApi()
