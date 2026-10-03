// Rows in the import tables (Prompt 10: import_batches, import_rows, import_records) for a leak-suite school, written
// as the API writes them: inside withSchool, as app_user.
import { sql } from 'drizzle-orm'
import { importBatches, importRecords, importRows } from '../../../db/imports-schema'
import type { Database } from '../../../db/pool'
import { withSchool } from '../../../db/school-scope'
import { uuidv7 } from '../../../lib/uuid'

export async function loadImportFixture(app: Database, schoolId: string, userId: string): Promise<{ batchId: string }> {
  const batchId = uuidv7()
  await withSchool(app, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string }>(sql`SELECT id FROM students ORDER BY id LIMIT 1`)
    await tx.insert(importBatches).values({
      id: batchId,
      schoolId,
      kind: 'students',
      status: 'committed',
      fileName: 'students.csv',
      fileKey: `schools/${schoolId}/imports/${batchId}/students.csv`,
      contentType: 'text/csv',
      sizeBytes: 120,
      totalRows: 1,
      newRows: 1,
      existingRows: 0,
      errorRows: 0,
      createdBy: userId,
      committedBy: userId,
      committedAt: new Date(),
    })
    await tx.insert(importRows).values({ schoolId, batchId, rowNo: 2, status: 'new', cells: { firstName: 'Asha' } })
    await tx
      .insert(importRecords)
      .values({ schoolId, batchId, rowNo: 2, entityTable: 'students', entityId: rows[0]!.id })
  })
  return { batchId }
}
