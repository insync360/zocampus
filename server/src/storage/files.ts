// File storage for documents (Prompt 9). Files never pass through the API: the app asks for a short-lived signed
// link, uploads straight to it (PUT), then tells the API the upload is complete, and the API checks the file is there
// (head) before recording it. Downloads are signed links too. The bucket is private; nothing is ever public.
//
//   S3FileStore     staging and production: the private S3 bucket (FILES_BUCKET), SigV4-signed links (storage/s3.ts)
//   LocalFileStore  development and tests: files on disk, HMAC-signed links to /api/dev/files/<token> (storage/local.ts)
//
// Keys are derived from the record, never from the request: schools/<school>/<students|staff>/<owner>/<doc>/<upload>/<name>,
// so a link can only ever reach the file of the document it was made for.

export interface PresignedUpload {
  url: string
  /** Headers the PUT must carry exactly as given (they are part of the signature). */
  headers: Record<string, string>
  expiresAt: Date
}

export interface PresignedDownload {
  url: string
  expiresAt: Date
}

export interface StoredFile {
  sizeBytes: number
  contentType: string | null
}

export interface FileStore {
  readonly kind: 'local' | 's3'
  /** A link that accepts one PUT of exactly this type and size until it expires. */
  presignPut(input: {
    key: string
    contentType: string
    sizeBytes: number
    expiresInSeconds: number
  }): Promise<PresignedUpload>
  /** A link that downloads the file (as an attachment called fileName) until it expires. */
  presignGet(input: {
    key: string
    fileName: string
    contentType?: string | null
    expiresInSeconds: number
  }): Promise<PresignedDownload>
  /** The file's size and type, or null when nothing is stored under the key. */
  head(key: string): Promise<StoredFile | null>
  /**
   * The file's bytes, for the server's own use (imports read an uploaded sheet), or null when nothing is stored there.
   * Refuses (FileTooLargeError) a file over maxBytes without reading more than that.
   */
  getBytes(key: string, maxBytes: number): Promise<Uint8Array | null>
  /** The file's first `count` bytes (fewer for a shorter file), or null when nothing is stored there (storage/sniff.ts). */
  firstBytes(key: string, count: number): Promise<Uint8Array | null>
  /**
   * Stores a file the server itself made (a data export, Prompt 35) from its own disk, replacing anything under the
   * key. Everything people upload still goes through presignPut.
   */
  putFile(input: { key: string; path: string; sizeBytes: number; contentType: string }): Promise<void>
  /** Removes the file. True when something was there; a missing file is not an error. */
  delete(key: string): Promise<boolean>
  /** Every file under a prefix that ends with '/' (schools/<school>/), a page at a time. */
  list(prefix: string): AsyncIterable<StoredObject>
  close?(): Promise<void>
}

export interface StoredObject {
  key: string
  sizeBytes: number
}

/** A prefix is a safe key followed by a slash: nothing can list or delete above a school's own folder by accident. */
export function isSafePrefix(prefix: string): boolean {
  return prefix.endsWith('/') && isSafeKey(prefix.slice(0, -1))
}

/** Everything a school has in the store. */
export function schoolPrefix(schoolId: string): string {
  return `schools/${schoolId}/`
}

/** Where a data export's zip files live: schools/<school>/exports/<export>/<file name>. */
export function exportFileKey(schoolId: string, exportId: string, fileName: string): string {
  return `schools/${schoolId}/exports/${exportId}/${safeFileName(fileName)}`
}

/** Where a signed paper consent form lives: schools/<school>/consents/<upload>/<file name>. */
export function consentFormKey(schoolId: string, uploadId: string, fileName: string): string {
  return `schools/${schoolId}/consents/${uploadId}/${safeFileName(fileName)}`
}

export class FileTooLargeError extends Error {
  override name = 'FileTooLargeError'
}

/** How long signed links last. */
export const UPLOAD_LINK_SECONDS = 15 * 60
export const DOWNLOAD_LINK_SECONDS = 5 * 60

/** A file name safe for a storage key and a Content-Disposition header: letters, digits, dot, dash, underscore. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[.-]+|-+$/g, '')
    .slice(0, 100)
  return cleaned || 'file'
}

/**
 * Where one upload of a document's file lives. Each upload has its own id, so a new upload never overwrites the file
 * the document points at; deterministic, so the upload and its completion agree without storing anything first.
 */
export function documentKey(
  schoolId: string,
  owner: 'students' | 'staff',
  ownerId: string,
  documentId: string,
  uploadId: string,
  fileName: string,
): string {
  return `schools/${schoolId}/${owner}/${ownerId}/${documentId}/${uploadId}/${safeFileName(fileName)}`
}

/** Every key segment is plain (no '..', no slashes inside, no encoding needed in a URL path). */
export function isSafeKey(key: string): boolean {
  const parts = key.split('/')
  return parts.length > 1 && parts.every((p) => /^[A-Za-z0-9._-]{1,120}$/.test(p) && p !== '.' && p !== '..')
}

/** Where an import's uploaded sheet lives: schools/<school>/imports/<batch>/<file name>. One file per batch. */
export function importFileKey(schoolId: string, batchId: string, fileName: string): string {
  return `schools/${schoolId}/imports/${batchId}/${safeFileName(fileName)}`
}
