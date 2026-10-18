// Rights requests (Prompt 35; PRD CMP-2): a guardian asks to see, correct or erase data, or raises a complaint; the
// school handles it. Each request has a number (DR-<n>), a due date from the school's own target, and a trail in the
// audit log (the routes write it). A request's text is the guardian's own words: it is never logged or audited.
import { sql } from 'drizzle-orm'
import {
  requestDueOn,
  requestMoveAllowed,
  type ErasureOutcome,
  type ErasurePlan,
  type PrivacyRequest,
  type RequestKind,
  type RequestStatus,
} from '@shared/privacy'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { exportsById } from './exports'

export type RequestRow = {
  id: string
  number: number
  kind: RequestKind
  status: RequestStatus
  guardian_id: string | null
  student_id: string | null
  raised_via: 'app' | 'school'
  raised_by: string
  raised_by_name: string
  raised_at: Date | string
  due_on: string
  details: string | null
  response: string | null
  handled_by_name: string | null
  closed_at: Date | string | null
  export_id: string | null
  reviewed_by: string | null
  reviewed_by_name: string | null
  reviewed_at: Date | string | null
  erasure_started_at: Date | string | null
  erasure_plan: ErasurePlan | null
  executed_by_name: string | null
  executed_at: Date | string | null
  outcome: ErasureOutcome | null
  student_first: string | null
  student_last: string | null
  admission_no: string | null
  guardian_name: string | null
}

const iso = (v: Date | string | null) => (v === null ? null : (v instanceof Date ? v : new Date(v)).toISOString())

const SELECT = sql`
  SELECT r.id, r.number, r.kind, r.status, r.guardian_id, r.student_id, r.raised_via, r.raised_by, r.raised_by_name,
         r.raised_at, r.due_on::text AS due_on, r.details, r.response, r.handled_by_name, r.closed_at, r.export_id,
         r.reviewed_by, r.reviewed_by_name, r.reviewed_at, r.erasure_started_at, r.erasure_plan, r.executed_by_name, r.executed_at, r.outcome,
         s.first_name AS student_first, s.last_name AS student_last, s.admission_no, g.name AS guardian_name
    FROM data_requests r
    LEFT JOIN students s ON s.school_id = r.school_id AND s.id = r.student_id
    LEFT JOIN guardians g ON g.school_id = r.school_id AND g.id = r.guardian_id`

async function toRequests(scope: SchoolScope, rows: readonly RequestRow[], today: string): Promise<PrivacyRequest[]> {
  const exports = await exportsById(
    scope,
    rows.flatMap((r) => (r.export_id ? [r.export_id] : [])),
  )
  return rows.map((r) => ({
    id: r.id,
    ref: `DR-${r.number}`,
    kind: r.kind,
    status: r.status,
    student: r.student_id
      ? {
          id: r.student_id,
          name: [r.student_first, r.student_last].filter(Boolean).join(' '),
          admissionNo: r.admission_no ?? '',
        }
      : null,
    guardian: r.guardian_id ? { id: r.guardian_id, name: r.guardian_name ?? '' } : null,
    raisedVia: r.raised_via,
    raisedByName: r.raised_by_name,
    raisedAt: iso(r.raised_at)!,
    dueOn: r.due_on,
    overdue: r.closed_at === null && r.due_on < today,
    details: r.details,
    response: r.response,
    handledByName: r.handled_by_name,
    closedAt: iso(r.closed_at),
    export: r.export_id ? (exports.get(r.export_id) ?? null) : null,
    erasure:
      r.kind === 'erasure'
        ? {
            reviewedByName: r.reviewed_by_name,
            reviewedAt: iso(r.reviewed_at),
            startedAt: iso(r.erasure_started_at),
            executedByName: r.executed_by_name,
            executedAt: iso(r.executed_at),
            outcome: r.outcome,
          }
        : null,
  }))
}

export interface RequestFilter {
  /** A parent: only requests raised by one of their own guardian rows. */
  guardianIds?: readonly string[]
  status?: 'open' | 'closed'
  ids?: readonly string[]
}

/** Requests, open ones first and the most urgent of those on top. */
export async function listRequests(
  scope: SchoolScope,
  filter: RequestFilter,
  today: string,
): Promise<PrivacyRequest[]> {
  const { rows } = await scope.tx.execute<RequestRow>(sql`
    ${SELECT}
     WHERE TRUE
       ${filter.guardianIds ? sql`AND r.guardian_id = ANY(${sql.param([...filter.guardianIds])}::uuid[])` : sql``}
       ${filter.ids ? sql`AND r.id = ANY(${sql.param([...filter.ids])}::uuid[])` : sql``}
       ${filter.status === 'open' ? sql`AND r.closed_at IS NULL` : sql``}
       ${filter.status === 'closed' ? sql`AND r.closed_at IS NOT NULL` : sql``}
     ORDER BY (r.closed_at IS NOT NULL), r.due_on, r.number DESC
     LIMIT 200`)
  return toRequests(scope, rows, today)
}

export async function requestRow(
  { tx }: SchoolScope,
  id: string,
  options: { lock?: boolean } = {},
): Promise<RequestRow | null> {
  // Locked without the joins (FOR UPDATE can't take the nullable side of an outer join), then read with them.
  if (options.lock) await tx.execute(sql`SELECT 1 FROM data_requests WHERE id = ${id}::uuid FOR UPDATE`)
  const { rows } = await tx.execute<RequestRow>(sql`${SELECT} WHERE r.id = ${id}::uuid`)
  return rows[0] ?? null
}

export async function oneRequest(scope: SchoolScope, id: string, today: string): Promise<PrivacyRequest> {
  const [request] = await listRequests(scope, { ids: [id] }, today)
  if (!request) throw new AppError('not_found', 'No such request.')
  return request
}

export interface RaiseInput {
  kind: RequestKind
  guardianId: string
  studentId: string | null
  details: string | null
  via: 'app' | 'school'
  by: { userId: string; name: string }
  now: Date
  targetDays: number
}

/** A new request, numbered under the school's lock. An open request of the same kind about the same child is refused. */
export async function raiseRequest(scope: SchoolScope, input: RaiseInput): Promise<{ id: string; number: number }> {
  const { tx, schoolId } = scope
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`data_request_number:${schoolId}`}, 0))`)
  const { rows: open } = await tx.execute<{ number: number }>(sql`
    SELECT number FROM data_requests
     WHERE guardian_id = ${input.guardianId}::uuid AND kind = ${input.kind} AND closed_at IS NULL
       AND student_id IS NOT DISTINCT FROM ${input.studentId}::uuid
     LIMIT 1`)
  if (open[0] && input.kind !== 'grievance') {
    throw new AppError('conflict', `DR-${open[0].number} is already open for this. The school is working on it.`)
  }
  const { rows: last } = await tx.execute<{ n: number }>(
    sql`SELECT coalesce(max(number), 0)::int AS n FROM data_requests`,
  )
  const number = (last[0]?.n ?? 0) + 1
  const id = uuidv7(input.now.getTime())
  await tx.execute(sql`
    INSERT INTO data_requests (id, school_id, number, kind, status, guardian_id, student_id, raised_via, raised_by,
                               raised_by_name, raised_at, due_on, details)
    VALUES (${id}::uuid, ${schoolId}::uuid, ${number}, ${input.kind}, 'open', ${input.guardianId}::uuid,
            ${input.studentId}::uuid, ${input.via}, ${input.by.userId}::uuid, ${input.by.name},
            ${input.now.toISOString()}::timestamptz, ${requestDueOn(istDateOf(input.now), input.targetDays)}::date,
            ${input.details})`)
  return { id, number }
}

/** The school moves a request on, with its answer. Returns the status before. */
export async function decideRequest(
  scope: SchoolScope,
  row: RequestRow,
  input: { status: RequestStatus; response: string | null; by: { userId: string; name: string }; now: Date },
): Promise<void> {
  if (!requestMoveAllowed(row.kind, row.status, input.status)) {
    throw new AppError(
      'conflict',
      row.kind === 'erasure' && input.status === 'completed'
        ? 'An erasure request is completed by running the erasure, after its review.'
        : 'This request can’t move to that status.',
    )
  }
  if (row.erasure_started_at !== null) {
    throw new AppError('conflict', 'The erasure has started. It can only be run to its end.')
  }
  const closing = input.status === 'completed' || input.status === 'rejected'
  if (closing && !input.response?.trim()) {
    const message = 'Write the answer the parent will see.'
    throw new AppError('validation_failed', message, { details: [{ path: 'response', message, code: 'custom' }] })
  }
  await scope.tx.execute(sql`
    UPDATE data_requests
       SET status = ${input.status},
           response = coalesce(${input.response?.trim() || null}, response),
           handled_by = ${input.by.userId}::uuid, handled_by_name = ${input.by.name},
           closed_at = ${closing ? input.now.toISOString() : null}::timestamptz
     WHERE id = ${row.id}::uuid`)
}

/** The parent takes their own open request back. */
export async function withdrawRequest(scope: SchoolScope, row: RequestRow, now: Date): Promise<void> {
  if (row.closed_at !== null) throw new AppError('conflict', 'This request is already closed.')
  if (row.erasure_started_at !== null) {
    throw new AppError('conflict', 'The school has started the erasure. It can’t be withdrawn now.')
  }
  await scope.tx.execute(sql`
    UPDATE data_requests SET status = 'withdrawn', closed_at = ${now.toISOString()}::timestamptz
     WHERE id = ${row.id}::uuid`)
}

export async function attachExport({ tx }: SchoolScope, requestId: string, exportId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE data_requests SET export_id = ${exportId}::uuid, status = 'in_progress'
     WHERE id = ${requestId}::uuid AND closed_at IS NULL`)
}

/** How many requests wait for the school (the count on Settings → Privacy). */
export async function openRequestCount({ tx }: SchoolScope): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM data_requests WHERE closed_at IS NULL`,
  )
  return rows[0]?.n ?? 0
}
