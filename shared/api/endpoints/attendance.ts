// Moved from src/data/attendance/api.ts (native app Phase 2): the web and the app call the attendance register API
// through the same factory. The contract is shared/attendance.ts; the server is server/src/routes/attendance.ts. Writes
// carry an Idempotency-Key: a submission keeps one key for every resend, so the server makes the register once.
import type {
  ApiOpenRegister,
  ApiRegister,
  ApiRegisterSummary,
  CorrectRegisterBody,
  OpenRegisterQuery,
  RegisterListQuery,
  SubmitRegisterBody,
} from '../../attendance'
import type { Page } from '../../people'
import type { Query } from '../client'
import type { EndpointClient } from './client'
import { fetchAllPages } from './people'

const REGISTERS = '/v1/attendance/registers'

export function createAttendanceApi(client: EndpointClient) {
  return {
    open: (query: OpenRegisterQuery) =>
      client.get<ApiOpenRegister>(`${REGISTERS}/open`, { query: { ...query } as Query }),
    register: (id: string) => client.get<ApiRegister>(`${REGISTERS}/${id}`),
    /** Every register in the caller's scope between two dates (all pages). */
    registers: (query: Omit<RegisterListQuery, 'page' | 'limit'>) =>
      fetchAllPages((page, limit) =>
        client.get<Page<ApiRegisterSummary>>(REGISTERS, { query: { ...query, page, limit } as Query }),
      ),
    /**
     * `currentYear`: a register saved on the phone earlier and sent now (the offline queue) belongs to the current
     * year, whatever year is being looked at when the connection returns (Prompt 34).
     */
    submit: (body: SubmitRegisterBody, idempotencyKey: string, options: { currentYear?: boolean } = {}) =>
      client.post<ApiRegister>(REGISTERS, body, {
        idempotencyKey,
        ...(options.currentYear ? { currentYear: true } : {}),
      }),
    correct: (id: string, body: CorrectRegisterBody, idempotencyKey?: string) =>
      client.post<ApiRegister>(`${REGISTERS}/${id}/corrections`, body, { idempotencyKey }),
  }
}

export type AttendanceApi = ReturnType<typeof createAttendanceApi>
