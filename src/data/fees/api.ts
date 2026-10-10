// Calls for the fees API (Prompts 16–19). The contracts are shared/fee-setup.ts, shared/fee-counter.ts and
// shared/fee-concessions.ts; the server is server/src/routes/fees.ts, fees-counter.ts and fees-concessions.ts. Writes carry an Idempotency-Key (a fresh one per call unless the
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
import type {
  ApiConcessionRequest,
  ApiConcessionRule,
  ApiConcessions,
  ApiRefund,
  ConcessionDecisionBody,
  ConcessionRequestBody,
  RefundBody,
  RefundDecisionBody,
} from '@shared/fee-concessions'
import type {
  ApiGatewayAccount,
  ApiGatewaySettings,
  ApiGatewayTest,
  ApiOnlineOrder,
  ApiOnlineOrderCreated,
  ApiReconciliation,
  ApiReconciliationRun,
  CreateOrderBody,
  OnlinePayConfig,
  ResolveMismatchBody,
  ResolveMismatchResult,
  ReturnBody,
  SaveGatewayBody,
} from '@shared/fee-online'
import type { PaymentMode as GatewayMode } from '@shared/uat'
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
    // Prompt 18: concessions and refunds.
    concessions: () => client.get<ApiConcessions>('/v1/fees/concessions'),
    requestConcession: (body: ConcessionRequestBody, idempotencyKey: string) =>
      client.post<ApiConcessionRequest>('/v1/fees/concessions/requests', body, { idempotencyKey }),
    decideConcession: (id: string, body: ConcessionDecisionBody, idempotencyKey: string) =>
      client.post<ApiConcessionRequest>(`/v1/fees/concessions/requests/${id}/decide`, body, { idempotencyKey }),
    setConcessionRuleActive: (key: string, active: boolean, idempotencyKey: string) =>
      client.put<ApiConcessionRule>(`/v1/fees/concession-rules/${key}/active`, { active }, { idempotencyKey }),
    requestRefund: (body: RefundBody, idempotencyKey: string) =>
      client.post<ApiRefund>('/v1/fees/refunds', body, { idempotencyKey }),
    decideRefund: (id: string, body: RefundDecisionBody, idempotencyKey: string) =>
      client.post<ApiRefund>(`/v1/fees/refunds/${id}/decide`, body, { idempotencyKey }),
    // Prompt 19: online payment through the school's gateway (shared/fee-online.ts).
    onlineConfig: () => client.get<OnlinePayConfig>('/v1/fees/online/config'),
    createOrder: (body: CreateOrderBody, idempotencyKey: string) =>
      client.post<ApiOnlineOrderCreated>('/v1/fees/online/orders', body, { idempotencyKey }),
    order: (id: string) => client.get<ApiOnlineOrder>(`/v1/fees/online/orders/${id}`),
    orderReturn: (id: string, body: ReturnBody) => client.post<ApiOnlineOrder>(`/v1/fees/online/orders/${id}/return`, body),
    reconciliation: () => client.get<ApiReconciliation>('/v1/fees/online/reconciliation'),
    reconcile: (idempotencyKey: string) => client.post<ApiReconciliationRun>('/v1/fees/online/reconcile', {}, { idempotencyKey }),
    resolveMismatch: (id: string, body: ResolveMismatchBody, idempotencyKey: string) =>
      client.post<ResolveMismatchResult>(`/v1/fees/online/mismatches/${id}/resolve`, body, { idempotencyKey }),
    gatewaySettings: () => client.get<ApiGatewaySettings>('/v1/settings/payment-gateway'),
    saveGateway: (mode: GatewayMode, body: SaveGatewayBody, idempotencyKey: string) =>
      client.put<ApiGatewayAccount>(`/v1/settings/payment-gateway/${mode}`, body, { idempotencyKey }),
    testGateway: (mode: GatewayMode) => client.post<ApiGatewayTest>(`/v1/settings/payment-gateway/${mode}/test`, {}),
  }
}

export type FeesApi = ReturnType<typeof createFeesApi>

export const feesApi: FeesApi = createFeesApi()
