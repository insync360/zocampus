// Calls for the fee setup API (Prompt 16). The contract is shared/fee-setup.ts; the server is server/src/routes/fees.ts.
// Writes carry an Idempotency-Key (a fresh one per call) and the CSRF header (src/lib/api.ts).
import type {
  ApiClassFees,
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
  }
}

export type FeesApi = ReturnType<typeof createFeesApi>

export const feesApi: FeesApi = createFeesApi()
