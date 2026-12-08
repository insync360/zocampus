// Visit photos (native app Phase 4, lane A2): the child's photo a field person takes at a family's door, with the
// parent's recorded consent. Like a claim's bill (src/hr/claims.ts), the file never passes through the API:
//   1. requestVisitPhotoUpload: a new upload id and a signed PUT link for
//      schools/<school>/admissions/<visitor's staff id>/<upload id>.jpg, bound to image/jpeg and the size asked for
//      (at most VISIT_PHOTO_MAX_BYTES);
//   2. the app PUTs the photo (from its outbox, maybe much later: the link lasts UPLOAD_LINK_SECONDS, and the app asks
//      for a new one when it has expired);
//   3. the visit names the upload: the API rebuilds the key from the school, the visitor and the upload id (never from
//      the request), checks the store holds a JPEG of an allowed size there, and records the key.
// So a visit can only ever point at a photo its own visitor uploaded, in its own school. Viewing is a 5-minute signed
// link for someone with admissions.visits.view (never front office), audited.
import { sql } from 'drizzle-orm'
import {
  VISIT_PHOTO_MAX_BYTES,
  VISIT_PHOTO_TYPES,
  type VisitPhotoLink,
  type VisitUploadRequest,
  type VisitUploadTicket,
} from '@shared/admissions-field'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { orderedUuidv7 } from '../lib/uuid'
import { DOWNLOAD_LINK_SECONDS, UPLOAD_LINK_SECONDS, type FileStore } from '../storage/files'
import { assertUploadedType } from '../storage/sniff'

/** Where every visit photo of a school lives (inside the school's own prefix, so offboarding and exports reach it). */
export function visitPhotoPrefix(schoolId: string): string {
  return `schools/${schoolId}/admissions/`
}

/** Where one upload of a visit photo lives: inside the school's prefix, under the visitor. */
export function visitPhotoKey(schoolId: string, staffId: string, uploadId: string): string {
  return `${visitPhotoPrefix(schoolId)}${staffId.toLowerCase()}/${uploadId.toLowerCase()}.jpg`
}

/** POST /visits/upload: nothing is written; the ticket is a link bound to this visitor, the type and the size. */
export async function requestVisitPhotoUpload(
  schoolId: string,
  staffId: string,
  input: VisitUploadRequest,
  deps: { clock: Clock; files: FileStore },
): Promise<VisitUploadTicket> {
  const uploadId = orderedUuidv7(deps.clock.now().getTime())
  const key = visitPhotoKey(schoolId, staffId, uploadId)
  const upload = await deps.files.presignPut({
    key,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresInSeconds: UPLOAD_LINK_SECONDS,
  })
  return {
    uploadId,
    method: 'PUT',
    url: upload.url,
    headers: upload.headers,
    key,
    expiresAt: upload.expiresAt.toISOString(),
  }
}

/**
 * The stored photo a visit names: it must be in the store under the visitor's own upload, a JPEG (by its bytes) of an
 * allowed size, and not already another visit's. 409 conflict while it hasn't arrived (the app uploads, then retries).
 */
export async function verifiedVisitPhoto(
  scope: SchoolScope,
  staffId: string,
  uploadId: string,
  files: FileStore,
): Promise<string> {
  const key = visitPhotoKey(scope.schoolId, staffId, uploadId)
  // Held until the visit commits: the orphan sweep takes the same lock, so it can't delete the photo mid-save.
  await lockPhoto(scope, key)
  const stored = await files.head(key)
  if (!stored) {
    throw new AppError('conflict', 'The photo has not arrived yet. Upload it, then try again.', {
      details: { reason: 'photo_missing' },
    })
  }
  if (
    stored.sizeBytes < 1 ||
    stored.sizeBytes > VISIT_PHOTO_MAX_BYTES ||
    (stored.contentType && !(VISIT_PHOTO_TYPES as readonly string[]).includes(stored.contentType))
  ) {
    throw new AppError('bad_request', 'The uploaded photo is not a JPEG of at most 1 MB.')
  }
  await assertUploadedType(files, key, 'image/jpeg')
  const { rows } = await scope.tx.execute(sql`SELECT 1 FROM admission_visits WHERE photo_key = ${key} LIMIT 1`)
  if (rows.length) throw new AppError('conflict', 'That photo belongs to another visit.')
  return key
}

/** The transaction-scoped lock on one photo (the visit that names it, and the orphan sweep). */
export async function lockPhoto({ tx, schoolId }: SchoolScope, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`admission_photo:${schoolId}:${key}`}, 0))`)
}

/** A 5-minute link to a visit's photo (the route decides who may ask, and audits it). 404 when it has none. */
export async function visitPhotoLink(scope: SchoolScope, visitId: string, files: FileStore): Promise<VisitPhotoLink> {
  const { rows } = await scope.tx.execute<{ photo_key: string | null }>(
    sql`SELECT photo_key FROM admission_visits WHERE id = ${visitId}::uuid`,
  )
  const key = rows[0]?.photo_key
  // The key was built by this server; refuse anything that isn't under this school's visit photos.
  if (!key || !key.startsWith(visitPhotoPrefix(scope.schoolId))) {
    throw new AppError('not_found', 'This visit has no photo.')
  }
  const link = await files.presignGet({
    key,
    fileName: `visit-${visitId}.jpg`,
    contentType: 'image/jpeg',
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  return { url: link.url, expiresAt: link.expiresAt.toISOString() }
}
