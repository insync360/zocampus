// The people calls now live in shared/api/endpoints/people.ts (used by the web and the native app), with
// fetchAllPages. This file keeps the web's singleton on the browser client and the browser-only upload helper.
import { createPeopleApi as createShared, type PeopleApi } from '@shared/api/endpoints/people'
import type { DocumentUploadTicket } from '@shared/people'
import { api, type ApiClient } from '@/lib/api'

export { fetchAllPages, type PeopleApi } from '@shared/api/endpoints/people'

export function createPeopleApi(client: ApiClient = api): PeopleApi {
  return createShared(client)
}

export const peopleApi: PeopleApi = createPeopleApi()

/** PUTs a file to an upload ticket's signed URL (S3, or the local store in development). */
export async function putFile(ticket: DocumentUploadTicket, file: Blob, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const response = await fetchImpl(ticket.upload.url, { method: ticket.upload.method, headers: ticket.upload.headers, body: file })
  if (!response.ok) throw new Error(`Upload failed (${response.status})`)
}
