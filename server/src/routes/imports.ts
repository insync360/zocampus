// Data imports (Prompt 10; PRD CORE-4). The contract is shared/imports.ts; the steps are src/imports/steps.ts.
//
//   GET  /imports/:kind                   recent batches of the kind, newest first (ApiImportBatch[])
//   POST /imports/:kind                   describe the file → 201 ImportUploadTicket (a signed PUT link)
//   GET  /imports/:kind/:id               the batch (status, counts, progress, problem, undo)
//   POST /imports/:kind/:id/uploaded      the file is up: inspect it (columns, proposed mapping)
//   POST /imports/:kind/:id/validate      { mapping }: the dry run
//   GET  /imports/:kind/:id/rows          the dry run's rows (?filter=errors, page, limit)
//   GET  /imports/:kind/:id/report        the validation report as CSV ({ fileName, csv })
//   POST /imports/:kind/:id/commit        write the new rows (one transaction)
//   POST /imports/:kind/:id/undo          delete what the commit created, if nothing depends on it
//
// :kind is students (students.edit), staff (hr.edit), opening_balances (finance.edit; Prompt 16) or marks (last year's
// marks: academics.exams.manage; Prompt 25), each route
// registered per kind so its permission is declared first. Whole-school roles only (a teacher with students.edit for
// her sections can't import into the school). Student imports also need guardian_phones: the rows and the report show
// guardians' numbers. Opening balances need fee_dues (the rows are dues), and their undo writes reversals in the
// append-only ledger instead of deleting (src/imports/opening-balances.ts). Pay (salaries) is hidden from
// roles without the flag, and such a role can't import a pay column. Steps for small files run in the request (200);
// larger ones are queued (202) and the app polls GET /imports/:kind/:id.
import { eq, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'
import { canSeeField, type Action, type Principal } from '@shared/permissions'
import {
  IMPORT_CONTENT_TYPES,
  IMPORT_KIND_DEFS,
  IMPORT_KINDS,
  IMPORT_LIMITS,
  importContentTypeOf,
  type ApiImportBatch,
  type ImportKind,
  type ImportStatus,
} from '@shared/imports'
import { checkMapping, reportCsv } from '@shared/import-rules'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { signedIn } from '../auth/middleware'
import { findUserById } from '../auth/users'
import { importBatches } from '../db/imports-schema'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { hideFields, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'
import {
  claimBatch,
  errorRows,
  findBatch,
  forgetCreated,
  insertBatch,
  isStuckBatch,
  listBatches,
  lockBatch,
  pageOfRows,
  toApiBatch,
  type BatchRow,
} from '../imports/batches'
import { INLINE_MAX_ROWS, smallFile, KINDS, runImportBatch, type ImportDeps } from '../imports/steps'
import { boarderUndoBlockers, undoBoarders } from '../imports/boarders'
import { openingUndoBlockers, undoOpeningBalances } from '../imports/opening-balances'
import { requireHostelOn } from '../hostel/gate'
import { batchRecords, deleteRecords, lockRecords, undoBlockers } from '../imports/undo'
import { importFileKey, UPLOAD_LINK_SECONDS } from '../storage/files'
import { readSchool } from './students'

const ACTION: Record<ImportKind, Action> = {
  students: 'students.edit',
  staff: 'hr.edit',
  opening_balances: 'finance.edit',
  // Prompt 25: the exam cell (the admin) imports last year's marks.
  marks: 'academics.exams.manage',
  // Hostel Task 8: the day-one boarders, loaded without a fee, by those who may allot.
  boarders: 'hostel.allot',
}

const byId = z.object({ id: z.uuid() })
const newImportBody = z.strictObject({
  fileName: z.string().trim().min(1).max(200),
  contentType: z.enum([IMPORT_CONTENT_TYPES.csv, IMPORT_CONTENT_TYPES.xlsx]),
  sizeBytes: z.number().int().positive().max(IMPORT_LIMITS.maxBytes),
})
const validateBody = z.strictObject({
  mapping: z.record(z.string().max(40), z.number().int().min(0).max(1_000).nullable()),
})
const rowsQuery = z.object({
  filter: z.enum(['all', 'errors']).default('all'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(200),
})

/** Pay is the one field a role importing staff may not see (salaries); cells are keyed by field. */
const PAY_FIELDS = { basicPay: 'salaries' } as const

function importDeps(c: Context<AppEnv>): ImportDeps {
  const { db, files, clock, log, reporter } = c.var.deps
  return { db, files, clock, log, reporter }
}

/** Field rules that come with the kind (on top of the route's action). */
function checkFields(kind: ImportKind, principal: Principal) {
  if (kind === 'students' && !canSeeField(principal, 'guardian_phones')) {
    throw new AppError('forbidden', 'Importing students needs permission to see guardians’ phone numbers.')
  }
  if (kind === 'opening_balances' && !canSeeField(principal, 'fee_dues')) {
    throw new AppError('forbidden', 'Importing opening balances needs permission to see fee dues.')
  }
}

/** A role without salaries can't send pay in, or see it. */
function mapsPay(batch: BatchRow): boolean {
  return typeof batch.mapping?.basicPay === 'number'
}

/** The batch as this caller may see it: a pay column's sample is hidden from roles without salaries. */
function shown(kind: ImportKind, principal: Principal, batch: ApiImportBatch): ApiImportBatch {
  if (kind !== 'staff' || canSeeField(principal, 'salaries') || !batch.columns) return batch
  // Only columns matched to a field other than pay show their first value: a pay column may be under any header ("CTC",
  // "Gross"), so anything unmatched is hidden too.
  const visible = new Set(
    Object.entries(batch.mapping ?? {})
      .filter(([field, index]) => field !== 'basicPay' && typeof index === 'number')
      .map(([, index]) => index),
  )
  return { ...batch, columns: batch.columns.map((col) => (visible.has(col.index) ? col : { ...col, sample: '' })) }
}

/** A pay problem as a role without salaries may see it: no amount, in the value or the wording. */
function payProblem<T extends { field: string; value: string; message: string }>(error: T, hidePay: boolean): T {
  return hidePay && error.field === 'basicPay'
    ? { ...error, value: '', message: 'The pay in this row can’t be used. Someone who may see pay can check it.' }
    : error
}

async function loadBatch(scope: SchoolScope, kind: ImportKind, id: string): Promise<BatchRow> {
  const batch = await findBatch(scope, id, kind)
  if (!batch) throw new AppError('not_found', 'No such import.')
  return batch
}

/** The batch for the API, with whether (and why not) a committed batch can be undone. */
async function apiBatch(scope: SchoolScope, batch: BatchRow): Promise<ApiImportBatch> {
  if (batch.status !== 'committed' || !batch.committedAt) return toApiBatch(batch)
  const records = await batchRecords(scope, batch.id)
  const reasons =
    batch.kind === 'opening_balances'
      ? await openingUndoBlockers(scope, records.ids.get('ledger_entries') ?? [])
      : batch.kind === 'boarders'
        ? await boarderUndoBlockers(scope, records.ids.get('hostel_allotments') ?? [])
        : await undoBlockers(scope, batch.id, records)
  return toApiBatch(batch, { allowed: reasons.length === 0, reasons })
}

export function importRoutes() {
  const r = new Hono<AppEnv>()

  for (const kind of IMPORT_KINDS) {
    const action = ACTION[kind]
    const gate = () => permission(action, { scope: 'school-only' })
    const base = `/imports/${kind}`

    /** Claims a step and runs it: in the request for small work, otherwise queued in the claim's transaction. */
    async function startStep(
      c: Context<AppEnv>,
      id: string,
      from: readonly ImportStatus[],
      to: ImportStatus,
      prepare: (batch: BatchRow) => Partial<typeof importBatches.$inferInsert>,
      small: (batch: BatchRow) => boolean,
    ) {
      const principal = await principalOf(c)
      checkFields(kind, principal)
      const { jobs } = c.var.deps
      const { inline } = await withSchoolFor(c, async (scope) => {
        if (kind === 'boarders') await requireHostelOn(scope)
        const batch = await loadBatch(scope, kind, id)
        // The same step again, when it is stuck (its job died for good): it can be started over.
        const restart = batch.status === to && (await isStuckBatch(scope, id))
        if (!from.includes(batch.status) && !restart) throw new AppError('conflict', busyMessage(batch.status))
        const set = prepare(batch)
        const claimed = await claimBatch(scope, id, from, to, set, { orStuck: restart })
        if (!claimed) throw new AppError('conflict', 'This import changed just now. Reload and try again.')
        // Small work, or no job queue running (development before the migrate step, or an outage): in the request.
        const inline = small(claimed) || !jobs.isRunning()
        if (!inline) await jobs.enqueue(scope, 'import-batch', { batchId: id })
        return { inline }
      })
      if (inline) await runImportBatch(importDeps(c), signedIn(c).schoolId, id, { requestId: c.var.requestId })
      const after = await readSchool(c, async (scope) => apiBatch(scope, await loadBatch(scope, kind, id)))
      return c.json(shown(kind, principal, after), after.status === to ? 202 : 200)
    }

    r.get(base, gate(), async (c) => {
      const principal = await principalOf(c)
      checkFields(kind, principal)
      const batches = await readSchool(c, async (scope) => {
        const rows = await listBatches(scope, kind, 10)
        // The undo check (a scan of every reference to the batch's records) only for the latest committed batch: the
        // one the dialog offers to undo. GET /imports/:kind/:id has it for any batch.
        const latest = rows.find((b) => b.status === 'committed')
        return Promise.all(rows.map((b) => (b === latest ? apiBatch(scope, b) : toApiBatch(b))))
      })
      return c.json(batches.map((b) => shown(kind, principal, b)))
    })

    r.post(base, gate(), idempotent(), validate('json', newImportBody), async (c) => {
      const input = c.req.valid('json')
      const principal = await principalOf(c)
      checkFields(kind, principal)
      if (importContentTypeOf(input.fileName) !== input.contentType) {
        throw new AppError('bad_request', 'Upload a .csv or .xlsx file.')
      }
      const { clock, files } = c.var.deps
      const session = signedIn(c)
      const body = await withSchoolFor(c, async (scope) => {
        if (kind === 'boarders') await requireHostelOn(scope)
        const id = uuidv7(clock.now().getTime())
        const fileKey = importFileKey(scope.schoolId, id, input.fileName)
        const batch = await insertBatch(scope, { id, kind, ...input, fileKey, createdBy: session.userId })
        const upload = await files.presignPut({
          key: fileKey,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          expiresInSeconds: UPLOAD_LINK_SECONDS,
        })
        await audit(scope, auditContextOf(c), 'import.create', { type: 'import_batch', id }, null, {
          // Not the file's name: it can name a person ("Rahul Sharma TC.xlsx"). The batch id finds it.
          kind,
          sizeBytes: input.sizeBytes,
        })
        const ticket = {
          batch: toApiBatch(batch),
          upload: {
            method: 'PUT' as const,
            url: upload.url,
            headers: upload.headers,
            expiresAt: upload.expiresAt.toISOString(),
          },
        }
        await completeIdempotentIn(c, scope.tx, 201, ticket)
        return ticket
      })
      return c.json(body, 201)
    })

    r.get(`${base}/:id`, gate(), validate('param', byId), async (c) => {
      const { id } = c.req.valid('param')
      const principal = await principalOf(c)
      checkFields(kind, principal)
      const batch = await readSchool(c, async (scope) => apiBatch(scope, await loadBatch(scope, kind, id)))
      return c.json(shown(kind, principal, batch))
    })

    r.post(`${base}/:id/uploaded`, gate(), idempotent(), validate('param', byId), async (c) => {
      const { id } = c.req.valid('param')
      checkFields(kind, await principalOf(c))
      // The file must be in storage, exactly as described when the link was signed.
      const batch = await readSchool(c, (scope) => loadBatch(scope, kind, id))
      if (batch.status === 'uploading') {
        const stored = await c.var.deps.files.head(batch.fileKey)
        if (!stored) throw new AppError('conflict', 'The file has not arrived yet. Upload it, then try again.')
        if (stored.sizeBytes !== batch.sizeBytes || (stored.contentType && stored.contentType !== batch.contentType)) {
          throw new AppError('bad_request', 'The uploaded file does not match what was described.')
        }
      }
      return startStep(c, id, ['uploading'], 'inspecting', () => ({ problem: null }), smallFile)
    })

    r.post(
      `${base}/:id/validate`,
      gate(),
      idempotent(),
      validate('param', byId),
      validate('json', validateBody),
      async (c) => {
        const { id } = c.req.valid('param')
        const { mapping } = c.req.valid('json')
        const principal = await principalOf(c)
        const known = new Set(IMPORT_KIND_DEFS[kind].fields.map((f) => f.key))
        const unknown = Object.keys(mapping).filter((key) => !known.has(key))
        if (unknown.length) throw new AppError('bad_request', `Unknown fields: ${unknown.join(', ')}.`)
        if (kind === 'staff' && typeof mapping.basicPay === 'number' && !canSeeField(principal, 'salaries')) {
          throw new AppError('forbidden', 'Your role can’t import pay. Choose “Don’t import” for Monthly basic pay.')
        }
        const full = Object.fromEntries(IMPORT_KIND_DEFS[kind].fields.map((f) => [f.key, mapping[f.key] ?? null]))
        return startStep(
          c,
          id,
          ['mapped', 'validated', 'undone'],
          'validating',
          (batch) => {
            if (!batch.columns) throw new AppError('conflict', 'The file hasn’t been read yet.')
            const problems = checkMapping(kind, full, batch.columns.length)
            if (problems.length) throw new AppError('bad_request', problems.join(' '), { details: problems })
            return { mapping: full, problem: null }
          },
          smallFile,
        )
      },
    )

    r.get(`${base}/:id/rows`, gate(), validate('param', byId), validate('query', rowsQuery), async (c) => {
      const { id } = c.req.valid('param')
      const query = c.req.valid('query')
      const principal = await principalOf(c)
      checkFields(kind, principal)
      const page = await readSchool(c, async (scope) => {
        await loadBatch(scope, kind, id)
        return pageOfRows(scope, id, { errorsOnly: query.filter === 'errors', page: query.page, limit: query.limit })
      })
      const hidePay = kind === 'staff' && !canSeeField(principal, 'salaries')
      const items = page.items.map((row) => ({ ...row, errors: row.errors.map((e) => payProblem(e, hidePay)) }))
      return c.json(hideFields(principal, { ...page, items, page: query.page, limit: query.limit }, PAY_FIELDS))
    })

    r.get(`${base}/:id/report`, gate(), validate('param', byId), async (c) => {
      const { id } = c.req.valid('param')
      const principal = await principalOf(c)
      checkFields(kind, principal)
      const { batch, rows } = await readSchool(c, async (scope) => {
        const batch = await loadBatch(scope, kind, id)
        return { batch, rows: await errorRows(scope, id) }
      })
      const hidePay = kind === 'staff' && !canSeeField(principal, 'salaries')
      const visible = rows.map((row) => ({
        rowNo: row.rowNo,
        errors: row.errors.map((e) => payProblem(e, hidePay)),
      }))
      const columns = (batch.columns ?? []) as { index: number; header: string }[]
      const labelOf = (field: string) => {
        const index = batch.mapping?.[field]
        const column = typeof index === 'number' ? columns.find((col) => col.index === index) : undefined
        return column?.header ?? IMPORT_KIND_DEFS[kind].fields.find((f) => f.key === field)?.label ?? field
      }
      const stem =
        batch.fileName
          .replace(/\.[^.]+$/, '')
          .replace(/[^A-Za-z0-9._-]+/g, '-')
          .slice(0, 80) || 'import'
      return c.json({ fileName: `${stem}-problems.csv`, csv: reportCsv(visible, labelOf) })
    })

    r.post(`${base}/:id/commit`, gate(), idempotent(), validate('param', byId), async (c) => {
      const { id } = c.req.valid('param')
      const principal = await principalOf(c)
      const session = signedIn(c)
      return startStep(
        c,
        id,
        ['validated'],
        'committing',
        (batch) => {
          if (!batch.newRows) throw new AppError('conflict', 'There are no new rows to import.')
          if (kind === 'staff' && mapsPay(batch) && !canSeeField(principal, 'salaries')) {
            throw new AppError('forbidden', 'This file sets pay, which your role can’t import.')
          }
          return { committedBy: session.userId, problem: null }
        },
        (batch) => (batch.newRows ?? 0) <= INLINE_MAX_ROWS,
      )
    })

    r.post(`${base}/:id/undo`, gate(), idempotent(), validate('param', byId), async (c) => {
      const { id } = c.req.valid('param')
      const principal = await principalOf(c)
      checkFields(kind, principal)
      const session = signedIn(c)
      const undoneByName =
        kind === 'opening_balances' ? ((await findUserById(c.var.deps.db, session.userId))?.name ?? null) : null
      const body = await withSchoolFor(c, async (scope) => {
        await lockBatch(scope, id)
        const batch = await loadBatch(scope, kind, id)
        if (batch.status !== 'committed' || !batch.committedAt)
          throw new AppError('conflict', 'Only an import that was committed can be undone.')
        await lockSeries(scope, KINDS[kind].series)
        const records = await batchRecords(scope, id)
        let deleted: Record<string, number>
        if (kind === 'opening_balances') {
          // The ledger is append-only: the batch's entries are reversed, not deleted (after their accounts are locked
          // and the check that nothing depends on them).
          const { clock } = c.var.deps
          const { reversed } = await undoOpeningBalances(scope, {
            batchId: id,
            entryIds: records.ids.get('ledger_entries') ?? [],
            undoneBy: session.userId,
            undoneByName,
            today: clock.todayIST(),
            nowMs: clock.now().getTime(),
          })
          deleted = { reversed }
        } else if (kind === 'boarders') {
          // The stays this batch made, deleted only while each is still as the upload left it (src/imports/boarders.ts).
          const { removed } = await undoBoarders(scope, {
            batchId: id,
            allotmentIds: records.ids.get('hostel_allotments') ?? [],
            audit: auditContextOf(c),
          })
          deleted = { boarders: removed }
        } else {
          // Locked first, so nothing can start depending on them between the check and the delete.
          await lockRecords(scope, records)
          const reasons = await undoBlockers(scope, id, records)
          if (reasons.length) {
            throw new AppError('conflict', `This import can’t be undone: ${reasons.join(' ')}`, {
              details: { reasons },
            })
          }
          deleted = await deleteRecords(scope, records)
        }
        await forgetCreated(scope, id)
        await scope.tx
          .update(importBatches)
          .set({ status: 'undone', undoneAt: sql`now()`, undoneBy: session.userId })
          .where(eq(importBatches.id, id))
        await audit(scope, auditContextOf(c), 'import.undo', { type: 'import_batch', id }, null, {
          kind,
          ...deleted,
        })
        const after = shown(kind, principal, toApiBatch((await findBatch(scope, id))!))
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    })
  }

  return r
}

function busyMessage(status: ImportStatus): string {
  switch (status) {
    case 'inspecting':
    case 'validating':
    case 'committing':
      return 'This import is still working. Wait for it to finish.'
    case 'committed':
      return 'This import is already committed.'
    case 'failed':
      return 'This file couldn’t be read. Start a new import.'
    case 'uploading':
      return 'The file hasn’t been uploaded yet.'
    default:
      return 'This import isn’t at that step.'
  }
}
