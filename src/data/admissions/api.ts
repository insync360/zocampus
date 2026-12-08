// Admissions field visits (native app Phase 4): the website's calls to /v1/admissions. The calls live in
// shared/api/endpoints/admissions.ts (used by the web and the native app); this file keeps the web's singleton on the
// browser client, as src/data/attendance/api.ts does.
import { createAdmissionsApi as createShared, type AdmissionsApi } from '@shared/api/endpoints/admissions'
import { api, type ApiClient } from '@/lib/api'

export type { AdmissionsApi } from '@shared/api/endpoints/admissions'

export function createAdmissionsApi(client: ApiClient = api): AdmissionsApi {
  return createShared(client)
}

export const admissionsApi: AdmissionsApi = createAdmissionsApi()
