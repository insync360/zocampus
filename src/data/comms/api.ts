// The circulars, templates and calendar calls now live in shared/api/endpoints/comms.ts (used by the web and the
// native app). This file keeps the web's singleton on the browser client and the browser-only upload helper.
import { createCommsApi as createShared, type CommsApi } from '@shared/api/endpoints/comms'
import type { AttachmentUploadTicket } from '@shared/circulars'
import { api, type ApiClient } from '@/lib/api'

export type { CommsApi } from '@shared/api/endpoints/comms'

export function createCommsApi(client: ApiClient = api): CommsApi {
  return createShared(client)
}

export const commsApi: CommsApi = createCommsApi()

/** PUTs an attachment to its upload ticket's signed URL (S3, or the local store in development). */
export async function putAttachment(ticket: AttachmentUploadTicket, file: Blob, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const response = await fetchImpl(ticket.url, { method: ticket.method, headers: ticket.headers, body: file })
  if (!response.ok) throw new Error(`The attachment could not be uploaded (${response.status}).`)
}
