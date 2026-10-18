// Reimbursement claims (Prompt 28; PRD HR-2): a staff member claims money they spent, with its bill; the principal or
// the admin approves or rejects it (never their own); the office pays an approved claim with a month's salary or
// separately. Amounts are integer paise. What was claimed never changes: a claim only moves through its states.
//
// The bill lives in the private file store (Prompt 9's FileStore), like a circular's attachment. The file never passes
// through the API:
//   1. requestReceiptUpload: a new upload id and a signed PUT link for
//      schools/<school>/claims/<claimant's staff id>/<upload id>/<file name>, bound to the type and size asked for;
//   2. the app PUTs the file;
//   3. the claim names the upload when it is submitted: the API rebuilds the key from the school, the claimant and the
//      upload (never from the request), checks the store holds exactly that file, and records it.
// So a claim can only ever point at a file its own claimant uploaded, in its own school. Downloads are 5-minute signed
// links, for the claimant or someone who reads HR.
import { sql, type SQL } from 'drizzle-orm'
import {
  claimNumber,
  claimPayoutProblem,
  claimReceiptProblem,
  type ApiClaim,
  type ClaimPayout,
  type ClaimPayoutBody,
  type ClaimReceiptInput,
  type ClaimReceiptTicket,
  type ClaimStatusKey,
  type ClaimTypeKey,
  type SubmitClaimBody,
} from '@shared/hr'
import type { Page } from '@shared/people'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { orderedUuidv7, uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'
import { DOWNLOAD_LINK_SECONDS, safeFileName, UPLOAD_LINK_SECONDS, type FileStore } from '../storage/files'
import { toHrStaff, type HrActor } from './common'
import { assertUploadedType } from '../storage/sniff'

// ── The bill ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where one upload of a claim's bill lives: inside the school's prefix, under the claimant. */
export function claimReceiptKey(schoolId: string, staffId: string, uploadId: string, fileName: string): string {
  return `schools/${schoolId}/claims/${staffId}/${uploadId.toLowerCase()}/${safeFileName(fileName)}`
}

export async function requestReceiptUpload(
  schoolId: string,
  staffId: string,
  input: Omit<ClaimReceiptInput, 'uploadId'>,
  deps: { clock: Clock; files: FileStore },
): Promise<ClaimReceiptTicket> {
  const problem = claimReceiptProblem(input)
  if (problem) throw new AppError('bad_request', problem)
  const uploadId = orderedUuidv7(deps.clock.now().getTime())
  const upload = await deps.files.presignPut({
    key: claimReceiptKey(schoolId, staffId, uploadId, input.fileName),
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresInSeconds: UPLOAD_LINK_SECONDS,
  })
  return {
    uploadId,
    method: 'PUT',
    url: upload.url,
    headers: upload.headers,
    expiresAt: upload.expiresAt.toISOString(),
  }
}

/** The stored file for the upload a claim names, checked against what the claim says it is. */
async function verifiedReceipt(
  schoolId: string,
  staffId: string,
  input: ClaimReceiptInput,
  files: FileStore,
): Promise<{ key: string; name: string; type: string; size: number }> {
  const problem = claimReceiptProblem(input)
  if (problem) throw new AppError('bad_request', problem)
  const key = claimReceiptKey(schoolId, staffId, input.uploadId, input.fileName)
  const stored = await files.head(key)
  if (!stored) throw new AppError('conflict', 'The bill has not arrived yet. Upload it, then try again.')
  if (stored.sizeBytes !== input.sizeBytes || (stored.contentType && stored.contentType !== input.contentType)) {
    throw new AppError('bad_request', 'The uploaded bill does not match what was described.')
  }
  await assertUploadedType(files, key, input.contentType)
  return { key, name: safeFileName(input.fileName), type: input.contentType, size: input.sizeBytes }
}

// ── Claims ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface ClaimRow extends Record<string, unknown> {
  id: string
  claim_no: number
  staff_id: string
  employee_id: string
  staff_name: string
  designation: string | null
  department: string | null
  claim_type: ClaimTypeKey
  amount_paise: string | number
  expense_date: string
  description: string
  receipt_key: string | null
  receipt_name: string | null
  receipt_type: string | null
  receipt_size: string | number | null
  status: ClaimStatusKey
  submitted_by: string | null
  submitted_at: Date | string
  decided_by_staff_id: string | null
  decided_by_name: string | null
  decided_at: Date | string | null
  decision_note: string | null
  payout: ClaimPayout | null
  payroll_month: string | null
  paid_on: string | null
  paid_reference: string | null
}

const SELECT_CLAIM = sql`
  SELECT c.id, c.claim_no, c.staff_id, st.employee_id, st.name AS staff_name, st.designation, st.department,
         c.claim_type, c.amount_paise, c.expense_date::text AS expense_date, c.description, c.receipt_key,
         c.receipt_name, c.receipt_type, c.receipt_size, c.status, c.submitted_by, c.submitted_at,
         c.decided_by_staff_id, c.decided_by_name, c.decided_at, c.decision_note, c.payout, c.payroll_month,
         c.paid_on::text AS paid_on, c.paid_reference
    FROM staff_claims c
    JOIN staff st ON st.school_id = c.school_id AND st.id = c.staff_id`

function toClaim(r: ClaimRow): ApiClaim {
  return {
    id: r.id,
    number: claimNumber(Number(r.claim_no)),
    staff: toHrStaff({
      id: r.staff_id,
      employee_id: r.employee_id,
      name: r.staff_name,
      designation: r.designation,
      department: r.department,
    }),
    type: r.claim_type,
    amountPaise: Number(r.amount_paise),
    expenseDate: r.expense_date,
    description: r.description,
    // Never the key: a bill is reached only through its signed link.
    receipt:
      r.receipt_key && r.receipt_name
        ? { fileName: r.receipt_name, contentType: r.receipt_type ?? '', sizeBytes: Number(r.receipt_size ?? 0) }
        : null,
    status: r.status,
    submittedAt: new Date(r.submitted_at).toISOString(),
    submittedOn: istDateOf(new Date(r.submitted_at)),
    decidedOn: r.decided_at ? istDateOf(new Date(r.decided_at)) : null,
    decidedBy: r.decided_by_name ? { staffId: r.decided_by_staff_id, name: r.decided_by_name } : null,
    note: r.decision_note,
    payout: r.payout,
    payrollMonth: r.payroll_month,
    paidOn: r.paid_on,
    paidReference: r.paid_reference,
  }
}

export async function getClaim({ tx }: SchoolScope, id: string): Promise<ApiClaim | null> {
  const { rows } = await tx.execute<ClaimRow>(sql`${SELECT_CLAIM} WHERE c.id = ${id}`)
  return rows[0] ? toClaim(rows[0]) : null
}

async function lockedClaim({ tx }: SchoolScope, id: string): Promise<ClaimRow | null> {
  const { rows } = await tx.execute<ClaimRow>(sql`${SELECT_CLAIM} WHERE c.id = ${id} FOR UPDATE OF c`)
  return rows[0] ?? null
}

export interface ClaimListOptions {
  staffId?: string
  status?: ClaimStatusKey
  payrollMonth?: string
  page: number
  limit: number
}

/** Claims: waiting first, then approved (to pay), then paid and rejected; newest first within each. */
export async function listClaims(scope: SchoolScope, options: ClaimListOptions): Promise<Page<ApiClaim>> {
  const where: SQL[] = [sql`true`]
  if (options.staffId) where.push(sql`c.staff_id = ${options.staffId}`)
  if (options.status) where.push(sql`c.status = ${options.status}`)
  if (options.payrollMonth) where.push(sql`c.payout = 'payroll' AND c.payroll_month = ${options.payrollMonth}`)
  const condition = sql.join(where, sql` AND `)
  const { rows: totals } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM staff_claims c WHERE ${condition}`,
  )
  const { rows } = await scope.tx.execute<ClaimRow>(sql`${SELECT_CLAIM} WHERE ${condition}
     ORDER BY CASE c.status WHEN 'submitted' THEN 0 WHEN 'approved' THEN 1 WHEN 'paid' THEN 2 ELSE 3 END,
              c.submitted_at DESC, c.claim_no DESC
     LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`)
  return { items: rows.map(toClaim), total: totals[0]?.n ?? 0, page: options.page, limit: options.limit }
}

/** How many of a person's claims their own list returns. */
const OWN_LIST_LIMIT = 300

/** A person's own claims, newest first. */
export async function claimsOf(scope: SchoolScope, staffId: string): Promise<ApiClaim[]> {
  const { rows } = await scope.tx.execute<ClaimRow>(sql`${SELECT_CLAIM} WHERE c.staff_id = ${staffId}
     ORDER BY c.submitted_at DESC, c.claim_no DESC LIMIT ${OWN_LIST_LIMIT}`)
  return rows.map(toClaim)
}

/**
 * A staff member's own claim (submitted). The number is the school's next (serialised per school). A bill it names
 * must be in the store under the claimant's own upload, with the type and size described.
 */
export async function submitClaim(
  scope: SchoolScope,
  deps: { clock: Clock; files: FileStore },
  staffId: string,
  input: SubmitClaimBody,
  context: { userId: string },
): Promise<ApiClaim> {
  const receipt = input.receipt ? await verifiedReceipt(scope.schoolId, staffId, input.receipt, deps.files) : null
  await lockSeries(scope, 'staff-claims')
  if (receipt) {
    // One bill backs one claim (the table's unique key says so too): the same upload can't be claimed twice.
    const { rows: used } = await scope.tx.execute(sql`SELECT 1 FROM staff_claims WHERE receipt_key = ${receipt.key}`)
    if (used.length) {
      throw new AppError('conflict', 'That bill is already attached to another claim.', {
        details: { reason: 'receipt_reused' },
      })
    }
  }
  const { rows } = await scope.tx.execute<{ next: number }>(
    sql`SELECT coalesce(max(claim_no), 0) + 1 AS next FROM staff_claims`,
  )
  const id = uuidv7(deps.clock.now().getTime())
  await scope.tx.execute(sql`
    INSERT INTO staff_claims (id, school_id, claim_no, staff_id, claim_type, amount_paise, expense_date, description,
                              receipt_key, receipt_name, receipt_type, receipt_size, status, submitted_by, submitted_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${Number(rows[0]!.next)}, ${staffId}::uuid, ${input.type},
            ${input.amountPaise}, ${input.expenseDate}::date, ${input.description.trim()}, ${receipt?.key ?? null},
            ${receipt?.name ?? null}, ${receipt?.type ?? null}, ${receipt?.size ?? null}, 'submitted',
            ${context.userId}::uuid, ${deps.clock.now().toISOString()}::timestamptz)`)
  return (await getClaim(scope, id))!
}

const refusal = (reason: string, message: string, details: Record<string, unknown> = {}) =>
  new AppError('conflict', message, { details: { reason, ...details } })

/**
 * The decision on a submitted claim, by someone who decides claims and is not its claimant (403: nobody approves
 * their own). A claim decided already is refused (409): a decision is made once.
 */
export async function decideClaim(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  input: { decision: 'approved' | 'rejected'; note?: string | null },
  actor: HrActor,
): Promise<{ before: ApiClaim; after: ApiClaim }> {
  const row = await lockedClaim(scope, id)
  if (!row) throw new AppError('not_found', 'No such claim.')
  if ((actor.staffId && actor.staffId === row.staff_id) || (row.submitted_by && row.submitted_by === actor.userId)) {
    throw new AppError('forbidden', "You can't decide your own claim.", { details: { reason: 'own_claim' } })
  }
  if (row.status !== 'submitted') {
    throw refusal('already_decided', 'This claim was already decided.', {
      status: row.status,
      decidedBy: row.decided_by_name,
    })
  }
  await scope.tx.execute(sql`
    UPDATE staff_claims
       SET status = ${input.decision}, decided_by = ${actor.userId}::uuid, decided_by_staff_id = ${actor.staffId}::uuid,
           decided_by_name = ${actor.name}, decided_at = ${clock.now().toISOString()}::timestamptz,
           decision_note = ${input.note?.trim() || null}
     WHERE id = ${id} AND status = 'submitted'`)
  return { before: toClaim(row), after: (await getClaim(scope, id))! }
}

/**
 * How an approved claim is paid (shared/hr.ts claimPayoutProblem). "payroll": it is set for a payroll month and stays
 * approved: ready for that run, which marks it paid (settlePayrollClaims). "separate": it is paid now, outside
 * payroll. Until it is paid the payout can be chosen again (moved to another month, or paid separately instead).
 * Nobody pays their own claim (403), as nobody approves it.
 */
export async function setClaimPayout(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  body: ClaimPayoutBody,
  actor: HrActor,
  today: string,
): Promise<{ before: ApiClaim; after: ApiClaim }> {
  // Under the school's payroll lock (Prompt 29): a payout can't slip between a run being worked out and being locked.
  await lockSeries(scope, 'payroll')
  const row = await lockedClaim(scope, id)
  if (!row) throw new AppError('not_found', 'No such claim.')
  if ((actor.staffId && actor.staffId === row.staff_id) || (row.submitted_by && row.submitted_by === actor.userId)) {
    throw new AppError('forbidden', "You can't pay your own claim.", { details: { reason: 'own_claim' } })
  }
  // A claim on a locked run's payslip is paid with that run and no other way; and a month whose payroll is locked
  // takes no more claims (migration 0029's claim guard refuses both for every writer).
  const { rows: inRun } = await scope.tx.execute<{ month: string }>(sql`
    SELECT r.month FROM payslip_lines l JOIN payroll_runs r ON r.school_id = l.school_id AND r.id = l.run_id
     WHERE l.claim_id = ${id} AND r.status IN ('locked', 'published')`)
  if (inRun[0]) {
    throw refusal(
      'in_locked_payroll',
      `This claim is in the locked payroll of ${inRun[0].month}: it is paid with it.`,
      {
        month: inRun[0].month,
      },
    )
  }
  if (body.method === 'payroll') {
    const { rows: locked } = await scope.tx.execute(
      sql`SELECT 1 FROM payroll_runs WHERE month = ${body.payrollMonth} AND status IN ('locked', 'published')`,
    )
    if (locked.length) {
      throw refusal('payroll_locked', "That month's payroll is locked. Choose a later month, or pay it separately.", {
        month: body.payrollMonth,
      })
    }
  }
  // Never before the claim was made. The demo school's day is fixed (10 September 2026) while a claim made through
  // the API is stamped by the real clock, so there the bound is the school's day itself.
  const submitted = istDateOf(new Date(row.submitted_at))
  let problem = claimPayoutProblem(
    { status: row.status, submittedOn: submitted < today ? submitted : today },
    body,
    today,
  )
  // An earlier month is still fine while its payroll is yet to be locked here (September's run made in October):
  // its run is open, or it comes after the school's latest run.
  if (problem === 'month_past' && body.method === 'payroll') {
    const { rows: runs } = await scope.tx.execute<{ open: boolean; latest: string | null }>(sql`
      SELECT coalesce(bool_or(month = ${body.payrollMonth} AND status IN ('draft', 'calculated')), false) AS open,
             max(month) AS latest
        FROM payroll_runs`)
    if (runs[0]?.open || (runs[0]?.latest && runs[0].latest < body.payrollMonth)) problem = null
  }
  if (problem === 'not_approved') {
    throw refusal('not_approved', 'Only an approved claim that is not paid yet can be paid.', { status: row.status })
  }
  if (problem === 'month_past')
    throw new AppError('bad_request', "That month's payroll has passed. Choose this month or a later one.")
  if (problem === 'paid_future') throw new AppError('bad_request', "A payment can't be dated ahead.")
  if (problem === 'paid_before_claim') {
    throw new AppError('bad_request', "A payment can't be dated before the claim was submitted.")
  }
  const now = clock.now().toISOString()
  if (body.method === 'payroll') {
    await scope.tx.execute(sql`
      UPDATE staff_claims
         SET payout = 'payroll', payroll_month = ${body.payrollMonth}, payout_set_by = ${actor.userId}::uuid,
             payout_set_by_name = ${actor.name}, payout_set_at = ${now}::timestamptz
       WHERE id = ${id} AND status = 'approved'`)
  } else {
    await scope.tx.execute(sql`
      UPDATE staff_claims
         SET status = 'paid', payout = 'separate', payroll_month = NULL, payout_set_by = ${actor.userId}::uuid,
             payout_set_by_name = ${actor.name}, payout_set_at = ${now}::timestamptz,
             paid_on = ${body.paidOn ?? today}::date, paid_reference = ${body.reference?.trim() || null},
             paid_by = ${actor.userId}::uuid, paid_by_name = ${actor.name}, paid_at = ${now}::timestamptz
       WHERE id = ${id} AND status = 'approved'`)
  }
  return { before: toClaim(row), after: (await getClaim(scope, id))! }
}

/** Approved claims set to be paid with a payroll month ("2026-09"), oldest first: what that run adds to net pay. */
export async function claimsForPayroll(scope: SchoolScope, month: string): Promise<ApiClaim[]> {
  const { rows } = await scope.tx.execute<ClaimRow>(sql`${SELECT_CLAIM}
     WHERE c.status = 'approved' AND c.payout = 'payroll' AND c.payroll_month = ${month}
     ORDER BY c.claim_no`)
  return rows.map(toClaim)
}

/**
 * Marks a payroll month's claims paid, in the run's own transaction (Prompt 29 calls this when the month's payslips
 * are published): every approved claim set for that month becomes paid on `paidOn`. Returns them. Idempotent: a
 * second call finds none left.
 */
export async function settlePayrollClaims(
  scope: SchoolScope,
  clock: Clock,
  month: string,
  paidOn: string,
  actor: Pick<HrActor, 'userId' | 'name'>,
  /** Prompt 29: only these claims (the ones on the run's payslips). Left out: every claim set for the month. */
  onlyIds?: readonly string[],
): Promise<ApiClaim[]> {
  if (onlyIds && !onlyIds.length) return []
  const { rows } = await scope.tx.execute<{ id: string }>(sql`
    UPDATE staff_claims
       SET status = 'paid', paid_on = ${paidOn}::date, paid_by = ${actor.userId}::uuid, paid_by_name = ${actor.name},
           paid_at = ${clock.now().toISOString()}::timestamptz
     WHERE status = 'approved' AND payout = 'payroll' AND payroll_month = ${month}
       ${onlyIds ? sql`AND id = ANY(${sql.param([...onlyIds])}::uuid[])` : sql``}
     RETURNING id`)
  if (!rows.length) return []
  const { rows: paid } = await scope.tx.execute<ClaimRow>(
    sql`${SELECT_CLAIM} WHERE c.id = ANY(${sql.param(rows.map((r) => r.id))}::uuid[]) ORDER BY c.claim_no`,
  )
  return paid.map(toClaim)
}

/** A short-lived download link for a claim's bill (the route decides who may ask). */
export async function claimReceiptLink(
  scope: SchoolScope,
  id: string,
  files: FileStore,
): Promise<{ url: string; expiresAt: string }> {
  const { rows } = await scope.tx.execute<Pick<ClaimRow, 'receipt_key' | 'receipt_name' | 'receipt_type'>>(
    sql`SELECT receipt_key, receipt_name, receipt_type FROM staff_claims c WHERE c.id = ${id}`,
  )
  const row = rows[0]
  if (!row?.receipt_key || !row.receipt_name) throw new AppError('not_found', 'This claim has no bill.')
  // The key was built by this server from the school and the claimant; refuse anything that isn't under this school.
  if (!row.receipt_key.startsWith(`schools/${scope.schoolId}/claims/`)) {
    throw new AppError('not_found', 'This claim has no bill.')
  }
  const link = await files.presignGet({
    key: row.receipt_key,
    fileName: row.receipt_name,
    contentType: row.receipt_type,
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  return { url: link.url, expiresAt: link.expiresAt.toISOString() }
}
