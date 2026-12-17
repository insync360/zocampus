// The hostel fee (Hostel, Task 7; spec "Hostel fee", decided 16 Dec 2026): one "Hostel fee" extra charge per stay,
// added to the student's fee account in the same transaction as the allotment (src/fees/extra-charges.ts).
//
// - Allot: the office charges what the website offered (the room's category amount, due 15 days on) or a different
//   amount with a reason (422 reason_required). 0 charges nothing (the allotment is saved uncharged).
// - Move: a dearer room charges the difference only, on the new allotment; an equal or cheaper room charges nothing,
//   and a cheaper one leaves the accountant a note on the account to consider a concession. Nothing is pro-rated or
//   refunded automatically.
// - Year rollover: each continuing boarder's stay is closed on the new year's first day ('year_end') and opened again in
//   the same bed ('rollover'); generating the new year's accounts charges it the category amount once.
// - A retry never charges twice: the request's idempotency key is the ledger entry's id, and the ledger's unique key
//   allows one charge per allotment (a clash is a 409 that rolls the whole allotment back).
import { sql } from 'drizzle-orm'
import { CHEAPER_MOVE_NOTE, HOSTEL_FEE_NAME } from '@shared/hostel'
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
async function accountOf({ tx }: SchoolScope, studentId: string, yearId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT id FROM fee_accounts WHERE student_id = ${studentId} AND academic_year_id = ${yearId}`)
  return rows[0]?.id ?? null
}

/**
 * Charges the hostel fee for an allotment on the student's account for the year: one extra charge named "Hostel fee"
 * that names the allotment, and the allotment marked charged. Returns the ledger entry's id, or null (writing nothing)
 * when the amount is 0. 422 reason_required when the amount isn't the one offered and no reason is given; 409
 * no_fee_account when the student has no account this year.
 */
export async function chargeAllotment(
  scope: SchoolScope,
  clock: Clock,
  allotment: ChargeTarget,
  charge: HostelCharge,
  actor: ChargeActor,
): Promise<string | null> {
  if (charge.amountPaise === 0) return null
  if (charge.amountPaise !== allotment.offeredPaise && !charge.reason?.trim()) {
    throw new AppError('reason_required', 'Give a reason for charging an amount other than the one offered.', {
      details: { offeredPaise: allotment.offeredPaise },
    })
  }
  const year = await feeYear(scope)
  const accountId = year ? await accountOf(scope, allotment.studentId, year.id) : null
  if (!year || !accountId) {
    throw new AppError(
      'no_fee_account',
      'This student has no fee account for the year yet. Generate fee accounts first, or allot with no charge: generating their account charges the hostel fee.',
    )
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
 * allotment that was never charged (not a day-one upload, which charges nothing) gets the hostel fee of the room's
 * category for the account's year, due on the first instalment's date. Nothing when Hostel is off or the room's
 * category has no namesake that year. Run again, it finds nothing to charge (an allotment is charged once).
 */
export async function chargeNewBoarders(
  scope: SchoolScope,
  accountIds: readonly string[],
  input: { effectiveOn: string; now: Date; actor: FeeActor; newId: (key: string) => string },
): Promise<number> {
  if (accountIds.length === 0 || !(await hostelOn(scope))) return 0
  const { rows } = await scope.tx.execute<{
    account_id: string
    allotment_id: string
    amount_paise: string
    due_on: string | null
  }>(sql`
    SELECT a.id AS account_id, h.id AS allotment_id, c.amount_paise::text AS amount_paise,
           (SELECT min(i.due_date)::text FROM instalments i
             WHERE i.school_id = a.school_id AND i.structure_id = a.structure_id) AS due_on
      FROM fee_accounts a
      JOIN hostel_allotments h ON h.school_id = a.school_id AND h.student_id = a.student_id AND h.to_date IS NULL
      JOIN hostel_beds b ON b.school_id = h.school_id AND b.id = h.bed_id
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      JOIN hostel_fee_categories rc ON rc.school_id = r.school_id AND rc.id = r.fee_category_id
      JOIN hostel_fee_categories c ON c.school_id = rc.school_id AND c.academic_year_id = a.academic_year_id
                                  AND c.name = rc.name
     WHERE a.id = ANY(${uuidArray(accountIds)}) AND h.source <> 'upload' AND NOT h.charged
       AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = h.school_id
                          AND l.hostel_allotment_id = h.id AND l.entry_type = 'extra_charge')
     ORDER BY a.id`)
  for (const row of rows) {
    await addExtraCharge(
      scope,
      {
        accountId: row.account_id,
        amountPaise: Number(row.amount_paise),
        dueOn: row.due_on ?? input.effectiveOn,
        chargeName: HOSTEL_FEE_NAME,
        hostelAllotmentId: row.allotment_id,
        idempotencyKey: input.newId(`hostel:${row.allotment_id}`),
        now: input.now,
      },
      input.actor,
    )
    await scope.tx.execute(sql`UPDATE hostel_allotments SET charged = true WHERE id = ${row.allotment_id}`)
  }
  return rows.length
}

/**
 * The year rollover: each continuing boarder's current stay ends on `on` (the new year's first day; never before it
 * began) with 'year_end', and a new stay in the same bed starts that day ('rollover', not yet charged), one audit entry
 * each. Students with no bed are left alone.
 */
export async function carryBoarders(
  scope: SchoolScope,
  studentIds: readonly string[],
  on: string,
  actor: { userId: string; now: Date },
): Promise<number> {
  if (studentIds.length === 0) return 0
  const { rows } = await scope.tx.execute<{ id: string; student_id: string; bed_id: string; to_date: string }>(sql`
    UPDATE hostel_allotments SET to_date = GREATEST(from_date, ${on}::date), end_reason = 'year_end'
     WHERE student_id = ANY(${uuidArray(studentIds)}) AND to_date IS NULL
    RETURNING id, student_id, bed_id, to_date::text AS to_date`)
  for (const row of rows) {
    const id = uuidv7(actor.now.getTime())
    await scope.tx.execute(sql`
      INSERT INTO hostel_allotments (id, school_id, student_id, bed_id, from_date, source, charged, created_by,
                                     created_at)
      VALUES (${id}, ${scope.schoolId}, ${row.student_id}, ${row.bed_id}, ${row.to_date}::date, 'rollover', false,
              ${actor.userId}, ${actor.now})`)
    await audit(
      scope,
      { actorId: actor.userId },
      'hostel_allotment.carry',
      { type: 'hostel_allotment', id },
      { allotmentId: row.id, to: null },
      { allotmentId: id, bedId: row.bed_id, from: row.to_date, endedOn: row.to_date },
    )
  }
  return rows.length
}
