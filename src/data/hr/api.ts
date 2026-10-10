// Calls for Prompt 28's HR API: staff leave (own requests and balances, HR's lists, decisions, who is away), the
// school's holiday list and reimbursement claims. The contract is shared/hr.ts; the server is server/src/routes/hr-*.ts.
// Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts).
import type {
  ApiClaim,
  ApiHolidayList,
  ApiLeaveBalances,
  ApiMyClaims,
  ApiMyLeave,
  ApiStaffAway,
  ApiStaffLeaveRequest,
  ApplyStaffLeaveBody,
  CancelStaffLeaveBody,
  ClaimListQuery,
  ClaimPayoutBody,
  ClaimReceiptInput,
  ClaimReceiptTicket,
  DecideClaimBody,
  DecideStaffLeaveBody,
  HolidayBody,
  HolidayWriteResult,
  StaffLeaveListQuery,
  SubmitClaimBody,
} from '@shared/hr'
import type { Page } from '@shared/people'
import { api, type ApiClient, type Query } from '@/lib/api'
import { fetchAllPages } from '@/data/people/api'

const BASE = '/v1/hr'
const enc = encodeURIComponent

export function createHrApi(client: ApiClient = api) {
  return {
    myLeave: () => client.get<ApiMyLeave>(`${BASE}/leave/me`),
    applyLeave: (body: ApplyStaffLeaveBody, idempotencyKey?: string) => client.post<ApiStaffLeaveRequest>(`${BASE}/leave/requests`, body, { idempotencyKey }),
    decideLeave: (id: string, body: DecideStaffLeaveBody, idempotencyKey?: string) =>
      client.post<ApiStaffLeaveRequest>(`${BASE}/leave/requests/${enc(id)}/decision`, body, { idempotencyKey }),
    cancelLeave: (id: string, body: CancelStaffLeaveBody, idempotencyKey?: string) =>
      client.post<ApiStaffLeaveRequest>(`${BASE}/leave/requests/${enc(id)}/cancel`, body, { idempotencyKey }),
    /** Every staff leave request in the school (all pages), newest first. */
    leaveRequests: (query: Omit<StaffLeaveListQuery, 'page' | 'limit'> = {}) =>
      fetchAllPages((page, limit) => client.get<Page<ApiStaffLeaveRequest>>(`${BASE}/leave/requests`, { query: { ...query, page, limit } as Query })),
    leaveBalances: () => client.get<ApiLeaveBalances>(`${BASE}/leave/balances`),
    away: (from: string, to: string) => client.get<{ items: ApiStaffAway[] }>(`${BASE}/leave/away`, { query: { from, to } }),

    holidays: () => client.get<ApiHolidayList>(`${BASE}/holidays`),
    addHoliday: (body: HolidayBody, idempotencyKey?: string) => client.post<HolidayWriteResult>(`${BASE}/holidays`, body, { idempotencyKey }),
    saveHoliday: (id: string, body: HolidayBody, idempotencyKey?: string) => client.put<HolidayWriteResult>(`${BASE}/holidays/${enc(id)}`, body, { idempotencyKey }),
    removeHoliday: (id: string, idempotencyKey?: string) => client.delete<HolidayWriteResult>(`${BASE}/holidays/${enc(id)}`, { idempotencyKey }),

    requestReceiptUpload: (body: Omit<ClaimReceiptInput, 'uploadId'>, idempotencyKey?: string) =>
      client.post<ClaimReceiptTicket>(`${BASE}/claims/receipt-uploads`, body, { idempotencyKey }),
    submitClaim: (body: SubmitClaimBody, idempotencyKey?: string) => client.post<ApiClaim>(`${BASE}/claims`, body, { idempotencyKey }),
    myClaims: () => client.get<ApiMyClaims>(`${BASE}/claims/me`),
    /** Every claim in the school (all pages). */
    claims: (query: Omit<ClaimListQuery, 'page' | 'limit'> = {}) =>
      fetchAllPages((page, limit) => client.get<Page<ApiClaim>>(`${BASE}/claims`, { query: { ...query, page, limit } as Query })),
    decideClaim: (id: string, body: DecideClaimBody, idempotencyKey?: string) => client.post<ApiClaim>(`${BASE}/claims/${enc(id)}/decision`, body, { idempotencyKey }),
    payClaim: (id: string, body: ClaimPayoutBody, idempotencyKey?: string) => client.post<ApiClaim>(`${BASE}/claims/${enc(id)}/payout`, body, { idempotencyKey }),
    receiptLink: (id: string) => client.get<{ url: string; expiresAt: string }>(`${BASE}/claims/${enc(id)}/receipt`),
  }
}

export type HrApi = ReturnType<typeof createHrApi>

export const hrApi: HrApi = createHrApi()

/** PUTs a claim's bill to its upload ticket's signed URL (S3, or the local store in development). */
export async function putClaimReceipt(ticket: ClaimReceiptTicket, file: Blob, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const response = await fetchImpl(ticket.url, { method: ticket.method, headers: ticket.headers, body: file })
  if (!response.ok) throw new ClaimUploadError(response.status)
}

/** The bill's PUT was refused or failed: the claim was not submitted. Screens say so in the reader's language. */
export class ClaimUploadError extends Error {
  override name = 'ClaimUploadError'
  constructor(readonly status: number) {
    super(`The receipt could not be uploaded (${status}).`)
  }
}
