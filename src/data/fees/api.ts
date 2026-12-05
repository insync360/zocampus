// The fees calls now live in shared/api/endpoints/fees.ts (used by the web and the native app). This file keeps the
// web's singleton on the browser client, plus exportFile: a CSV/XML download that needs the browser's Blob.
import { createFeesApi as createShared } from '@shared/api/endpoints/fees'
import type { ExportBody } from '@shared/fee-reports'
import { api, type ApiClient } from '@/lib/api'

export function createFeesApi(client: ApiClient = api) {
  return {
    ...createShared(client),
    exportFile: (body: ExportBody) => client.postForFile('/v1/fees/exports', body),
  }
}

export type FeesApi = ReturnType<typeof createFeesApi>

export const feesApi: FeesApi = createFeesApi()
