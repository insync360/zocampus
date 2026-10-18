// Documents for students and staff (Prompt 9): metadata rows in student_documents / staff_documents, files in the
// private store (src/storage). One row per document type per person. Uploading:
//   1. requestUpload: the row is found or created (a placeholder until a file arrives), a new upload id is made, and a
//      signed PUT link for the key schools/<school>/<owner>/<person>/<doc>/<upload id>/<file name>. Every upload has
//      its own key, so the object the row points at is never overwritten: an earlier file stays the document's file
//      (and what download serves) until the new upload is complete.
//   2. the app PUTs the file to the link.
//   3. completeUpload (with the upload id): the store must have the file at that key, with the size and type asked
//      for; then the row points at it. Files of uploads never completed stay unreferenced in the bucket (a lifecycle
//      rule on the bucket can expire them; infrastructure follow-up).
import { PHOTOGRAPH_WITHHELD, isPhotographDocument } from '@shared/privacy'
import { photographsAllowed } from '../privacy/consents'
import { sql } from 'drizzle-orm'
import type { ApiDocument, DocumentCompleteBody, DocumentUploadBody, DocumentUploadTicket } from '@shared/people'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { orderedUuidv7, uuidv7 } from '../lib/uuid'
import { documentKey, DOWNLOAD_LINK_SECONDS, UPLOAD_LINK_SECONDS, type FileStore } from '../storage/files'
import { lockSeries } from './common'
import { assertUploadedType } from '../storage/sniff'

export interface DocumentOwner {
  table: 'student_documents' | 'staff_documents'
  column: 'student_id' | 'staff_id'
  /** The key segment: schools/<school>/<students|staff>/... */
  keyPart: 'students' | 'staff'
  /** The audit entry's entity type. */
  entity: 'student_document' | 'staff_document'
}

export const STUDENT_DOCUMENTS: DocumentOwner = {
  table: 'student_documents',
  column: 'student_id',
  keyPart: 'students',
  entity: 'student_document',
}
export const STAFF_DOCUMENTS: DocumentOwner = {
  table: 'staff_documents',
  column: 'staff_id',
  keyPart: 'staff',
  entity: 'staff_document',
}

interface DocumentRow extends Record<string, unknown> {
  id: string
  owner_id: string
  doc_type: string
  file_name: string
  file_key: string | null
  content_type: string | null
  size_bytes: string | number | null
  masked_value: string | null
  uploaded_at: Date | string | null
}

const toDocument = (r: DocumentRow): ApiDocument => ({
  id: r.id,
  ownerId: r.owner_id,
  docType: r.doc_type,
  fileName: r.file_name,
  contentType: r.content_type,
  sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
  maskedValue: r.masked_value,
  uploadedAt: r.uploaded_at === null ? null : new Date(r.uploaded_at).toISOString(),
})

function columns(owner: DocumentOwner) {
  return sql`id, ${sql.identifier(owner.column)} AS owner_id, doc_type, file_name, file_key, content_type, size_bytes,
             masked_value, uploaded_at`
}

export async function listDocuments(scope: SchoolScope, owner: DocumentOwner, ownerId: string): Promise<ApiDocument[]> {
  const { rows } = await scope.tx.execute<DocumentRow>(
    sql`SELECT ${columns(owner)} FROM ${sql.identifier(owner.table)}
         WHERE ${sql.identifier(owner.column)} = ${ownerId} ORDER BY doc_type, id`,
  )
  return rows.map(toDocument)
}

async function findDocument(scope: SchoolScope, owner: DocumentOwner, ownerId: string, documentId: string) {
  const { rows } = await scope.tx.execute<DocumentRow>(
    sql`SELECT ${columns(owner)} FROM ${sql.identifier(owner.table)}
         WHERE id = ${documentId} AND ${sql.identifier(owner.column)} = ${ownerId}`,
  )
  return rows[0] ?? null
}

/** Finds or creates the person's row for this document type and signs an upload link for the new file. */
export async function requestUpload(
  scope: SchoolScope,
  owner: DocumentOwner,
  ownerId: string,
  body: DocumentUploadBody,
  deps: { clock: Clock; files: FileStore },
): Promise<DocumentUploadTicket> {
  // One row per type per person (student_documents has a unique key; staff_documents predates it): serialise.
  await lockSeries(scope, `people.documents.${ownerId}`)
  const { rows } = await scope.tx.execute<DocumentRow>(
    sql`SELECT ${columns(owner)} FROM ${sql.identifier(owner.table)}
         WHERE ${sql.identifier(owner.column)} = ${ownerId} AND doc_type = ${body.docType}
         ORDER BY uploaded_at DESC NULLS LAST, id LIMIT 1`,
  )
  let row = rows[0]
  if (!row) {
    const id = uuidv7(deps.clock.now().getTime())
    const inserted = await scope.tx.execute<DocumentRow>(
      sql`INSERT INTO ${sql.identifier(owner.table)} (id, school_id, ${sql.identifier(owner.column)}, doc_type, file_name)
          VALUES (${id}, ${scope.schoolId}, ${ownerId}, ${body.docType}, ${body.fileName})
          RETURNING ${columns(owner)}`,
    )
    row = inserted.rows[0]!
  }
  // Ordered: completing an older ticket after a newer one must never roll the document back (completeUpload).
  const uploadId = orderedUuidv7(deps.clock.now().getTime())
  const key = documentKey(scope.schoolId, owner.keyPart, ownerId, row.id, uploadId, body.fileName)
  const upload = await deps.files.presignPut({
    key,
    contentType: body.contentType,
    sizeBytes: body.sizeBytes,
    expiresInSeconds: UPLOAD_LINK_SECONDS,
  })
  return {
    document: toDocument(row),
    upload: {
      uploadId,
      method: 'PUT',
      url: upload.url,
      headers: upload.headers,
      expiresAt: upload.expiresAt.toISOString(),
    },
  }
}

/** Records an uploaded file once the store has it. Returns the document before and after. */
export async function completeUpload(
  scope: SchoolScope,
  owner: DocumentOwner,
  ownerId: string,
  documentId: string,
  body: DocumentCompleteBody,
  deps: { clock: Clock; files: FileStore },
): Promise<{ before: ApiDocument; after: ApiDocument }> {
  const row = await findDocument(scope, owner, ownerId, documentId)
  if (!row) throw new AppError('not_found', 'No such document.')
  if (row.doc_type !== body.docType) throw new AppError('bad_request', 'That upload was for another document.')
  const key = documentKey(scope.schoolId, owner.keyPart, ownerId, documentId, body.uploadId, body.fileName)
  const stored = await deps.files.head(key)
  if (!stored) throw new AppError('conflict', 'The file has not arrived yet. Upload it, then try again.')
  if (stored.sizeBytes !== body.sizeBytes || (stored.contentType && stored.contentType !== body.contentType)) {
    throw new AppError('bad_request', 'The uploaded file does not match what was described.')
  }
  await assertUploadedType(deps.files, key, body.contentType)
  const { rows } = await scope.tx.execute<DocumentRow>(
    sql`UPDATE ${sql.identifier(owner.table)}
           SET file_name = ${body.fileName}, file_key = ${key}, content_type = ${body.contentType},
               size_bytes = ${body.sizeBytes}, masked_value = ${body.maskedValue ?? row.masked_value},
               uploaded_at = ${deps.clock.now().toISOString()}
         WHERE id = ${documentId}
           -- Never back to an older upload: upload ids are UUID v7 (time-ordered), and the current file's id is the
           -- key's sixth segment (seeded keys have none and may be replaced).
           AND (file_key IS NULL OR file_key NOT LIKE ${`schools/${scope.schoolId}/${owner.keyPart}/${ownerId}/${documentId}/%/%`}
                OR split_part(file_key, '/', 6) COLLATE "C" < ${body.uploadId.toLowerCase()} COLLATE "C")
     RETURNING ${columns(owner)}`,
  )
  if (!rows[0]) throw new AppError('conflict', 'A newer upload of this document is already complete.')
  return { before: toDocument(row), after: toDocument(rows[0]) }
}

/** A short-lived download link for an uploaded document. */
export async function downloadLink(
  scope: SchoolScope,
  owner: DocumentOwner,
  ownerId: string,
  documentId: string,
  files: FileStore,
): Promise<{ url: string; expiresAt: string }> {
  const row = await findDocument(scope, owner, ownerId, documentId)
  if (!row?.file_key) throw new AppError('not_found', 'That document has no file yet.')
  // Prompt 35 (CMP-1): a photograph of a student is shown to nobody unless a guardian has agreed to photographs and
  // none has said no. The document stays on file (the list still shows it); only the picture is withheld.
  if (
    owner.keyPart === 'students' &&
    isPhotographDocument(row.doc_type) &&
    !(await photographsAllowed(scope, ownerId))
  ) {
    throw new AppError('forbidden', PHOTOGRAPH_WITHHELD)
  }
  const link = await files.presignGet({
    key: row.file_key,
    fileName: row.file_name,
    contentType: row.content_type,
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  return { url: link.url, expiresAt: link.expiresAt.toISOString() }
}
