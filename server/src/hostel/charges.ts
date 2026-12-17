// The hostel fee (Hostel, Task 7; spec "Hostel fee", decided 16 Dec 2026): one "Hostel fee" extra charge per stay,
// added to the student's fee account in the same transaction as the allotment (src/fees/extra-charges.ts).
//
// - Allot: the office charges what the website offered (the room's category amount, due 15 days on) or a different
//   amount, less or nothing included, with a reason (422 reason_required). A student with no fee account this year yet:
//   the terms wait on the allotment and generating the account charges them. A student whose account already has this
//   year's hostel fee (left, then back) is offered 0. Only 0 against a positive offer is a waiver; 0 with nothing
//   offered leaves the stay uncharged (never a silent waiver).
// - Move: a dearer room charges the difference only, on the new allotment; an equal or cheaper room charges nothing,
//   and a cheaper one leaves the accountant a note on the account to consider a concession. Nothing is pro-rated or
//   refunded automatically. With no difference charged the new stay keeps the old one's fee state (carryTerms). An old
//   stay that holds no fee this year ('none': generation couldn't charge it) is offered the new room in full instead.
// - A new boarder allotted after the new year began, before the rollover, is charged on last year's account, and that
//   charge is this year's: once moved, the new stay is waived with PREVIOUS_YEAR_FEE_REASON (carryTerms, or the
//   rollover's waiveNewYearBoarders), so it is never charged a second fee for the same stay without a reason.
// - Year rollover: each continuing boarder's stay is closed on the new year's first day ('year_end') and opened again in
//   the same bed ('rollover', rollover.ts); generating the new year's accounts charges it the category amount once. One the
//   generation couldn't charge is charged from the allotment (chargeStay). Never two live hostel fees on one account.
// - A retry never charges twice: the request's idempotency key is the ledger entry's id, and the ledger's unique key
//   allows one charge per allotment (a clash is a 409 that rolls the whole allotment back).
import { sql } from 'drizzle-orm'
import { CHEAPER_MOVE_NOTE, DAY_ONE_WAIVER_REASON, HOSTEL_FEE_NAME, PREVIOUS_YEAR_FEE_REASON } from '@shared/hostel'
import { audit, type AuditContext } from '../audit/audit'
import { feeAccountNotes } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { addExtraCharge } from '../fees/extra-charges'
import { feeYear, type FeeActor } from '../fees/setup'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { uuidArray } from '../people/common'
import { hostelOn } from './gate'

/** The allotment to charge, and the amount offered for it (the category amount, or a move's difference; null: none). */
export interface ChargeTarget {
  id: string
  studentId: string
  offeredPaise: number | null
}

export interface HostelCharge {
  amountPaise: number
  dueOn: string
  reason?: string
}

/** Who charges it: the fee actor, the request it came in on, and the request's idempotency key (the entry's id). */
export interface ChargeActor {
  fee: FeeActor
  requestId?: string | null
  idempotencyKey: string
}

/** The student's fee account in the request's year, or null. */
export async function accountOf({ tx }: SchoolScope, studentId: string, yearId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT id FROM fee_accounts WHERE student_id = ${studentId} AND academic_year_id = ${yearId}`)
  return rows[0]?.id ?? null
}

/**
 * A live hostel fee on account `a` (SQL, `a` an alias of fee_accounts): an extra charge for an allotment, or one named
 * "Hostel fee", that has not been reversed. One per student per year.
 */
export const liveHostelFeeOn = (a: string) => sql`EXISTS (
  SELECT 1 FROM ledger_entries l
   WHERE l.school_id = ${sql.raw(a)}.school_id AND l.account_id = ${sql.raw(a)}.id AND l.entry_type = 'extra_charge'
     AND (l.hostel_allotment_id IS NOT NULL OR l.charge_name = ${HOSTEL_FEE_NAME})
     AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.school_id = l.school_id AND r.reverses_entry_id = l.id))`

/**
 * The office's amount needs a reason when it isn't the one offered: less (nothing included) than a known offer, or any
 * other amount but 0 (with no category, 0 is what is offered).
 */
export function requireReason(offeredPaise: number | null, charge: HostelCharge): void {
  const differs = charge.amountPaise === 0 ? (offeredPaise ?? 0) > 0 : charge.amountPaise !== offeredPaise
  if (differs && !charge.reason?.trim()) {
    throw new AppError('reason_required', 'Give a reason for charging an amount other than the one offered.', {
      details: { offeredPaise },
    })
  }
}

/** The hostel fee as asked for, kept on the allotment until the student's account is generated (0052 §8). */
async function keepTerms({ tx }: SchoolScope, allotmentId: string, charge: HostelCharge): Promise<void> {
  await tx.execute(sql`
    UPDATE hostel_allotments SET pending_charge_paise = ${charge.amountPaise}, pending_due_on = ${charge.dueOn}::date,
                                 pending_reason = ${charge.reason?.trim() || null}
     WHERE id = ${allotmentId}`)
}

/** What happened to the hostel fee: the ledger entry, or the terms kept for the account's generation. */
export interface ChargeOutcome {
  entryId: string | null
  /** True when the student had no fee account this year: the terms wait on the allotment. */
  waiting: boolean
}

/**
 * Charges the hostel fee for an allotment on the student's account for the year: one extra charge named "Hostel fee"
 * that names the allotment, and the allotment marked charged. 422 reason_required when the amount isn't the one
 * offered (less, or nothing, included) and no reason is given. 0 writes no charge. Only a 0 that waives a positive offer
 * (with its reason) is kept on the allotment as a waiver, so generating the account later doesn't charge it; with
 * nothing offered (no category, an equal move, a fee already on the account), 0 keeps nothing: the stay stays
 * uncharged, so the accountant may charge it and generation charges a category the room gets later (or counts it as
 * uncharged). No account this year: the terms are kept on the allotment and charged when the account is generated.
 */
export async function chargeAllotment(
  scope: SchoolScope,
  clock: Clock,
  allotment: ChargeTarget,
  charge: HostelCharge,
  actor: ChargeActor,
): Promise<ChargeOutcome> {
  requireReason(allotment.offeredPaise, charge)
  const year = await feeYear(scope)
  const accountId = year ? await accountOf(scope, allotment.studentId, year.id) : null
  if (charge.amountPaise === 0) {
    if ((allotment.offeredPaise ?? 0) > 0) await keepTerms(scope, allotment.id, charge)
    return { entryId: null, waiting: !accountId }
  }
  if (!accountId) {
    await keepTerms(scope, allotment.id, charge)
    return { entryId: null, waiting: true }
  }
  const id = await addExtraCharge(
    scope,
    {
      accountId,
      amountPaise: charge.amountPaise,
      dueOn: charge.dueOn,
      chargeName: HOSTEL_FEE_NAME,
      hostelAllotmentId: allotment.id,
      reason: charge.reason ?? null,
      idempotencyKey: actor.idempotencyKey,
      now: clock.now(),
    },
    { ...actor.fee, requestId: actor.requestId ?? null },
  )
  await scope.tx.execute(sql`UPDATE hostel_allotments SET charged = true WHERE id = ${allotment.id}`)
  return { entryId: id, waiting: false }
}

/**
 * A move that charged nothing on the new stay: the new stay takes on the old one's hostel fee, so a move never turns a
 * fee into a waiver nor a settled stay into an uncharged one.
 * - old terms waiting (no account yet): the new stay's terms add them (the fee asked for at allotment, plus this move's
 *   difference);
 * - old waiver (0): kept, with its reason;
 * - old stay with nothing kept (a rollover's, or nothing offered): the new stay keeps only what this move kept;
 * - old day-one upload (fee settled before ZoCampus): the new stay is waived (DAY_ONE_WAIVER_REASON) unless this move
 *   kept a difference of its own, so generation never charges it;
 * - old stay charged this year: nothing carried (the account's live hostel fee covers the new stay);
 * - old stay charged on another year's account (a new boarder allotted after the new year began, before the rollover:
 *   that charge is this year's), with no live hostel fee on this year's account and nothing kept by this move: the new
 *   stay is waived (PREVIOUS_YEAR_FEE_REASON), so generation skips it and charging it again needs a reason.
 * Only for a stay that holds this year's fee (move: stayHoldsYearFee); one that holds none was offered the new room in
 * full, and keeps only what the move decided.
 */
export async function carryTerms(scope: SchoolScope, fromId: string, toId: string): Promise<void> {
  const { tx } = scope
  await tx.execute(sql`
    UPDATE hostel_allotments n
       SET pending_charge_paise = CASE WHEN o.source = 'upload' THEN COALESCE(n.pending_charge_paise, 0)
                                       WHEN o.pending_charge_paise IS NULL THEN n.pending_charge_paise
                                       ELSE o.pending_charge_paise + COALESCE(n.pending_charge_paise, 0) END,
           pending_due_on = CASE WHEN o.source = 'upload' THEN COALESCE(n.pending_due_on, n.from_date)
                                 WHEN o.pending_charge_paise IS NULL THEN n.pending_due_on
                                 WHEN o.pending_charge_paise > 0 THEN o.pending_due_on
                                 ELSE COALESCE(n.pending_due_on, o.pending_due_on) END,
           pending_reason = CASE WHEN o.source = 'upload' AND COALESCE(n.pending_charge_paise, 0) = 0
                                   THEN COALESCE(n.pending_reason, ${DAY_ONE_WAIVER_REASON})
                                 WHEN o.source = 'upload' THEN n.pending_reason
                                 WHEN o.pending_charge_paise IS NULL THEN n.pending_reason
                                 ELSE COALESCE(n.pending_reason, o.pending_reason) END
      FROM hostel_allotments o
     WHERE n.id = ${toId} AND o.id = ${fromId} AND NOT o.charged AND NOT n.charged`)
  const year = await feeYear(scope)
  if (!year) return
  await tx.execute(sql`
    UPDATE hostel_allotments n
       SET pending_charge_paise = 0, pending_due_on = n.from_date, pending_reason = ${PREVIOUS_YEAR_FEE_REASON}
      FROM hostel_allotments o
     WHERE n.id = ${toId} AND o.id = ${fromId} AND o.charged AND NOT n.charged AND n.pending_charge_paise IS NULL
       AND EXISTS (SELECT 1 FROM ledger_entries l
                     JOIN fee_accounts la ON la.school_id = l.school_id AND la.id = l.account_id
                    WHERE l.school_id = o.school_id AND l.hostel_allotment_id = o.id AND l.entry_type = 'extra_charge'
                      AND la.academic_year_id <> ${year.id}
                      AND NOT EXISTS (SELECT 1 FROM ledger_entries r
                                       WHERE r.school_id = l.school_id AND r.reverses_entry_id = l.id))
       AND NOT EXISTS (SELECT 1 FROM fee_accounts a
                        WHERE a.school_id = n.school_id AND a.student_id = n.student_id
                          AND a.academic_year_id = ${year.id} AND ${liveHostelFeeOn('a')})`)
}

/** Whether the student's fee account this year has a live hostel fee (one per student per year). */
export async function hostelFeeOnAccount(scope: SchoolScope, studentId: string): Promise<boolean> {
  const year = await feeYear(scope)
  if (!year) return false
  const { rows } = await scope.tx.execute<{ live: boolean }>(sql`
    SELECT ${liveHostelFeeOn('a')} AS live FROM fee_accounts a
     WHERE a.student_id = ${studentId} AND a.academic_year_id = ${year.id}`)
  return rows[0]?.live ?? false
}

/**
 * A move once the student's account exists (a placeholder account, say): terms the old stay kept while there was none,
 * never charged, are charged on the account now, on the old stay, so the move doesn't drop them. Nothing when the old
 * stay has no terms or a waiver (0), or the account already has a live hostel fee. Returns the entry's id, or null.
 */
export async function chargeKeptTerms(
  scope: SchoolScope,
  clock: Clock,
  from: { id: string; studentId: string },
  actor: ChargeActor,
): Promise<string | null> {
  const { rows } = await scope.tx.execute<{ amount: string | null; due_on: string | null; reason: string | null }>(sql`
    SELECT pending_charge_paise::text AS amount, pending_due_on::text AS due_on, pending_reason AS reason
      FROM hostel_allotments h
     WHERE id = ${from.id} AND NOT charged AND pending_charge_paise > 0
       AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = h.school_id AND l.hostel_allotment_id = h.id
                          AND l.entry_type = 'extra_charge')`)
  const kept = rows[0]
  if (!kept?.amount || !kept.due_on) return null
  const year = await feeYear(scope)
  const accountId = year ? await accountOf(scope, from.studentId, year.id) : null
  if (!accountId) return null
  const { rows: live } = await scope.tx.execute<{ live: boolean }>(sql`
    SELECT ${liveHostelFeeOn('a')} AS live FROM fee_accounts a WHERE a.id = ${accountId} FOR UPDATE OF a`)
  if (live[0]?.live) return null
  const id = await addExtraCharge(
    scope,
    {
      accountId,
      amountPaise: Number(kept.amount),
      dueOn: kept.due_on,
      chargeName: HOSTEL_FEE_NAME,
      hostelAllotmentId: from.id,
      reason: kept.reason,
      // The request's own key is the move's charge; the request's idempotency record answers a retry.
      idempotencyKey: uuidv7(),
      now: clock.now(),
    },
    { ...actor.fee, requestId: actor.requestId ?? null },
  )
  await scope.tx.execute(sql`UPDATE hostel_allotments SET charged = true WHERE id = ${from.id}`)
  return id
}

/**
 * A boarder moved to a cheaper room: nothing is refunded, and the accountant sees a note on the student's account for
 * the year ("Moved to a cheaper room: consider a concession"), audited. No account this year: no note.
 */
export async function noteCheaperMove(
  scope: SchoolScope,
  clock: Clock,
  studentId: string,
  actor: { audit: AuditContext; fee: FeeActor },
): Promise<void> {
  const year = await feeYear(scope)
  const accountId = year ? await accountOf(scope, studentId, year.id) : null
  if (!accountId) return
  const id = uuidv7()
  await scope.tx.insert(feeAccountNotes).values({
    id,
    schoolId: scope.schoolId,
    accountId,
    body: CHEAPER_MOVE_NOTE,
    createdBy: actor.fee.userId,
    createdByName: actor.fee.name,
    createdAt: clock.now(),
  })
  await audit(scope, actor.audit, 'fees.account_note', { type: 'fee_account_note', id }, null, {
    accountId,
    body: CHEAPER_MOVE_NOTE,
  })
}

/**
 * Generating accounts (src/fees/accounts.ts): each of these new (or newly billed) accounts whose student has a current
 * allotment that was never charged (not a day-one upload, which charges nothing) gets the hostel fee: the terms the
 * office gave when allotting before the account existed, else the room's category amount for the account's year, due on
 * the first instalment's date. Never a second one: an account that already has a live hostel fee (a placeholder
 * account charged at allotment, then billed) is skipped, and so is a stay the office let off (0). `uncharged` counts
 * those that could not be charged (Hostel off, or no category of the same name that year): charge them from the
 * allotment. Run again, it finds nothing to charge.
 */
export async function chargeNewBoarders(
  scope: SchoolScope,
  accountIds: readonly string[],
  input: { effectiveOn: string; now: Date; actor: FeeActor; newId: (key: string) => string },
): Promise<{ charged: number; uncharged: number }> {
  if (accountIds.length === 0) return { charged: 0, uncharged: 0 }
  const { rows } = await scope.tx.execute<{
    account_id: string
    allotment_id: string
    amount_paise: string | null
    due_on: string | null
    reason: string | null
  }>(sql`
    SELECT a.id AS account_id, h.id AS allotment_id,
           COALESCE(h.pending_charge_paise, c.amount_paise)::text AS amount_paise,
           COALESCE(h.pending_due_on::text, (SELECT min(i.due_date)::text FROM instalments i
                                              WHERE i.school_id = a.school_id AND i.structure_id = a.structure_id)) AS due_on,
           h.pending_reason AS reason
      FROM fee_accounts a
      JOIN hostel_allotments h ON h.school_id = a.school_id AND h.student_id = a.student_id AND h.to_date IS NULL
      JOIN hostel_beds b ON b.school_id = h.school_id AND b.id = h.bed_id
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      LEFT JOIN hostel_fee_categories rc ON rc.school_id = r.school_id AND rc.id = r.fee_category_id
      LEFT JOIN hostel_fee_categories c ON c.school_id = a.school_id AND c.academic_year_id = a.academic_year_id
                                       AND c.name = rc.name
     WHERE a.id = ANY(${uuidArray(accountIds)}) AND h.source <> 'upload' AND NOT h.charged
       AND h.pending_charge_paise IS DISTINCT FROM 0
       AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = h.school_id
                          AND l.hostel_allotment_id = h.id AND l.entry_type = 'extra_charge')
       AND NOT ${liveHostelFeeOn('a')}
     ORDER BY a.id`)
  const on = await hostelOn(scope)
  let charged = 0
  for (const row of rows) {
    if (!on || row.amount_paise === null) continue
    await addExtraCharge(
      scope,
      {
        accountId: row.account_id,
        amountPaise: Number(row.amount_paise),
        dueOn: row.due_on ?? input.effectiveOn,
        chargeName: HOSTEL_FEE_NAME,
        hostelAllotmentId: row.allotment_id,
        reason: row.reason,
        idempotencyKey: input.newId(`hostel:${row.allotment_id}`),
        now: input.now,
      },
      input.actor,
    )
    await scope.tx.execute(sql`UPDATE hostel_allotments SET charged = true WHERE id = ${row.allotment_id}`)
    charged += 1
  }
  return { charged, uncharged: rows.length - charged }
}
