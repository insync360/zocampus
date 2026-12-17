// The hostel fee charged from the allotment (Hostel, Task 7, review fix round 1, I3): a current stay generation could
// not charge (Hostel off, or no category of the same name that year) is charged by the accountant, once.
import { sql } from 'drizzle-orm'
import { HOSTEL_FEE_NAME, PREVIOUS_YEAR_FEE_REASON } from '@shared/hostel'
import { audit, type AuditContext } from '../audit/audit'
import type { SchoolScope } from '../db/school-scope'
import { addExtraCharge } from '../fees/extra-charges'
import { feeYear } from '../fees/setup'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { accountOf, liveHostelFeeOn, requireReason, type ChargeActor, type HostelCharge } from './charges'
import { bedCategoryAmount } from './fee-categories'

/**
 * POST /v1/hostel/allotments/:id/charge: the hostel fee of a current stay that was never charged (generation found no
 * category of the same name, or Hostel was off; a waived stay included), on the student's account for the year. 409 when the stay has ended,
 * the student has no account yet (generating it charges the fee), or the account already has a live hostel fee. A
 * reason is needed unless the amount is the room's category amount; a stay waived as charged on last year's account
 * (PREVIOUS_YEAR_FEE_REASON) is offered 0, so any amount needs one. Returns the ledger entry's id.
 */
export async function chargeStay(
  scope: SchoolScope,
  clock: Clock,
  allotmentId: string,
  charge: HostelCharge,
  actor: ChargeActor & { audit: AuditContext },
): Promise<string> {
  const { rows } = await scope.tx.execute<{
    student_id: string
    bed_id: string
    ended: boolean
    charged: boolean
    once: boolean
    live_own: boolean
    covered: boolean
  }>(sql`
    SELECT student_id, bed_id, to_date IS NOT NULL AS ended, charged,
           COALESCE(pending_charge_paise = 0 AND pending_reason = ${PREVIOUS_YEAR_FEE_REASON}, false) AS covered,
           EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = h.school_id AND l.hostel_allotment_id = h.id
                      AND l.entry_type = 'extra_charge') AS once,
           EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = h.school_id AND l.hostel_allotment_id = h.id
                      AND l.entry_type = 'extra_charge'
                      AND NOT EXISTS (SELECT 1 FROM ledger_entries r
                                       WHERE r.school_id = l.school_id AND r.reverses_entry_id = l.id)) AS live_own
      FROM hostel_allotments h WHERE id = ${allotmentId} FOR UPDATE OF h`)
  const stay = rows[0]
  if (!stay) throw new AppError('not_found', "That allotment doesn't exist.")
  if (stay.ended) throw new AppError('conflict', 'This stay has ended: only a current stay can be charged.')
  // A stay charged already (in any year: one allotted after the new year began was charged on last year's account)
  // is charged again only once that charge was reversed.
  if (stay.charged && (stay.live_own || !stay.once)) {
    throw new AppError('conflict', 'This stay has been charged its hostel fee already.')
  }
  const year = await feeYear(scope)
  const accountId = year ? await accountOf(scope, stay.student_id, year.id) : null
  if (!year || !accountId) {
    throw new AppError(
      'conflict',
      'This student has no fee account for the year yet. Generating their account charges the hostel fee.',
    )
  }
  const { rows: live } = await scope.tx.execute<{ live: boolean }>(sql`
    SELECT ${liveHostelFeeOn('a')} AS live FROM fee_accounts a WHERE a.id = ${accountId} FOR UPDATE OF a`)
  if (live[0]?.live) throw new AppError('conflict', 'This student already has a hostel fee for the year.')
  // Waived as charged on last year's account (that charge is this year's): 0 is offered, any amount needs a reason.
  const offeredPaise = stay.covered ? 0 : await bedCategoryAmount(scope, stay.bed_id, year.id)
  if (stay.covered && charge.amountPaise > 0 && !charge.reason?.trim()) {
    throw new AppError('reason_required', `${PREVIOUS_YEAR_FEE_REASON}. Give a reason to charge another.`, {
      details: { offeredPaise },
    })
  }
  requireReason(offeredPaise, charge)
  const entryId = await addExtraCharge(
    scope,
    {
      accountId,
      amountPaise: charge.amountPaise,
      dueOn: charge.dueOn,
      chargeName: HOSTEL_FEE_NAME,
      // A stay whose charge was reversed is charged again without naming it (the ledger names an allotment once).
      hostelAllotmentId: stay.once ? null : allotmentId,
      reason: charge.reason ?? null,
      idempotencyKey: actor.idempotencyKey,
      now: clock.now(),
    },
    { ...actor.fee, requestId: actor.requestId ?? null },
  )
  await scope.tx.execute(sql`UPDATE hostel_allotments SET charged = true WHERE id = ${allotmentId}`)
  await audit(scope, actor.audit, 'hostel_allotment.charge', { type: 'hostel_allotment', id: allotmentId }, null, {
    studentId: stay.student_id,
    accountId,
    entryId,
    offeredPaise,
    amountPaise: charge.amountPaise,
    dueOn: charge.dueOn,
    reason: charge.reason ?? null,
  })
  return entryId
}
