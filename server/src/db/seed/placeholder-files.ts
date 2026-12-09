// Development only: the seed's documents (staff and student, the bills of seeded claims, and admissions visit photos) have storage keys but no files, so downloading one gave
// a dead link. With the local file store, `npm run db:seed` writes a small placeholder at each seeded key (a one-page
// PDF, or a 1×1 PNG for images), in the layout LocalFileStore reads, and never replaces a file already there (an
// upload made since, or a placeholder from an earlier run). On S3 environments (staging, production) it does nothing:
// the seed never writes to a bucket.
import { sql } from 'drizzle-orm'
import type { Database } from '../pool'
import { withSchool } from '../school-scope'
import { systemClock } from '../../lib/clock'
import { LocalFileStore } from '../../storage/local'
import { localFilesDir } from '../../storage'
import { isSafeKey } from '../../storage/files'

/** Whether this seed run may write placeholders: a local database, outside production, with the local file store. */
export function placeholderFilesDir(env: {
  nodeEnv: string | undefined
  onRds: boolean
  remote: boolean
  fileStore: string | undefined
  filesBucket: string | undefined
  filesDir: string | undefined
}): string | null {
  if (env.nodeEnv !== 'development' && env.nodeEnv !== 'test') return null
  if (env.onRds || env.remote) return null
  if (env.fileStore === 's3' || (!env.fileStore && env.filesBucket)) return null
  return localFilesDir(env.filesDir)
}

// The smallest well-formed one-page PDF, with a line of text.
const PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 66 >> stream
BT /F1 18 Tf 72 760 Td (ZoCampus demo document: placeholder) Tj ET
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R >>
%%EOF
`
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

// An 8×8 JPEG in the Admissions colour: a visit photo's placeholder (the photo endpoint signs a link to it).
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYU' +
    'GBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIAAgD' +
    'ASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKB' +
    'kaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZ' +
    'mqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQF' +
    'BgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5' +
    'OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX' +
    '2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDwyiiiv6IP6TP/2Q==',
  'base64',
)

/** Writes a placeholder for every uploaded document of the school that has no file yet. */
export async function writePlaceholderFiles(
  app: Database,
  schoolId: string,
  dir: string,
): Promise<{ written: number; kept: number; skipped: number }> {
  const { rows } = await withSchool(app, schoolId, ({ tx }) =>
    tx.execute<{ file_key: string; content_type: string | null }>(
      sql`SELECT file_key, content_type FROM staff_documents WHERE file_key IS NOT NULL
          UNION ALL
          SELECT file_key, content_type FROM student_documents WHERE file_key IS NOT NULL
          UNION ALL
          -- Prompt 28: the bills of the seeded reimbursement claims.
          SELECT receipt_key, receipt_type FROM staff_claims WHERE receipt_key IS NOT NULL
          UNION ALL
          -- Native app Phase 4: the photos of the seeded admissions visits (./admissions-demo), always JPEGs.
          SELECT photo_key, 'image/jpeg' FROM admission_visits
           WHERE photo_key IS NOT NULL AND photo_deleted_at IS NULL`,
    ),
  )
  const store = new LocalFileStore(dir, systemClock)
  let written = 0
  let skipped = 0
  for (const row of rows) {
    if (!isSafeKey(row.file_key)) {
      skipped++ // never outside the files directory
      continue
    }
    const image = row.content_type?.startsWith('image/') ?? false
    const contentType = row.content_type ?? 'application/pdf'
    const bytes = contentType === 'image/jpeg' ? JPEG : image ? PNG : Buffer.from(PDF)
    if (await store.ensureFile(row.file_key, contentType, bytes)) written++
  }
  return { written, kept: rows.length - written - skipped, skipped }
}
