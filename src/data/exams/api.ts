// The exams calls now live in shared/api/endpoints/exams.ts (used by the web and the native app). This file keeps the
// web's singleton on the browser client, so the screens' imports don't change.
import { createExamsApi as createShared, type ExamsApi } from '@shared/api/endpoints/exams'
import { api, type ApiClient } from '@/lib/api'

export type { ExamsApi } from '@shared/api/endpoints/exams'

export function createExamsApi(client: ApiClient = api): ExamsApi {
  return createShared(client)
}

export const examsApi: ExamsApi = createExamsApi()
