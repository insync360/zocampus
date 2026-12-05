// The attendance office calls now live in shared/api/endpoints/office.ts (used by the web and the native app). This
// file keeps the web's singleton on the browser client, so the screens' imports don't change.
import { createOfficeApi as createShared, type OfficeApi } from '@shared/api/endpoints/office'
import { api, type ApiClient } from '@/lib/api'

export type { OfficeApi } from '@shared/api/endpoints/office'

export function createOfficeApi(client: ApiClient = api): OfficeApi {
  return createShared(client)
}

export const officeApi: OfficeApi = createOfficeApi()
