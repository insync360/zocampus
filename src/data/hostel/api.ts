// Hostel layout: the website's calls to /v1/hostel (shared/api/endpoints/hostel.ts), on the browser client.
import { createHostelApi as createShared, type HostelApi } from '@shared/api/endpoints/hostel'
import { api, type ApiClient } from '@/lib/api'

export type { HostelApi } from '@shared/api/endpoints/hostel'

export function createHostelApi(client: ApiClient = api): HostelApi {
  return createShared(client)
}

export const hostelApi: HostelApi = createHostelApi()
