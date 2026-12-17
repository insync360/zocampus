// The steps of an import batch (Prompt 10), run in the request for small files and by the "import-batch" job for large
// ones. A route claims the step by moving the batch into its busy status (inspecting, validating or committing), in
// the same transaction that enqueues the job; runImportBatch then does whatever the batch's status says, so a retried
// or duplicated job finds nothing to do once the step is done.
//
//   inspect   read the file, list its columns, propose a mapping                   inspecting → mapped (failed)
//   validate  apply the mapping, run the rules against the school's records,        validating → validated
//             store every row's verdict
//   commit    run the rules again, in the commit's own transaction under the        committing → committed
//             series lock, and write only rows that were new in the dry run and
//             still are; anything changed since the dry run stops the commit
//
// Each step's writes are one transaction, under an advisory lock on the batch. Progress goes to the batch row in short
// transactions of its own while the step runs (the dialog polls it). A step that fails puts the batch back where it
// was (inspect: failed) with the reason in `problem`; it never throws to the job, so pg-boss doesn't retry a step
// that would fail the same way.
import { and, eq, sql } from 'drizzle-orm'
import {
  IMPORT_CONTENT_TYPES,
  IMPORT_KIND_DEFS,
  IMPORT_LIMITS,
  type ImportKind,
  type ImportMapping,
  type ImportStatus,
} from '@shared/imports'
import {
  matchColumns,
  validateStaffRows,
  validateStudentRows,
  type ImportRowResult,
  type RawImportRow,
  type StaffImportRecord,
  type StudentImportRecord,
} from '@shared/import-rules'
import { audit } from '../audit/audit'
import { findUserById } from '../auth/users'
import { importBatches } from '../db/imports-schema'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import type { Logger } from '../lib/logger'
import type { ErrorReporter } from '../lib/sentry'
import { lockSeries, pgErrorCode } from '../people/common'
import { FileTooLargeError, type FileStore } from '../storage/files'
import {
  checkedRows,
  claimBatch,
  findBatch,
  lockBatch,
  recordCreated,
  replaceRows,
  saveProgress,
  type BatchRow,
} from './batches'
import { validateOpeningBalanceRows, type OpeningBalanceRecord } from '@shared/opening-balance-rules'
import { commitOpeningBalances, openingBalanceContext } from './opening-balances'
import { validatePastMarksRows, type PastMarksRecord } from '@shared/past-marks-rules'
import { commitPastMarks, pastMarksContext } from './past-marks'
import { validateBoarderRows, type BoarderRecord } from '@shared/boarders-import-rules'
import { boarderContext, commitBoarders, lockBoarderRows } from './boarders'
import { readSheet, SheetError, type Sheet } from './sheet'
import { commitStaff, staffContext } from './staff'
import { commitStudents, studentContext } from './students'

export interface ImportDeps {
  db: Database
  files: FileStore
  clock: Clock
  log: Logger
  reporter: ErrorReporter
}

/**
 * CSV files up to this size are inspected and checked in the request; larger ones, and every XLSX (whose compressed
 * size says little about the work of unpacking it), by the job.
 */
export const INLINE_MAX_BYTES = 64 * 1024

/** Whether reading this file is small enough to do in the request. */
export const smallFile = (batch: { sizeBytes: number; contentType: string }) =>
  batch.contentType === IMPORT_CONTENT_TYPES.csv && batch.sizeBytes <= INLINE_MAX_BYTES
/** Commits of up to this many rows run in the request; larger ones by the job. */
export const INLINE_MAX_ROWS = 300

/** The school's records changed since the dry run, so rows it passed no longer pass. */
export class StaleBatchError extends Error {
  override name = 'StaleBatchError'
}

/** What each kind checks against and writes. */
interface KindHandler {
  /** The numbering a commit takes (people.students, people.staff), locked for the commit's transaction. */
  series: string
  check(
    scope: SchoolScope,
    today: string,
    rows: readonly RawImportRow[],
    /** The batch (its id, who commits it and their account's name), for kinds whose records carry them. */
    batch: Pick<BatchRow, 'id' | 'committedBy'> & { committedByName?: string | null },
  ): Promise<{ results: ImportRowResult<unknown>[]; write: Writer }>
}
type Writer = (
  rows: readonly ImportRowResult<unknown>[],
  options: { today: string; nowMs: number; onProgress?: (done: number, total: number) => Promise<void> },
) => Promise<{ created: Record<string, number>; records: import('./batches').CreatedRecord[] }>

export const KINDS: Record<ImportKind, KindHandler> = {
  students: {
    series: 'people.students',
    async check(scope, today, rows) {
      const ctx = await studentContext(scope, today)
      return {
        results: validateStudentRows(rows, ctx),
        write: (results, options) =>
          commitStudents(scope, results as ImportRowResult<StudentImportRecord>[], ctx, options),
      }
    },
  },
  staff: {
    series: 'people.staff',
    async check(scope, today, rows) {
      const ctx = await staffContext(scope, today)
      // The routes refuse a pay column from a role without the salaries field rule, before any dry run.
      return {
        results: validateStaffRows(rows, ctx, { canSetPay: true }),
        write: (results, options) => commitStaff(scope, results as ImportRowResult<StaffImportRecord>[], ctx, options),
      }
    },
  },
  // Prompt 16: one opening_balance ledger entry per student. Undone by reversals (src/imports/opening-balances.ts).
  opening_balances: {
    series: 'fees.opening_balances',
    async check(scope, today, rows, batch) {
      const ctx = await openingBalanceContext(scope, today)
      return {
        results: validateOpeningBalanceRows(rows, ctx),
        write: (results, options) => {
          if (!batch.committedBy) throw new Error('an opening-balance commit without its committer')
          return commitOpeningBalances(scope, results as ImportRowResult<OpeningBalanceRecord>[], {
            ...options,
            batchId: batch.id,
            committedBy: batch.committedBy,
            committedByName: batch.committedByName ?? null,
          })
        },
      }
    },
  },
  // Prompt 25: last year's marks, one past_marks row per student, exam and subject (src/imports/past-marks.ts).
  marks: {
    series: 'academics.past_marks',
    async check(scope, _today, rows) {
      const ctx = await pastMarksContext(scope)
      return {
        results: validatePastMarksRows(rows, ctx),
        write: (results, options) => commitPastMarks(scope, results as ImportRowResult<PastMarksRecord>[], options),
      }
    },
  },
  // Hostel Task 8: the boarders already in the hostel, allotted without a fee (src/imports/boarders.ts).
  boarders: {
    series: 'hostel.boarders',
    async check(scope, today, rows, batch) {
      const ctx = await boarderContext(scope)
      return {
        results: validateBoarderRows(rows, ctx),
        write: async (results, options) => {
          if (!batch.committedBy) throw new Error('a boarders commit without its committer')
          const mine = results as ImportRowResult<BoarderRecord>[]
          // Lock the beds and students (the hostel's order), then check the rows again against what is there now.
          await lockBoarderRows(scope, mine)
          const cells = new Map(rows.map((r) => [r.rowNo, r]))
          const again = validateBoarderRows(
            mine.map((r) => cells.get(r.rowNo)!),
            await boarderContext(scope),
          )
          if (again.some((r) => r.status !== 'new')) {
            throw new StaleBatchError('Beds or boarders changed since the check. Check the file again.')
          }
          return commitBoarders(scope, mine, {
            ...options,
            batchId: batch.id,
            committedBy: batch.committedBy,
            audit: { actorId: batch.committedBy },
            today,
          })
        },
      }
    },
  },
}

const DATE_FIELDS = new Set(['dob', 'joiningDate', 'asOf'])

/** The sheet's rows as field → cell, by the mapping (fields left unmatched are absent). */
export function rawRows(kind: ImportKind, sheet: Sheet, mapping: ImportMapping): RawImportRow[] {
  const fields = IMPORT_KIND_DEFS[kind].fields.filter((f) => typeof mapping[f.key] === 'number')
  return sheet.rows.map((row) => {
    const cells: Record<string, string> = {}
    for (const field of fields) {
      let value = row.cells[mapping[field.key] as number] ?? ''
      // A 1904-system workbook's date serial, moved to the 1900 system the rules read.
      if (sheet.date1904 && DATE_FIELDS.has(field.key) && /^\d+(\.\d+)?$/.test(value.trim()))
        value = String(Number(value.trim()) + 1462)
      cells[field.key] = value
    }
    return { rowNo: row.rowNo, cells }
  })
}

async function readBatchFile(files: FileStore, batch: BatchRow): Promise<Sheet> {
  let bytes: Uint8Array | null
  try {
    bytes = await files.getBytes(batch.fileKey, IMPORT_LIMITS.maxBytes)
  } catch (error) {
    if (error instanceof FileTooLargeError) throw new SheetError('The file is larger than 5 MB.')
    throw error
  }
  if (!bytes) throw new SheetError('The file never arrived. Upload it again.')
  const contentType =
    batch.contentType === IMPORT_CONTENT_TYPES.xlsx ? IMPORT_CONTENT_TYPES.xlsx : IMPORT_CONTENT_TYPES.csv
  return readSheet(bytes, contentType)
}

/** "A", "B" … "AA" for a 0-based column (a header cell left blank is shown by its letter). */
function columnLetter(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

export interface RunOptions {
  /** Report progress while the step runs (the job; a request answers when it's done anyway). */
  progress?: boolean
  requestId?: string | null
}

/** Runs the step the batch's status calls for. Never throws for the step's own failures (they go to `problem`). */
export async function runImportBatch(
  deps: ImportDeps,
  schoolId: string,
  batchId: string,
  options: RunOptions = {},
): Promise<void> {
  const batch = await withSchool(deps.db, schoolId, (scope) => findBatch(scope, batchId))
  if (!batch) return
  if (batch.status === 'inspecting')
    await guarded(deps, schoolId, batch, 'failed', () => inspect(deps, schoolId, batch))
  else if (batch.status === 'validating')
    await guarded(deps, schoolId, batch, 'mapped', () => validate(deps, schoolId, batch, options))
  else if (batch.status === 'committing')
    await guarded(deps, schoolId, batch, 'validated', () => commit(deps, schoolId, batch, options))
}

/** Runs a step; on failure moves the batch from its busy status to `back`, with the reason. */
async function guarded(
  deps: ImportDeps,
  schoolId: string,
  batch: BatchRow,
  back: ImportStatus,
  step: () => Promise<void>,
) {
  try {
    await step()
  } catch (error) {
    let problem: string
    let to = back
    if (error instanceof SheetError) problem = error.message
    else if (error instanceof StaleBatchError) {
      problem = error.message
      to = 'mapped' // the dry run's verdicts are out of date: check again before committing
    } else if (error instanceof AppError && error.status < 500) problem = error.message
    else {
      problem = 'Something went wrong. Try again; if it keeps happening, contact support.'
      deps.log.error({ err: error, school_id: schoolId, batchId: batch.id, status: batch.status }, 'import step failed')
      deps.reporter.capture(error, { school_id: schoolId })
    }
    // Under the batch's lock: a run of the same step still inside its transaction finishes first, and this revert
    // then finds the batch no longer in the busy status and leaves it alone.
    await withSchool(deps.db, schoolId, async (scope) => {
      await lockBatch(scope, batch.id)
      await claimBatch(scope, batch.id, [batch.status], to, {
        problem,
        progressPhase: null,
        progressDone: null,
        progressTotal: null,
      })
    })
  }
}

async function inspect(deps: ImportDeps, schoolId: string, batch: BatchRow) {
  const sheet = await readBatchFile(deps.files, batch)
  const width = Math.max(sheet.headers.length, ...sheet.rows.slice(0, 50).map((r) => r.cells.length))
  const columns = Array.from({ length: width }, (_, index) => ({
    index,
    header: sheet.headers[index]?.trim() || `Column ${columnLetter(index)}`,
    sample: sheet.rows[0]?.cells[index] ?? '',
  }))
  const { mapping } = matchColumns(batch.kind as ImportKind, sheet.headers)
  await withSchool(deps.db, schoolId, async (scope) => {
    await lockBatch(scope, batch.id)
    await claimBatch(scope, batch.id, ['inspecting'], 'mapped', {
      columns,
      mapping,
      date1904: sheet.date1904,
      totalRows: sheet.rows.length,
      problem: null,
      progressPhase: null,
      progressDone: null,
      progressTotal: null,
    })
  })
}

async function validate(deps: ImportDeps, schoolId: string, batch: BatchRow, options: RunOptions) {
  const kind = batch.kind as ImportKind
  const sheet = await readBatchFile(deps.files, batch)
  const rows = rawRows(kind, sheet, batch.mapping ?? {})
  const progress = (done: number) =>
    options.progress
      ? saveProgress(deps.db, schoolId, batch.id, 'validating', { phase: 'validate', done, total: rows.length })
      : Promise.resolve()
  await progress(0)
  await withSchool(deps.db, schoolId, async (scope) => {
    await lockBatch(scope, batch.id)
    const current = await findBatch(scope, batch.id)
    if (current?.status !== 'validating') return
    const { results } = await KINDS[kind].check(scope, deps.clock.todayIST(), rows, current)
    await replaceRows(
      scope,
      batch.id,
      results.map((r, i) => ({ ...r, cells: rows[i]!.cells as Record<string, string> })),
      progress,
    )
    const count = (status: string) => results.filter((r) => r.status === status).length
    const finished = await scope.tx
      .update(importBatches)
      .set({
        status: 'validated',
        validatedAt: sql`now()`,
        totalRows: results.length,
        newRows: count('new'),
        existingRows: count('existing'),
        errorRows: count('error'),
        problem: null,
        progressPhase: null,
        progressDone: null,
        progressTotal: null,
      })
      .where(and(eq(importBatches.id, batch.id), eq(importBatches.status, 'validating')))
      .returning({ id: importBatches.id })
    if (!finished.length) throw new Error('import batch left validating while its dry run ran')
  })
}

async function commit(deps: ImportDeps, schoolId: string, batch: BatchRow, options: RunOptions) {
  const kind = batch.kind as ImportKind
  const handler = KINDS[kind]
  const total = batch.newRows ?? 0
  const progress = async (done: number) => {
    if (options.progress)
      await saveProgress(deps.db, schoolId, batch.id, 'committing', { phase: 'commit', done, total })
  }
  await progress(0)
  // Who commits, by name, for the records that carry it (opening balances): read before the transaction, through the
  // sign-in module (only it reads the identity tables).
  const committedByName = batch.committedBy ? ((await findUserById(deps.db, batch.committedBy))?.name ?? null) : null
  await withSchool(deps.db, schoolId, async (scope) => {
    await lockBatch(scope, batch.id)
    const current = await findBatch(scope, batch.id)
    if (current?.status !== 'committing' || !current.committedBy) return
    await lockSeries(scope, handler.series)
    // The dry run's rows, checked again against the records as they are now, under the series lock.
    const checked = await checkedRows(scope, batch.id)
    const today = deps.clock.todayIST()
    const { results, write } = await handler.check(scope, today, checked, { ...current, committedByName })
    const stale = results.filter((r, i) => checked[i]!.status === 'new' && r.status !== 'new')
    if (stale.length) {
      const list = stale
        .slice(0, 10)
        .map((r) => r.rowNo)
        .join(', ')
      throw new StaleBatchError(
        `Records changed since the check, so ${stale.length === 1 ? `row ${list} no longer passes` : `rows ${list}${stale.length > 10 ? ' …' : ''} no longer pass`}. Check the file again.`,
      )
    }
    // Only rows the person saw as new in the report, and still new.
    const rows = results.filter((r, i) => checked[i]!.status === 'new' && r.status === 'new')
    if (!rows.length) throw new AppError('conflict', 'There are no new rows to import.')
    let written: Awaited<ReturnType<typeof write>>
    try {
      written = await write(rows, { today, nowMs: deps.clock.now().getTime(), onProgress: (done) => progress(done) })
    } catch (error) {
      // A unique or foreign key the re-check didn't see (a race the series lock doesn't cover): nothing is written. A
      // failed CHECK is never a race: it stays an internal error, so it is logged and not looped on as "stale".
      if (['23505', '23503'].includes(pgErrorCode(error) ?? '')) {
        throw new StaleBatchError('Records changed since the check. Check the file again.')
      }
      throw error
    }
    const { created, records } = written
    await recordCreated(scope, batch.id, records)
    const finished = await scope.tx
      .update(importBatches)
      .set({
        status: 'committed',
        committedAt: sql`now()`,
        undoneAt: null,
        undoneBy: null,
        created,
        problem: null,
        progressPhase: null,
        progressDone: null,
        progressTotal: null,
      })
      .where(and(eq(importBatches.id, batch.id), eq(importBatches.status, 'committing')))
      .returning({ id: importBatches.id })
    if (!finished.length) throw new Error('import batch left committing while its commit ran')
    await audit(
      scope,
      { actorId: current.committedBy, requestId: options.requestId ?? null },
      'import.commit',
      { type: 'import_batch', id: batch.id },
      null,
      { kind, rows: rows.length, ...created },
    )
  })
}
