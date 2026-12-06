// The attendance register calls now live in shared/api/endpoints/attendance.ts (used by the web and the native app).
// This file keeps the web's singleton on the browser client, so the screens' imports don't change.
import { createAttendanceApi as createShared, type AttendanceApi } from '@shared/api/endpoints/attendance'
import { api, type ApiClient } from '@/lib/api'

export type { AttendanceApi } from '@shared/api/endpoints/attendance'

export function createAttendanceApi(client: ApiClient = api): AttendanceApi {
  return createShared(client)
}

export const attendanceApi: AttendanceApi = createAttendanceApi()
