// The homework and syllabus calls now live in shared/api/endpoints/learning.ts (used by the web and the native app).
// This file keeps the web's singleton on the browser client and the browser-only upload helper.
import { createLearningApi as createShared, type LearningApi } from '@shared/api/endpoints/learning'
import { putUpload, UploadError } from '@shared/api/upload'
import type { HomeworkUploadTicket } from '@shared/learning'
import { api, type ApiClient } from '@/lib/api'

export type { LearningApi } from '@shared/api/endpoints/learning'

export function createLearningApi(client: ApiClient = api): LearningApi {
  return createShared(client)
}

export const learningApi: LearningApi = createLearningApi()

/** PUTs an attachment to its upload ticket's signed URL (S3, or the local store in development). */
export async function putHomeworkFile(ticket: HomeworkUploadTicket, file: Blob, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  try {
    await putUpload(fetchImpl, ticket, file)
  } catch (error) {
    if (error instanceof UploadError) throw new Error(`The attachment could not be uploaded (${error.status}).`)
    throw error
  }
}
