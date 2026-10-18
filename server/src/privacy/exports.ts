// Data exports (Prompt 35; PRD CMP-3): the rows that track them, the job that builds them and the short-lived links
// that hand them over. The files are zip archives of CSV and documents in the file store
// (schools/<school>/exports/<export>/...), never an email attachment and never a response body: a download is a signed
// link that lasts five minutes, and every link given out is audited.
//
//   family   a guardian's own record and their children's (export-family.ts): what a parent may be given
//   student  one student's file, built the same way (so it is safe to hand to the family)
//   school   every row the school has, and every file (export-school.ts): for the school's own leaders
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import {
  EXPORT_KEEP_DAYS,
  type ExportScope,
  type ExportStatus,
  type ExportSummary,
  type SchoolExport,
} from '@shared/privacy'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import { DOWNLOAD_LINK_SECONDS, exportFileKey, type FileStore } from '../storage/files'
import { buildFamilyExport } from './export-family'
import { buildSchoolExport } from './export-school'
import { PartedZip } from './zip'

export interface ExportPart {
  key: string
  name: string
  sizeBytes: number
}

type ExportRow = {
  id: string
  scope: ExportScope
  guardian_id: string | null
  student_id: string | null
  status: ExportStatus
  parts: ExportPart[]
  contents: Record<string, number> | null
  problem: string | null
  requested_by: string
  requested_by_name: string
  requested_at: Date | string
  ready_at: Date | string | null
  expires_at: Date | string | null
}

const iso = (v: Date | string | null) => (v === null ? null : (v instanceof Date ? v : new Date(v)).toISOString())

export const exportSummary = (r: ExportRow): ExportSummary => ({
  id: r.id,
  status: r.status,
  requestedAt: iso(r.requested_at)!,
  readyAt: iso(r.ready_at),
  expiresAt: iso(r.expires_at),
  parts: r.status === 'ready' ? r.parts.map((p) => ({ name: p.name, sizeBytes: p.sizeBytes })) : [],
  contents: r.contents,
  problem: r.problem,
})

const COLUMNS = sql`id, scope, guardian_id, student_id, status, parts, contents, problem, requested_by,
                    requested_by_name, requested_at, ready_at, expires_at`

export async function exportById({ tx }: SchoolScope, id: string, lock = false): Promise<ExportRow | null> {
  const { rows } = await tx.execute<ExportRow>(
    sql`SELECT ${COLUMNS} FROM privacy_exports WHERE id = ${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`,
  )
  return rows[0] ?? null
}

export async function exportsById({ tx }: SchoolScope, ids: readonly string[]): Promise<Map<string, ExportSummary>> {
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<ExportRow>(
    sql`SELECT ${COLUMNS} FROM privacy_exports WHERE id = ANY(${sql.param([...ids])}::uuid[])`,
  )
  return new Map(rows.map((r) => [r.id, exportSummary(r)]))
}

/** The exports the school's leaders asked for (student and whole-school), newest first. */
export async function listSchoolExports({ tx }: SchoolScope): Promise<SchoolExport[]> {
  const { rows } = await tx.execute<ExportRow & { first_name: string | null; last_name: string | null }>(sql`
    SELECT e.id, e.scope, e.guardian_id, e.student_id, e.status, e.parts, e.contents, e.problem, e.requested_by,
           e.requested_by_name, e.requested_at, e.ready_at, e.expires_at, s.first_name, s.last_name
      FROM privacy_exports e
      LEFT JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id
     WHERE e.scope IN ('student', 'school')
     ORDER BY e.requested_at DESC, e.id DESC LIMIT 50`)
  return rows.map((r) => ({
    ...exportSummary(r),
    scope: r.scope,
    student: r.student_id ? { id: r.student_id, name: [r.first_name, r.last_name].filter(Boolean).join(' ') } : null,
    requestedByName: r.requested_by_name,
  }))
}

/** A new export, queued. The caller enqueues the job in the same transaction. */
export async function createExport(
  { tx, schoolId }: SchoolScope,
  input: {
    scope: ExportScope
    guardianId?: string | null
    studentId?: string | null
    by: { userId: string; name: string }
    now: Date
  },
): Promise<string> {
  const id = uuidv7(input.now.getTime())
  await tx.execute(sql`
    INSERT INTO privacy_exports (id, school_id, scope, guardian_id, student_id, status, requested_by,
                                 requested_by_name, requested_at)
    VALUES (${id}::uuid, ${schoolId}::uuid, ${input.scope}, ${input.guardianId ?? null}::uuid,
            ${input.studentId ?? null}::uuid, 'queued', ${input.by.userId}::uuid, ${input.by.name},
            ${input.now.toISOString()}::timestamptz)`)
  return id
}

/**
 * A five-minute link to one part of a ready export, and one more on its download count. Null when the export isn't
 * ready (or has expired) or has no such part.
 */
export async function exportLink(
  scope: SchoolScope,
  files: FileStore,
  row: ExportRow,
  part: number,
  now: Date,
): Promise<{ url: string; expiresAt: string; name: string } | null> {
  const file = row.parts[part]
  const expires = row.expires_at ? new Date(row.expires_at) : null
  if (row.status !== 'ready' || !file || (expires && expires <= now)) return null
  const link = await files.presignGet({
    key: file.key,
    fileName: file.name,
    contentType: 'application/zip',
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  await scope.tx.execute(sql`UPDATE privacy_exports SET downloads = downloads + 1 WHERE id = ${row.id}::uuid`)
  return { url: link.url, expiresAt: link.expiresAt.toISOString(), name: file.name }
}

export interface ExportJobDeps {
  db: Database
  files: FileStore
  clock: Clock
  log: Logger
  /** Smaller parts in tests. */
  maxPartBytes?: number
}

const baseNameOf = (scope: ExportScope, at: Date) =>
  `${scope === 'school' ? 'school-data' : scope === 'student' ? 'student-data' : 'my-data'}-${at.toISOString().slice(0, 10)}`

/**
 * Builds one export (the privacy-export job; also run directly by tests). Short transactions: claim the row, read the
 * data a table at a time, upload the parts, then mark it ready. A failure is recorded on the row (in words a person
 * can act on), its files are removed, and the error is rethrown so the queue retries.
 */
export async function runExport(
  deps: ExportJobDeps,
  schoolId: string,
  exportId: string,
): Promise<Record<string, unknown>> {
  const { db, files, clock, log } = deps
  const now = clock.now()
  const claimed = await withSchool(db, schoolId, async (scope) => {
    const row = await exportById(scope, exportId, true)
    if (!row || row.status === 'ready' || row.status === 'expired') return null
    await scope.tx.execute(sql`
      UPDATE privacy_exports SET status = 'running', started_at = ${now.toISOString()}::timestamptz, problem = NULL
       WHERE id = ${exportId}::uuid`)
    return row
  })
  if (!claimed) return { skipped: 1 }
  const dir = await mkdtemp(join(tmpdir(), 'school-os-export-'))
  const zip = new PartedZip({
    dir,
    baseName: baseNameOf(claimed.scope, now),
    now,
    ...(deps.maxPartBytes ? { maxPartBytes: deps.maxPartBytes } : {}),
  })
  const uploaded: string[] = []
  try {
    const run = <T>(fn: (scope: SchoolScope) => Promise<T>) => withSchool(db, schoolId, fn)
    const contents =
      claimed.scope === 'school'
        ? await buildSchoolExport({ schoolId, run: (fn) => run((scope) => fn(scope.tx)), files, zip, now })
        : await buildFamilyExport({
            run,
            files,
            zip,
            now,
            guardianId: claimed.guardian_id,
            studentId: claimed.student_id,
          })
    const written = await zip.finish()
    const parts: ExportPart[] = []
    for (const part of written) {
      const key = exportFileKey(schoolId, exportId, part.name)
      await files.putFile({ key, path: part.path, sizeBytes: part.sizeBytes, contentType: 'application/zip' })
      uploaded.push(key)
      parts.push({ key, name: part.name, sizeBytes: part.sizeBytes })
    }
    const ready = clock.now()
    const expires = new Date(ready.getTime() + EXPORT_KEEP_DAYS * 24 * 60 * 60 * 1000)
    const kept = await withSchool(db, schoolId, async ({ tx }) => {
      const marked = await tx.execute(sql`
        UPDATE privacy_exports
           SET status = 'ready', parts = ${JSON.stringify(parts)}::jsonb, contents = ${JSON.stringify(contents)}::jsonb,
               ready_at = ${ready.toISOString()}::timestamptz, expires_at = ${expires.toISOString()}::timestamptz
         WHERE id = ${exportId}::uuid AND status = 'running'`)
      if ((marked.rowCount ?? 0) === 0) return false
      // A parent's request to see their data is answered by the export itself.
      await tx.execute(sql`
        UPDATE data_requests
           SET status = 'completed', closed_at = ${ready.toISOString()}::timestamptz
         WHERE export_id = ${exportId}::uuid AND kind = 'access' AND status IN ('open', 'in_progress')`)
      return true
    })
    // The export's record went while it was being built (the student was erased): nothing points at these files any
    // more, so nothing would ever expire them. They go now.
    if (!kept) {
      for (const key of uploaded) await files.delete(key)
      return { discarded: 1 }
    }
    return { parts: parts.length, bytes: parts.reduce((n, p) => n + p.sizeBytes, 0) }
  } catch (error) {
    for (const key of uploaded) await files.delete(key).catch(() => undefined)
    await withSchool(db, schoolId, ({ tx }) =>
      tx.execute(sql`
        UPDATE privacy_exports SET status = 'failed', problem = 'The export could not be prepared. Try again.'
         WHERE id = ${exportId}::uuid AND status = 'running'`),
    ).catch((e: unknown) => log.error({ err: e, school_id: schoolId }, 'privacy export: could not record the failure'))
    throw error
  } finally {
    await zip.discard().catch(() => undefined)
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Removes the files of exports past their time (the nightly job). Returns how many exports expired. */
export async function expireExports(
  db: Database,
  files: FileStore,
  schoolId: string,
  now: Date,
  dryRun: boolean,
): Promise<number> {
  const due = await withSchool(db, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string; parts: ExportPart[] }>(sql`
      SELECT id, parts FROM privacy_exports
       WHERE status = 'ready' AND expires_at <= ${now.toISOString()}::timestamptz ORDER BY id`)
    return rows
  })
  if (dryRun) return due.length
  for (const row of due) {
    // Files first: a row marked expired never has files left behind it.
    for (const part of row.parts) await files.delete(part.key)
    await withSchool(db, schoolId, ({ tx }) =>
      tx.execute(sql`UPDATE privacy_exports SET status = 'expired', parts = '[]'::jsonb WHERE id = ${row.id}::uuid`),
    )
  }
  return due.length
}

export function assertExportReady(row: ExportRow | null): asserts row is ExportRow {
  if (!row) throw new AppError('not_found', 'No such export.')
}
