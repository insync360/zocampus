// The handover on the school's side (Prompt 11; PRD PLAT-6): the school's admin and principal see the go-live
// checklist the platform team ticks; the admin alone signs off. The sign-off is sign_off_handover (migration 0010,
// SECURITY DEFINER, app_user, this transaction's school only), which re-checks everything under the school's row lock:
// an enabled admin of this school, Handover, the whole checklist ticked, not yet signed. It records the date and the
// signer and moves the school to Live through the same lifecycle move as transition_school, which sets the go-live
// date and the billing start date (IST). The school's own audit log gets handover.signed in the same transaction.
import { sql } from 'drizzle-orm'
import type { SchoolRole } from '@shared/auth'
import { checklistComplete, signOffProblems, type HandoverView, type SignOffResponse } from '@shared/handover'
import { audit, type AuditContext } from '../audit/audit'
import { userNames } from '../auth/users'
import type { Database } from '../db/pool'
import type { SchoolScope } from '../db/school-scope'
import { AppError, pgCodeOf } from '../lib/errors'
import { itemStates, readHandoverRows } from '../platform/handover-rows'

/** The handover as the signed-in person sees it, with why they can't sign now (empty when they can). */
export async function schoolHandoverView(
  db: Database,
  { tx, schoolId }: SchoolScope,
  role: SchoolRole,
): Promise<HandoverView> {
  const rows = await readHandoverRows(tx, schoolId)
  // The school sees that an item is ticked and when, not which platform team member ticked it.
  const items = itemStates(rows, null)
  const signer = rows.signedBy ? (await userNames(db, [rows.signedBy])).get(rows.signedBy) : undefined
  return {
    state: rows.state,
    items,
    complete: checklistComplete(items),
    signedAt: rows.signedAt,
    signedBy: rows.signedBy ? { id: rows.signedBy, name: signer ?? null } : null,
    billingStartsOn: rows.billingStartsOn,
    problems: rows.isTraining
      ? ['A training sandbox never goes live.']
      : signOffProblems({ state: rows.state, items, role, signed: rows.signedAt !== null }),
  }
}

export async function signOffHandover(
  scope: SchoolScope,
  ctx: AuditContext,
  input: { userId: string; confirmName: string; requestId: string; now: Date },
): Promise<{ response: SignOffResponse; subdomain: string }> {
  const { rows } = await scope.tx.execute<{ name: string; subdomain: string }>(
    sql`SELECT name, subdomain FROM schools WHERE id = ${scope.schoolId}`,
  )
  const name = rows[0]?.name ?? ''
  if (input.confirmName.trim().toLowerCase() !== name.trim().toLowerCase()) {
    const message = 'Type the school’s name exactly to confirm.'
    throw new AppError('validation_failed', message, {
      details: [{ path: 'confirmName', message, code: 'custom' }],
    })
  }
  let signed: { signed_at: Date; go_live_on: string; billing_starts_on: string } | undefined
  try {
    const result = await scope.tx.execute<{ signed_at: Date; go_live_on: string; billing_starts_on: string }>(sql`
      SELECT signed_at, go_live_on::text AS go_live_on, billing_starts_on::text AS billing_starts_on
        FROM sign_off_handover(${scope.schoolId}::uuid, ${input.userId}::uuid, ${input.requestId},
                               ${input.now.toISOString()}::timestamptz)`)
    signed = result.rows[0]
  } catch (error) {
    const code = pgCodeOf(error)
    if (code === '42501') throw new AppError('forbidden', 'Only the school’s admin can sign the handover.')
    if (code === 'HO001') throw new AppError('conflict', 'The school is not in Handover.')
    if (code === 'HO002') throw new AppError('conflict', 'The handover is already signed.')
    if (code === 'HO003') {
      throw new AppError('conflict', 'The platform team hasn’t ticked every item on the go-live checklist yet.')
    }
    if (code === 'LC005') throw new AppError('conflict', 'A training sandbox never goes live.')
    throw error
  }
  if (!signed) throw new Error('sign_off_handover returned nothing')
  const response: SignOffResponse = {
    signedAt: new Date(signed.signed_at).toISOString(),
    goLiveOn: signed.go_live_on,
    billingStartsOn: signed.billing_starts_on,
  }
  await audit(
    scope,
    ctx,
    'handover.signed',
    { type: 'school', id: scope.schoolId },
    { state: 'handover', signedAt: null },
    { state: 'live', signedAt: response.signedAt, billingStartsOn: response.billingStartsOn },
  )
  return { response, subdomain: rows[0]!.subdomain }
}
