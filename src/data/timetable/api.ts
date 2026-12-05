// The timetable calls now live in shared/api/endpoints/timetable.ts (used by the web and the native app). This file
// keeps the web's singleton on the browser client, so the screens' imports don't change.
import { createTimetableApi as createShared, type TimetableApi } from '@shared/api/endpoints/timetable'
import { api, type ApiClient } from '@/lib/api'

export type { Range, TimetableApi } from '@shared/api/endpoints/timetable'

export function createTimetableApi(client: ApiClient = api): TimetableApi {
  return createShared(client)
}

export const timetableApi: TimetableApi = createTimetableApi()
