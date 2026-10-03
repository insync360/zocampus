// The import tables (migration 0009): batches, their checked rows and the records a commit created. Every function
// takes a SchoolScope, so RLS limits it to the session's school.
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm'
import type {
  ApiImportBatch,
  ApiImportRow,
  ImportColumn,
  ImportKind,
  ImportMapping,
  ImportStatus,
} from '@shared/imports'
import type { ImportRowResult, RawImportRow } from '@shared/import-rules'
import { importBatches, importRecords, importRows } from '../db/imports-schema'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'

export type BatchRow = typeof importBatches.$inferSelect

/** Serialises the work on one batch (its steps, commit and undo) for the rest of the transaction. */
export async function lockBatch({ tx }: SchoolScope, batchId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('imports.batch'), hashtext(${batchId}))`)
}

export async function insertBatch(
  { tx, schoolId }: SchoolScope,
  batch: {
    id: string
    kind: ImportKind
    fileName: string
    fileKey: string
    contentType: string
    sizeBytes: number
    createdBy: string
  },
): Promise<BatchRow> {
  const [row] = await tx
    .insert(importBatches)
    .values({ ...batch, schoolId, status: 'uploading' })
    .returning()
  return row!
}

export async function findBatch({ tx }: SchoolScope, id: string, kind?: ImportKind): Promise<BatchRow | null> {
  const [row] = await tx
    .select()
    .from(importBatches)
    .where(kind ? and(eq(importBatches.id, id), eq(importBatches.kind, kind)) : eq(importBatches.id, id))
  return row ?? null
}

export async function listBatches({ tx }: SchoolScope, kind: ImportKind, limit: number): Promise<BatchRow[]> {
  return tx
    .select()
    .from(importBatches)
    .where(eq(importBatches.kind, kind))
    .orderBy(desc(importBatches.createdAt), desc(importBatches.id))
    .limit(limit)
}

/**
 * Moves a batch from one of `from` to `to` (setting `set` too), only if it is still in one of `from`: the claim that
 * starts a step. Null when another request got there first (or the batch is somewhere else).
 */
export async function claimBatch(
  { tx }: SchoolScope,
  id: string,
  from: readonly ImportStatus[],
  to: ImportStatus,
  set: Partial<typeof importBatches.$inferInsert> = {},
  options: { orStuck?: boolean } = {},
): Promise<BatchRow | null> {
  const claimable = options.orStuck
    ? or(inArray(importBatches.status, [...from]), and(eq(importBatches.status, to), isStuck))
    : inArray(importBatches.status, [...from])
  const [row] = await tx
    .update(importBatches)
    .set({ ...set, status: to })
    .where(and(eq(importBatches.id, id), claimable))
    .returning()
  return row ?? null
}

/**
 * How long a step may show no sign of life (no progress, no change) before it counts as stuck: well past pg-boss's
 * expiry of a job (10 minutes) and its retries' first delays. A stuck step can be started again by the same request
 * that starts it normally; a run that was in fact still alive is harmless, since every step re-checks the status under
 * the batch's advisory lock and the second run finds nothing to do.
 */
export const STUCK_AFTER_MINUTES = 15
const isStuck = sql`${importBatches.updatedAt} < now() - make_interval(mins => ${STUCK_AFTER_MINUTES})`

/** Whether a busy batch has shown no sign of life for STUCK_AFTER_MINUTES (the database's clock). */
export async function isStuckBatch({ tx }: SchoolScope, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ stuck: sql<boolean>`${isStuck}` })
    .from(importBatches)
    .where(eq(importBatches.id, id))
  return row?.stuck ?? false
}

/** Progress of a background step, in its own short transaction so the dialog sees it while the step runs. */
export async function saveProgress(
  db: Database,
  schoolId: string,
  id: string,
  status: ImportStatus,
  progress: { phase: 'inspect' | 'validate' | 'commit'; done: number; total: number },
): Promise<void> {
  await withSchool(db, schoolId, ({ tx }) =>
    tx
      .update(importBatches)
      .set({ progressPhase: progress.phase, progressDone: progress.done, progressTotal: progress.total })
      .where(and(eq(importBatches.id, id), eq(importBatches.status, status))),
  )
}

/** Replaces the batch's checked rows with a new dry run's (bulk, a chunk of rows per statement). */
export async function replaceRows(
  { tx, schoolId }: SchoolScope,
  batchId: string,
  results: readonly (ImportRowResult<unknown> & { cells: Record<string, string> })[],
  onChunk?: (done: number) => Promise<void>,
): Promise<void> {
  await tx.delete(importRows).where(eq(importRows.batchId, batchId))
  for (let i = 0; i < results.length; i += 1_000) {
    const chunk = results.slice(i, i + 1_000)
    await tx.insert(importRows).values(
      chunk.map((r) => ({
        schoolId,
        batchId,
        rowNo: r.rowNo,
        status: r.status,
        cells: r.cells,
        record: (r.record ?? null) as Record<string, unknown> | null,
        errors: r.errors,
        notes: r.notes,
        matchId: r.matchId,
      })),
    )
    await onChunk?.(Math.min(i + chunk.length, results.length))
  }
}

/** The rows the dry run checked, as the rules take them, with the status the dry run gave each. */
export async function checkedRows(
  { tx }: SchoolScope,
  batchId: string,
): Promise<(RawImportRow & { status: string })[]> {
  const rows = await tx
    .select({ rowNo: importRows.rowNo, cells: importRows.cells, status: importRows.status })
    .from(importRows)
    .where(eq(importRows.batchId, batchId))
    .orderBy(asc(importRows.rowNo))
  return rows
}

export async function pageOfRows(
  { tx }: SchoolScope,
  batchId: string,
  options: { errorsOnly: boolean; page: number; limit: number },
): Promise<{ items: ApiImportRow[]; total: number }> {
  const where = options.errorsOnly
    ? and(eq(importRows.batchId, batchId), eq(importRows.status, 'error'))
    : eq(importRows.batchId, batchId)
  const [total] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(importRows)
    .where(where)
  const rows = await tx
    .select()
    .from(importRows)
    .where(where)
    .orderBy(asc(importRows.rowNo))
    .limit(options.limit)
    .offset((options.page - 1) * options.limit)
  return {
    total: total?.n ?? 0,
    items: rows.map((r) => ({ rowNo: r.rowNo, status: r.status, cells: r.cells, errors: r.errors, notes: r.notes })),
  }
}

/** Every row with problems (the downloadable report). */
export async function errorRows({ tx }: SchoolScope, batchId: string) {
  return tx
    .select({ rowNo: importRows.rowNo, errors: importRows.errors })
    .from(importRows)
    .where(and(eq(importRows.batchId, batchId), eq(importRows.status, 'error')))
    .orderBy(asc(importRows.rowNo))
}

export interface CreatedRecord {
  rowNo: number
  table: string
  id: string
  relatedId?: string | null
}

/** Records what a commit created, in one statement per 5,000 records. */
export async function recordCreated({ tx, schoolId }: SchoolScope, batchId: string, records: readonly CreatedRecord[]) {
  for (let i = 0; i < records.length; i += 5_000) {
    const chunk = records.slice(i, i + 5_000)
    await tx.execute(sql`
      INSERT INTO import_records (school_id, batch_id, row_no, entity_table, entity_id, related_id)
      SELECT ${schoolId}, ${batchId}, r.row_no, r.entity_table, r.entity_id, r.related_id
        FROM unnest(${sql.param(chunk.map((r) => r.rowNo))}::int[], ${sql.param(chunk.map((r) => r.table))}::text[],
                    ${sql.param(chunk.map((r) => r.id))}::uuid[], ${sql.param(chunk.map((r) => r.relatedId ?? null))}::uuid[])
             AS r(row_no, entity_table, entity_id, related_id)`)
  }
}

export async function createdRecords({ tx }: SchoolScope, batchId: string) {
  return tx
    .select({ table: importRecords.entityTable, id: importRecords.entityId, relatedId: importRecords.relatedId })
    .from(importRecords)
    .where(eq(importRecords.batchId, batchId))
}

export async function forgetCreated({ tx }: SchoolScope, batchId: string) {
  await tx.delete(importRecords).where(eq(importRecords.batchId, batchId))
}

const iso = (d: Date | null) => (d ? d.toISOString() : null)

/** The API's view of a batch. `undo` is computed by the caller for committed batches. */
export function toApiBatch(row: BatchRow, undo: ApiImportBatch['undo'] = null): ApiImportBatch {
  const busy = row.status === 'inspecting' || row.status === 'validating' || row.status === 'committing'
  return {
    id: row.id,
    kind: row.kind as ImportKind,
    status: row.status,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    columns: (row.columns as ImportColumn[] | null) ?? null,
    mapping: (row.mapping as ImportMapping | null) ?? null,
    counts:
      row.totalRows === null
        ? null
        : {
            total: row.totalRows,
            new: row.newRows ?? 0,
            existing: row.existingRows ?? 0,
            errors: row.errorRows ?? 0,
          },
    progress:
      busy && row.progressPhase
        ? { phase: row.progressPhase, done: row.progressDone ?? 0, total: row.progressTotal ?? 0 }
        : null,
    problem: row.problem,
    created: row.status === 'committed' ? (row.created ?? null) : null,
    createdAt: row.createdAt.toISOString(),
    validatedAt: iso(row.validatedAt),
    committedAt: iso(row.committedAt),
    undoneAt: iso(row.undoneAt),
    undo: row.status === 'committed' ? undo : null,
  }
}
