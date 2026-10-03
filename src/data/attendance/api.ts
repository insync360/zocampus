// Calls for the attendance API (Prompt 13). The contract is shared/attendance.ts; the server is
// server/src/routes/attendance.ts. Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts): a submission
// keeps one key for every resend, so the server makes the register once.
import type {
  ApiOpenRegister,
  ApiRegister,
  ApiRegisterSummary,
  CorrectRegisterBody,
  OpenRegisterQuery,
  RegisterListQuery,
  SubmitRegisterBody,
} from '@shared/attendance'
import type { Page } from '@shared/people'
import { api, type ApiClient, type Query } from '@/lib/api'
import { fetchAllPages } from '@/data/people/api'

const REGISTERS = '/v1/attendance/registers'

export function createAttendanceApi(client: ApiClient = api) {
  return {
    open: (query: OpenRegisterQuery) => client.get<ApiOpenRegister>(`${REGISTERS}/open`, { query: { ...query } as Query }),
    register: (id: string) => client.get<ApiRegister>(`${REGISTERS}/${id}`),
    /** Every register in the caller's scope between two dates (all pages). */
    registers: (query: Omit<RegisterListQuery, 'page' | 'limit'>) =>
      fetchAllPages((page, limit) => client.get<Page<ApiRegisterSummary>>(REGISTERS, { query: { ...query, page, limit } as Query })),
    submit: (body: SubmitRegisterBody, idempotencyKey: string) => client.post<ApiRegister>(REGISTERS, body, { idempotencyKey }),
    correct: (id: string, body: CorrectRegisterBody, idempotencyKey?: string) =>
      client.post<ApiRegister>(`${REGISTERS}/${id}/corrections`, body, { idempotencyKey }),
  }
}

export type AttendanceApi = ReturnType<typeof createAttendanceApi>

export const attendanceApi: AttendanceApi = createAttendanceApi()
