// The HR calls now live in shared/api/endpoints/hr.ts (used by the web and the native app). This file keeps the web's
// singleton on the browser client and the browser's receipt upload (a Blob, through shared/api/upload.ts).
import { createHrApi as createShared, type HrApi } from '@shared/api/endpoints/hr'
import { putUpload, UploadError } from '@shared/api/upload'
import type { ClaimReceiptTicket } from '@shared/hr'
import { api, type ApiClient } from '@/lib/api'

export type { HrApi } from '@shared/api/endpoints/hr'

export function createHrApi(client: ApiClient = api): HrApi {
  return createShared(client)
}

export const hrApi: HrApi = createHrApi()

/** PUTs a claim's bill to its upload ticket's signed URL (S3, or the local store in development). */
export async function putClaimReceipt(ticket: ClaimReceiptTicket, file: Blob, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  try {
    await putUpload(fetchImpl, ticket, file)
  } catch (error) {
    if (error instanceof UploadError) throw new ClaimUploadError(error.status)
    throw error
  }
}

/** The bill's PUT was refused or failed: the claim was not submitted. Screens say so in the reader's language. */
export class ClaimUploadError extends Error {
  override name = 'ClaimUploadError'
  constructor(readonly status: number) {
    super(`The receipt could not be uploaded (${status}).`)
  }
}
