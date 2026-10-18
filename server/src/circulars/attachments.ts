// A circular's attachment in the private file store (Prompt 22, through Prompt 9's FileStore). The file never passes
// through the API:
//   1. requestAttachmentUpload: a new upload id and a signed PUT link for schools/<school>/circulars/<upload>/<name>;
//   2. the app PUTs the file;
//   3. the circular names the upload (uploadId, file name, type, size) when it is created: the API rebuilds the key
//      from the school and the upload (never from the request), checks the store has exactly that file, and records it.
// Downloads are short-lived signed links, only for someone allowed to read the circular (routes/circulars.ts).
import type { AttachmentUploadTicket, CircularAttachmentInput } from '@shared/circulars'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { orderedUuidv7 } from '../lib/uuid'
import { DOWNLOAD_LINK_SECONDS, safeFileName, UPLOAD_LINK_SECONDS, type FileStore } from '../storage/files'
import { assertUploadedType } from '../storage/sniff'

/** Where one upload of a circular's attachment lives. */
export function attachmentKey(schoolId: string, uploadId: string, fileName: string): string {
  return `schools/${schoolId}/circulars/${uploadId.toLowerCase()}/${safeFileName(fileName)}`
}

export async function requestAttachmentUpload(
  schoolId: string,
  input: Omit<CircularAttachmentInput, 'uploadId'>,
  deps: { clock: Clock; files: FileStore },
): Promise<AttachmentUploadTicket> {
  const uploadId = orderedUuidv7(deps.clock.now().getTime())
  const upload = await deps.files.presignPut({
    key: attachmentKey(schoolId, uploadId, input.fileName),
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresInSeconds: UPLOAD_LINK_SECONDS,
  })
  return {
    uploadId,
    method: 'PUT',
    url: upload.url,
    headers: upload.headers,
    expiresAt: upload.expiresAt.toISOString(),
  }
}

/** The stored file for an upload the circular names, checked against what it says it is. */
export async function verifiedAttachment(
  schoolId: string,
  input: CircularAttachmentInput,
  files: FileStore,
): Promise<{ key: string; name: string; type: string; size: number }> {
  const key = attachmentKey(schoolId, input.uploadId, input.fileName)
  const stored = await files.head(key)
  if (!stored) throw new AppError('conflict', 'The attachment has not arrived yet. Upload it, then try again.')
  if (stored.sizeBytes !== input.sizeBytes || (stored.contentType && stored.contentType !== input.contentType)) {
    throw new AppError('bad_request', 'The uploaded attachment does not match what was described.')
  }
  await assertUploadedType(files, key, input.contentType)
  return { key, name: input.fileName, type: input.contentType, size: input.sizeBytes }
}

export async function attachmentLink(
  files: FileStore,
  row: { attachment_key: string | null; attachment_name: string | null; attachment_type: string | null },
): Promise<{ url: string; expiresAt: string }> {
  if (!row.attachment_key || !row.attachment_name) throw new AppError('not_found', 'This circular has no file.')
  const link = await files.presignGet({
    key: row.attachment_key,
    fileName: row.attachment_name,
    contentType: row.attachment_type,
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  return { url: link.url, expiresAt: link.expiresAt.toISOString() }
}
