// Calls for Prompt 14's attendance API: the daily view, the console's Today, head counts, the corrections audit, student
// leave and staff check-ins. The contract is shared/attendance-office.ts; the server is server/src/routes/
// attendance-office.ts, attendance-leave.ts and staff-attendance.ts. Writes carry an Idempotency-Key and the CSRF
// header (src/lib/api.ts).
import type {
  ApiAttendanceOverview,
  ApiCorrectionEntry,
  ApiHeadcount,
  ApiLeaveRequest,
  ApiSectionMonth,
  ApiStaffDay,
  ApiStudentDays,
  ApplyLeaveBody,
  DecideLeaveBody,
  LeaveListQuery,
  RecordHeadcountBody,
  StaffDayEntryBody,
} from '@shared/attendance-office'
import type { Page } from '@shared/people'
import { api, type ApiClient, type Query } from '@/lib/api'
import { fetchAllPages } from '@/data/people/api'

const BASE = '/v1/attendance'

export function createOfficeApi(client: ApiClient = api) {
  return {
    overview: (date: string) => client.get<ApiAttendanceOverview>(`${BASE}/overview`, { query: { date } }),
    sectionMonth: (sectionId: string, month: string) => client.get<ApiSectionMonth>(`${BASE}/sections/${sectionId}/month`, { query: { month } }),
    studentDays: (studentId: string, from: string, to: string) => client.get<ApiStudentDays>(`${BASE}/students/${studentId}/days`, { query: { from, to } }),
    recordHeadcount: (body: RecordHeadcountBody, idempotencyKey?: string) => client.put<ApiHeadcount>(`${BASE}/headcounts`, body, { idempotencyKey }),
    /** Every correction to registers dated between two dates (all pages). */
    corrections: (from: string, to: string) =>
      fetchAllPages((page, limit) => client.get<Page<ApiCorrectionEntry>>(`${BASE}/corrections`, { query: { from, to, page, limit } })),
    /** Every leave request in the caller's scope (all pages). */
    leave: (query: Omit<LeaveListQuery, 'page' | 'limit'> = {}) =>
      fetchAllPages((page, limit) => client.get<Page<ApiLeaveRequest>>(`${BASE}/leave`, { query: { ...query, page, limit } as Query })),
    applyLeave: (body: ApplyLeaveBody, idempotencyKey?: string) => client.post<ApiLeaveRequest>(`${BASE}/leave`, body, { idempotencyKey }),
    decideLeave: (id: string, body: DecideLeaveBody, idempotencyKey?: string) => client.post<ApiLeaveRequest>(`${BASE}/leave/${id}/decision`, body, { idempotencyKey }),
    staffDays: (from: string, to: string, staffId?: string) =>
      client.get<{ items: ApiStaffDay[] }>(`${BASE}/staff-days`, { query: { from, to, ...(staffId ? { staffId } : {}) } }),
    myStaffDays: (from: string, to: string) => client.get<{ items: ApiStaffDay[] }>(`${BASE}/staff-days/me`, { query: { from, to } }),
    checkIn: (date: string, idempotencyKey?: string) => client.post<ApiStaffDay>(`${BASE}/staff-days/me/check-in`, { date }, { idempotencyKey }),
    checkOut: (date: string, idempotencyKey?: string) => client.post<ApiStaffDay>(`${BASE}/staff-days/me/check-out`, { date }, { idempotencyKey }),
    recordStaffDay: (staffId: string, date: string, body: StaffDayEntryBody, idempotencyKey?: string) =>
      client.put<ApiStaffDay>(`${BASE}/staff-days/${staffId}/${date}`, body, { idempotencyKey }),
  }
}

export type OfficeApi = ReturnType<typeof createOfficeApi>

export const officeApi: OfficeApi = createOfficeApi()
