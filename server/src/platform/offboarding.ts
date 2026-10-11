// Offboarding a school (Prompt 35; PRD CMP-3: "offboarding (export, then deletion on the agreed date, with a
// certificate of deletion)"). The platform owner's steps, in the console, once a school is Offboarded (the lifecycle
// move itself is Prompt 7's: read-only, nobody signs in):
//
//   1. Export     every row and file the school has, as zip files in the file store, for the school to keep. Links
//                 last five minutes and each one is recorded in the platform audit.
//   2. Schedule   the deletion date agreed with the school, with a note of the agreement. Not before today, and only
//                 once the export is ready.
//   3. Dry run    what a deletion would remove and keep, as counts. Changes nothing.
//   4. Delete     on or after the agreed date, typed confirmation: the school's files, then its rows
//                 (offboard_delete_school, migration 0034), which writes the certificate of deletion.
//
// RESUMABLE: each step records itself on school_offboardings. The export can be run again (a newer run supersedes an
// older one). The deletion removes files first, a page at a time, and can be asked for again if it stops: files already
// gone are simply not listed, and the rows go in one transaction or not at all.
//
// What the platform keeps is shared/privacy.ts OFFBOARDING_KEPT (tax invoices have no delete path by design, so the
// schools row they refer to stays, with its contacts cleared). The demo school can't be offboarded at all (LC004), and
// demo and training data is reset through its own paths (platform/demo-reset.ts, platform/training.ts).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import {
  OFFBOARDING_KEPT,
  type DeletionCertificate,
  type OffboardingCounts,
  type OffboardingStatus,
  type OffboardingView,
} from '@shared/privacy'
import { withPlatform, type PlatformDatabase, type PlatformTx } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { istDateOf } from '../lib/clock'
import { AppError, pgCodeOf } from '../lib/errors'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import { buildSchoolExport } from '../privacy/export-school'
import { PartedZip } from '../privacy/zip'
import { DOWNLOAD_LINK_SECONDS, exportFileKey, schoolPrefix, type FileStore } from '../storage/files'
import { requireOwner } from './onboarding'

/** A running export older than this is taken to have stopped (a restart): it may be started again. */
const EXPORT_STALE_MS = 60 * 60_000
/**
 * The same for a deletion that has shown no sign of life: it writes the time (delete_started_at) at each phase and
 * every few hundred files, and no single phase may outlast the database's 30-minute limit on it.
 */
const DELETE_STALE_MS = 45 * 60_000
const HEARTBEAT_EVERY_FILES = 200

/** What the certificate says about copies outside the live system. The periods are in the offboarding runbook. */
export const BACKUPS_STATEMENT =
  'Database backups and earlier versions of stored files are not changed by this deletion. They expire on the platform’s backup schedule (docs/runbooks/offboarding.md) and are never restored for this school.'

export interface OffboardingContext {
  platformUserId: string
  requestId: string
  now: Date
}

interface ExportPart {
  key: string
  name: string
  sizeBytes: number
}

type Row = {
  status: OffboardingStatus
  export_run: string | null
  export_started_at: Date | string | null
  export_ready_at: Date | string | null
  export_problem: string | null
  export_parts: ExportPart[]
  export_contents: Record<string, number> | null
  delete_on: string | null
  agreed_note: string | null
  dry_run: (OffboardingCounts & { at: string }) | null
  files_deleted_at: Date | string | null
  files_deleted: number | null
  delete_started_at: Date | string | null
  delete_problem: string | null
  deleted_at: Date | string | null
  certificate: Omit<DeletionCertificate, 'kept' | 'backups'> | null
}

type SchoolRow = {
  id: string
  name: string
  subdomain: string
  lifecycle_state: string
  is_demo: boolean
  is_training: boolean
}

const iso = (v: Date | string | null) => (v === null ? null : (v instanceof Date ? v : new Date(v)).toISOString())
const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

async function audit(
  tx: PlatformTx,
  ctx: OffboardingContext,
  schoolId: string,
  action: string,
  after: Record<string, unknown>,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after,
                                request_id)
    VALUES (gen_random_uuid(), 'platform', 'platform', ${ctx.platformUserId}, ${action}, 'school', ${schoolId}::uuid,
            ${schoolId}::uuid, ${JSON.stringify(after)}::jsonb, ${ctx.requestId.slice(0, 128)})`)
}

async function schoolOf(tx: PlatformTx, schoolId: string, lock = false): Promise<SchoolRow> {
  const { rows } = await tx.execute<SchoolRow>(sql`
    SELECT id, name, subdomain, lifecycle_state, is_demo, is_training FROM schools
     WHERE id = ${schoolId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`)
  if (!rows[0]) throw new AppError('not_found', 'There is no such school.')
  return rows[0]
}

async function rowOf(tx: PlatformTx, schoolId: string, lock = false): Promise<Row | null> {
  const { rows } = await tx.execute<Row>(sql`
    SELECT status, export_run, export_started_at, export_ready_at, export_problem, export_parts, export_contents,
           delete_on::text AS delete_on, agreed_note, dry_run, files_deleted_at, files_deleted, delete_started_at,
           delete_problem, deleted_at, certificate
      FROM school_offboardings WHERE school_id = ${schoolId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`)
  return rows[0] ?? null
}

/** Why the offboarding steps can't run for this school ([] when they can). */
async function blockersOf(tx: PlatformTx, school: SchoolRow): Promise<string[]> {
  const blockers: string[] = []
  if (school.is_demo) blockers.push('The demo school is permanent: it is reset, never offboarded.')
  else if (school.lifecycle_state !== 'offboarded') {
    blockers.push('Offboard the school first (its state must be Offboarded: read-only, nobody can sign in).')
  }
  const { rows } = await tx.execute<{ subdomain: string }>(sql`
    SELECT subdomain FROM schools WHERE training_of = ${school.id}::uuid AND lifecycle_state <> 'offboarded'`)
  if (rows[0]) blockers.push(`Offboard its training sandbox (${rows[0].subdomain}) first.`)
  return blockers
}

/** An export is being prepared right now (one that began long ago is taken to have stopped). */
function exportRunning(row: Row | null, now: Date): boolean {
  const started = row?.export_started_at ? new Date(row.export_started_at) : null
  return row?.status === 'export_running' && started !== null && now.getTime() - started.getTime() < EXPORT_STALE_MS
}

/** A deletion is at work right now: begun, not stopped with a reason, and not so long ago that it must have died. */
function deletionRunning(row: Row | null, now: Date): boolean {
  const started = row?.delete_started_at ? new Date(row.delete_started_at) : null
  return (
    row?.status === 'deleting' &&
    row.delete_problem === null &&
    started !== null &&
    now.getTime() - started.getTime() < DELETE_STALE_MS
  )
}

function certificateOf(row: Row): DeletionCertificate | null {
  const cert = row.certificate
  if (!cert) return null
  return {
    ...cert,
    kept: OFFBOARDING_KEPT.map((k) => ({ ...k, rows: cert.counts.kept[k.table] ?? 0 })),
    backups: BACKUPS_STATEMENT,
  }
}

export async function offboardingView(tx: PlatformTx, schoolId: string, now: Date): Promise<OffboardingView> {
  const school = await schoolOf(tx, schoolId)
  const row = await rowOf(tx, schoolId)
  const blockers = await blockersOf(tx, school)
  const today = istDateOf(now)
  const running = exportRunning(row, now)
  const deleting = deletionRunning(row, now)
  const exportStatus: OffboardingView['export']['status'] = running
    ? 'running'
    : row?.export_ready_at
      ? 'ready'
      : row?.export_problem || row?.status === 'export_running'
        ? 'failed'
        : 'none'
  const why: string[] = [...blockers]
  if (!row?.export_ready_at) why.push('Prepare the export first, and give it to the school.')
  if (!row?.delete_on) why.push('Record the deletion date agreed with the school.')
  else if (row.delete_on > today) why.push(`The agreed date is ${row.delete_on}. Deletion can run from that day.`)
  if (row?.deleted_at) why.push('The school’s data has been deleted.')
  if (deleting) why.push('The deletion is running.')
  return {
    school: {
      id: school.id,
      name: school.name,
      subdomain: school.subdomain,
      state: school.lifecycle_state,
      isDemo: school.is_demo,
      isTraining: school.is_training,
    },
    blockers,
    status: row?.status ?? null,
    export: {
      status: exportStatus,
      startedAt: iso(row?.export_started_at ?? null),
      readyAt: iso(row?.export_ready_at ?? null),
      problem:
        exportStatus === 'failed'
          ? (row?.export_problem ?? 'The export stopped before it finished. Prepare it again.')
          : null,
      parts:
        exportStatus === 'ready'
          ? (row?.export_parts ?? []).map((p) => ({ name: p.name, sizeBytes: p.sizeBytes }))
          : [],
      contents: exportStatus === 'ready' ? (row?.export_contents ?? null) : null,
    },
    deleteOn: row?.delete_on ?? null,
    agreedNote: row?.agreed_note ?? null,
    dryRun: row?.dry_run ?? null,
    canDelete: why.length === 0,
    whyNotDelete: why,
    deletion: {
      status: row?.deleted_at
        ? 'done'
        : deleting
          ? 'running'
          : row?.status === 'deleting' || row?.delete_problem
            ? 'failed'
            : 'none',
      startedAt: iso(row?.delete_started_at ?? null),
      problem:
        row && !row.deleted_at && !deleting && (row.status === 'deleting' || row.delete_problem)
          ? (row.delete_problem ?? 'The deletion stopped before it finished. Run it again.')
          : null,
    },
    certificate: row ? certificateOf(row) : null,
    kept: OFFBOARDING_KEPT,
    today,
  }
}

async function requireReady(tx: PlatformTx, schoolId: string): Promise<{ school: SchoolRow; row: Row | null }> {
  const school = await schoolOf(tx, schoolId, true)
  const blockers = await blockersOf(tx, school)
  if (blockers.length) throw new AppError('conflict', blockers[0]!)
  const row = await rowOf(tx, schoolId, true)
  if (row?.deleted_at) throw new AppError('conflict', 'The school’s data has already been deleted.')
  return { school, row }
}

/** Step 1: marks an export as started and returns its run id (the caller then runs it in the background). */
export async function startOffboardingExport(
  tx: PlatformTx,
  schoolId: string,
  ctx: OffboardingContext,
): Promise<string> {
  await requireOwner(tx, ctx.platformUserId, 'export a school’s data')
  const { row } = await requireReady(tx, schoolId)
  if (exportRunning(row, ctx.now)) throw new AppError('conflict', 'The export is already being prepared.')
  if (row?.status === 'deleting' || row?.files_deleted_at) {
    throw new AppError('conflict', 'The deletion has started: there is nothing left to export.')
  }
  const run = uuidv7(ctx.now.getTime())
  await tx.execute(sql`
    INSERT INTO school_offboardings (school_id, status, started_by, started_at, export_run, export_started_at)
    VALUES (${schoolId}::uuid, 'export_running', ${ctx.platformUserId}::uuid, ${ctx.now.toISOString()}::timestamptz,
            ${run}::uuid, ${ctx.now.toISOString()}::timestamptz)
    ON CONFLICT (school_id) DO UPDATE
      SET status = 'export_running', export_run = excluded.export_run, export_started_at = excluded.export_started_at,
          export_problem = NULL`)
  await audit(tx, ctx, schoolId, 'school.export_started', { run })
  return run
}

export interface OffboardingDeps {
  platformDb: PlatformDatabase
  files: FileStore
  clock: Clock
  log: Logger
  maxPartBytes?: number
}

const inFlight = new Set<Promise<unknown>>()

/** Resolves once every export and deletion started so far has finished (tests, and the server's shutdown). */
export async function offboardingIdle(): Promise<void> {
  while (inFlight.size) await Promise.all(inFlight)
}

/** Runs the export in this process, after the request that started it has answered. Never rejects. */
export function runOffboardingExportInBackground(deps: OffboardingDeps, schoolId: string, run: string): void {
  const work = runOffboardingExport(deps, schoolId, run).catch((error: unknown) =>
    deps.log.error({ err: error, school_id: schoolId }, 'offboarding export failed'),
  )
  inFlight.add(work)
  void work.finally(() => inFlight.delete(work))
}

/** Builds the school's export as platform_app (the school itself is read-only now) and records it on the row. */
export async function runOffboardingExport(deps: OffboardingDeps, schoolId: string, run: string): Promise<void> {
  const { platformDb, files, clock } = deps
  const now = clock.now()
  const dir = await mkdtemp(join(tmpdir(), 'school-os-offboarding-'))
  const zip = new PartedZip({
    dir,
    baseName: `school-data-${now.toISOString().slice(0, 10)}`,
    now,
    ...(deps.maxPartBytes ? { maxPartBytes: deps.maxPartBytes } : {}),
  })
  const uploaded: string[] = []
  try {
    const contents = await buildSchoolExport({
      schoolId,
      run: (fn) => withPlatform(platformDb, fn),
      files,
      zip,
      now,
    })
    const parts: ExportPart[] = []
    for (const part of await zip.finish()) {
      const key = exportFileKey(schoolId, `offboarding-${run}`, part.name)
      await files.putFile({ key, path: part.path, sizeBytes: part.sizeBytes, contentType: 'application/zip' })
      uploaded.push(key)
      parts.push({ key, name: part.name, sizeBytes: part.sizeBytes })
    }
    const superseded = await withPlatform(platformDb, async (tx) => {
      const result = await tx.execute(sql`
        UPDATE school_offboardings
           SET status = CASE WHEN delete_on IS NULL THEN 'export_ready' ELSE 'scheduled' END,
               export_ready_at = ${clock.now().toISOString()}::timestamptz,
               export_parts = ${JSON.stringify(parts)}::jsonb, export_contents = ${JSON.stringify(contents)}::jsonb,
               export_problem = NULL
         WHERE school_id = ${schoolId}::uuid AND export_run = ${run}::uuid AND deleted_at IS NULL
           AND status = 'export_running'`)
      return (result.rowCount ?? 0) === 0
    })
    // A newer run took over while this one worked: its files are not the export on record.
    if (superseded) for (const key of uploaded) await files.delete(key).catch(() => undefined)
  } catch (error) {
    for (const key of uploaded) await files.delete(key).catch(() => undefined)
    await withPlatform(platformDb, (tx) =>
      tx.execute(sql`
        UPDATE school_offboardings
           SET status = CASE WHEN export_ready_at IS NULL THEN 'started' WHEN delete_on IS NULL THEN 'export_ready'
                             ELSE 'scheduled' END,
               export_problem = 'The export could not be prepared. Try again.'
         WHERE school_id = ${schoolId}::uuid AND export_run = ${run}::uuid AND deleted_at IS NULL
           AND status = 'export_running'`),
    ).catch(() => undefined)
    throw error
  } finally {
    await zip.discard().catch(() => undefined)
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** A five-minute link to one part of the export; each link is a platform_audit row. */
export async function offboardingExportLink(
  tx: PlatformTx,
  files: FileStore,
  schoolId: string,
  part: number,
  ctx: OffboardingContext,
): Promise<{ url: string; expiresAt: string }> {
  await requireOwner(tx, ctx.platformUserId, 'download a school’s data')
  const row = await rowOf(tx, schoolId)
  const file =
    row?.export_ready_at && !row.files_deleted_at && row.status !== 'deleting' ? row.export_parts[part] : undefined
  if (!row || !file) throw new AppError('not_found', 'There is no export file to download.')
  const link = await files.presignGet({
    key: file.key,
    fileName: file.name,
    contentType: 'application/zip',
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  await audit(tx, ctx, schoolId, 'school.export_link', { file: file.name, sizeBytes: file.sizeBytes })
  return { url: link.url, expiresAt: link.expiresAt.toISOString() }
}

/** Step 2: the deletion date agreed with the school. */
export async function scheduleDeletion(
  tx: PlatformTx,
  schoolId: string,
  input: { deleteOn: string; note: string },
  ctx: OffboardingContext,
): Promise<void> {
  await requireOwner(tx, ctx.platformUserId, 'schedule a school’s deletion')
  const { row } = await requireReady(tx, schoolId)
  if (!row?.export_ready_at) throw new AppError('conflict', 'Prepare the export first, and give it to the school.')
  if (row.status === 'deleting' || row.files_deleted_at) {
    throw new AppError('conflict', 'The deletion has already started.')
  }
  if (input.deleteOn < istDateOf(ctx.now)) throw invalid('deleteOn', 'The date can’t be in the past.')
  if (!input.note.trim()) throw invalid('note', 'Record how the school agreed to this date (who, when, how).')
  await tx.execute(sql`
    UPDATE school_offboardings
       SET status = 'scheduled', delete_on = ${input.deleteOn}::date, agreed_note = ${input.note.trim()},
           scheduled_by = ${ctx.platformUserId}::uuid, scheduled_at = ${ctx.now.toISOString()}::timestamptz
     WHERE school_id = ${schoolId}::uuid`)
  await audit(tx, ctx, schoolId, 'school.deletion_scheduled', { deleteOn: input.deleteOn, before: row.delete_on })
}

async function countFiles(files: FileStore, schoolId: string): Promise<number> {
  let n = 0
  for await (const object of files.list(schoolPrefix(schoolId))) if (object.key) n++
  return n
}

/** Step 3: what a deletion would remove and keep. Changes nothing but the stored result of this dry run. */
export async function offboardingDryRun(
  platformDb: PlatformDatabase,
  files: FileStore,
  schoolId: string,
  ctx: OffboardingContext,
): Promise<OffboardingCounts & { at: string }> {
  const fileCount = await countFiles(files, schoolId)
  return withPlatform(platformDb, async (tx) => {
    // Allowed before the school is offboarded too: it only counts, and the owner may want the list before deciding.
    const school = await schoolOf(tx, schoolId)
    if (school.is_demo) throw new AppError('conflict', 'The demo school is permanent: it is reset, never offboarded.')
    const row = await rowOf(tx, schoolId)
    if (row?.deleted_at) throw new AppError('conflict', 'The school’s data has already been deleted.')
    const { rows } = await tx.execute<{ counts: Omit<OffboardingCounts, 'files'> }>(
      sql`SELECT offboarding_dry_run(${school.id}::uuid, ${ctx.platformUserId}::uuid) AS counts`,
    )
    const result = { ...rows[0]!.counts, files: fileCount, at: ctx.now.toISOString() }
    if (row) {
      await tx.execute(sql`
        UPDATE school_offboardings SET dry_run = ${JSON.stringify(result)}::jsonb,
               dry_run_at = ${ctx.now.toISOString()}::timestamptz
         WHERE school_id = ${schoolId}::uuid`)
    }
    return result
  })
}

const DELETE_PROBLEMS: Record<string, string> = {
  '42501': 'Only a platform owner can delete a school’s data.',
  OF001: 'The school is not offboarded.',
  OF002: 'The demo school is permanent.',
  OF003: 'The export, the agreed date or the date itself is not there yet.',
  OF004: 'The school’s data has already been deleted.',
  OF005: 'The subdomain typed to confirm is wrong.',
  OF006: 'The school’s files are not deleted yet. Run the deletion again.',
  OF007: 'Some records could not be deleted, so no record was removed. Tell engineering before running it again.',
}

class Rehearsed extends Error {}

/** Calls the database function that deletes the school's rows (it re-checks everything itself). */
async function deleteRows(
  tx: PlatformTx,
  schoolId: string,
  confirm: string,
  ctx: OffboardingContext,
  at: Date,
): Promise<void> {
  await tx.execute(sql`
    UPDATE school_offboardings SET files_deleted_at = coalesce(files_deleted_at, ${at.toISOString()}::timestamptz)
     WHERE school_id = ${schoolId}::uuid AND deleted_at IS NULL`)
  // A big school's delete outlasts the pool's 30 s statement limit; this transaction alone may take longer.
  await tx.execute(sql`SET LOCAL statement_timeout = '30min'`)
  await tx.execute(sql`
    SELECT offboard_delete_school(${schoolId}::uuid, ${ctx.platformUserId}::uuid, ${confirm},
                                  ${ctx.requestId}, ${at.toISOString()}::timestamptz)`)
}

/**
 * Step 4, the part inside the request: every check, then the mark that the deletion has begun. From here no export
 * can start and the date can't move; the work itself (runSchoolDeletion) follows in the background, because removing
 * a school's files and rows outlasts any request.
 */
export async function startSchoolDeletion(
  tx: PlatformTx,
  schoolId: string,
  input: { confirm: string },
  ctx: OffboardingContext,
): Promise<void> {
  const today = istDateOf(ctx.now)
  await requireOwner(tx, ctx.platformUserId, 'delete a school’s data')
  const { school, row } = await requireReady(tx, schoolId)
  if (!row?.export_ready_at) throw new AppError('conflict', 'Prepare the export first, and give it to the school.')
  if (!row.delete_on) throw new AppError('conflict', 'Record the deletion date agreed with the school first.')
  if (row.delete_on > today) {
    throw new AppError('conflict', `The agreed date is ${row.delete_on}. Deletion can run from that day.`)
  }
  if (exportRunning(row, ctx.now)) throw new AppError('conflict', 'An export is being prepared. Wait for it.')
  if (deletionRunning(row, ctx.now)) throw new AppError('conflict', 'The deletion is already running.')
  if (input.confirm.trim().toLowerCase() !== school.subdomain) {
    throw invalid('confirm', "Type the school's subdomain to confirm.")
  }
  await tx.execute(sql`
    UPDATE school_offboardings
       SET status = 'deleting', delete_started_at = ${ctx.now.toISOString()}::timestamptz, delete_problem = NULL
     WHERE school_id = ${schoolId}::uuid`)
  await audit(tx, ctx, schoolId, 'school.deletion_started', { deleteOn: row.delete_on })
}

/** Runs the deletion in this process, after the request that started it has answered. Never rejects. */
export function runSchoolDeletionInBackground(
  deps: OffboardingDeps,
  schoolId: string,
  input: { confirm: string },
  ctx: OffboardingContext,
): void {
  const work = runSchoolDeletion(deps, schoolId, input, ctx).then(
    (certificate) => deps.log.info({ school_id: schoolId, certificate: certificate.number }, 'school data deleted'),
    (error: unknown) => deps.log.error({ err: error, school_id: schoolId }, 'offboarding deletion failed'),
  )
  inFlight.add(work)
  void work.finally(() => inFlight.delete(work))
}

/**
 * The deletion: a rehearsal, the school's files, then its rows, and the certificate. The database function checks
 * everything again (the owner, the state, the export, the date by its own clock, the typed subdomain, the files) and
 * is the only thing that can remove a school's permanent records. A failure is recorded on the row and the whole
 * thing can be run again: files that are gone stay gone, and the rows go all together or not at all.
 */
export async function runSchoolDeletion(
  deps: OffboardingDeps,
  schoolId: string,
  input: { confirm: string },
  ctx: OffboardingContext,
): Promise<DeletionCertificate> {
  const { platformDb, files, clock } = deps
  // A sign of life on the row, so the console can tell a deletion at work from one a restart killed.
  const alive = () =>
    withPlatform(platformDb, (tx) =>
      tx.execute(sql`
        UPDATE school_offboardings SET delete_started_at = ${clock.now().toISOString()}::timestamptz
         WHERE school_id = ${schoolId}::uuid AND deleted_at IS NULL AND status = 'deleting'`),
    ).catch(() => undefined)
  let removed = 0
  try {
    await alive()
    // A: the rehearsal. The row deletion runs in full and is rolled back, so a record that can't be deleted (or any
    // check the database makes) stops the deletion BEFORE a single file is removed.
    await withPlatform(platformDb, async (tx) => {
      await deleteRows(tx, schoolId, input.confirm, ctx, clock.now())
      throw new Rehearsed()
    }).catch((error: unknown) => {
      if (!(error instanceof Rehearsed)) throw error
    })
    // B: the files, everything under the school's folder (the export too: the school has its copy). Listed and
    // removed until nothing is left, so a run that stopped half-way carries on from what remains. The count is saved
    // on its own, so the certificate's number survives a failure in the last step.
    await alive()
    try {
      for (let pass = 0; pass < 5; pass++) {
        const keys: string[] = []
        for await (const object of files.list(schoolPrefix(schoolId))) keys.push(object.key)
        if (!keys.length) break
        for (const key of keys) {
          if (await files.delete(key)) removed++
          if (removed % HEARTBEAT_EVERY_FILES === 0) await alive()
        }
      }
    } finally {
      if (removed) {
        await withPlatform(platformDb, (tx) =>
          tx.execute(sql`
            UPDATE school_offboardings SET files_deleted = coalesce(files_deleted, 0) + ${removed}, export_parts = '[]'::jsonb
             WHERE school_id = ${schoolId}::uuid AND deleted_at IS NULL`),
        )
      }
    }
    // C: the rows, in the same transaction that looks once more for files (an upload that slipped in).
    await alive()
    return await withPlatform(platformDb, async (tx) => {
      await tx.execute(sql`SELECT id FROM schools WHERE id = ${schoolId}::uuid FOR UPDATE`)
      if ((await countFiles(files, schoolId)) > 0) {
        throw new AppError('conflict', 'Some of the school’s files could not be deleted. Run the deletion again.')
      }
      // The certificate's time is when the records went, not when the owner pressed the button.
      await deleteRows(tx, schoolId, input.confirm, ctx, clock.now())
      const row = await rowOf(tx, schoolId)
      const certificate = row ? certificateOf(row) : null
      if (!certificate) throw new Error('offboarding: the deletion wrote no certificate')
      return certificate
    })
  } catch (error) {
    const code = pgCodeOf(error)
    const problem =
      (code && DELETE_PROBLEMS[code]) ||
      (error instanceof AppError ? error.message : 'The deletion stopped before it finished. Run it again.')
    // Nothing has gone (the rehearsal refused, or the file store would not delete): the school is back where it was,
    // 'scheduled', with its export still there to download and its date still changeable. Once a file has gone it
    // stays 'deleting': the only way on is to run it again.
    await withPlatform(platformDb, (tx) =>
      tx.execute(sql`
        UPDATE school_offboardings
           SET delete_problem = ${problem.slice(0, 500)},
               status = CASE WHEN ${removed} = 0 AND coalesce(files_deleted, 0) = 0 AND files_deleted_at IS NULL
                             THEN 'scheduled' ELSE status END
         WHERE school_id = ${schoolId}::uuid AND deleted_at IS NULL`),
    ).catch(() => undefined)
    throw error
  }
}
