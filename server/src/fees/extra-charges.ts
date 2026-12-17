// Extra charges (Hostel, Dec 2026; docs/superpowers/specs/2026-12-16-hostel-design.md "Hostel fee"): a charge added to
// a student's existing fee account after its year was billed, as one append-only 'extra_charge' ledger entry with its
// own name ("Hostel fee") and due date (migration 0052). From then on it is a due like any other: the counter, the
// parent's fees, defaulters, reminders, reports and day-end read it from the ledger (shared/fee-ledger.ts
// allocateLedger), payments go to it oldest due first, and a mistake is undone by the ordinary reversal.
//
// - The caller's transaction (SchoolScope) holds the write and its audit entry: the allotment that charges the hostel
//   fee (Task 7) writes both in its own transaction.
// - The idempotency key is the entry's id: the same key again returns the same entry and writes nothing (a retry never
//   charges twice); the same key for a different charge is refused.
// - A hostel allotment is charged at most once (the ledger's unique key, ledger_entries_allotment_once), and only on
//   its own student's account.
// - Only an account of a year that is still open: a closed year's ledger was carried forward.
import { sql } from 'drizzle-orm'
import { MAX_AMOUNT_PAISE, rupeesOfPaise } from '@shared/fee-ledger'
import { isIsoDate } from '@shared/hr'
import { auditLog } from '../db/core-schema'
import { ledgerEntries } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { redactText } from '../lib/redact'
import { isUuid, uuidv7 } from '../lib/uuid'
import { constraintOf, pgErrorCode } from '../people/common'
import { lockAccounts } from './accounts'
import type { FeeActor } from './setup'

/** The longest name an extra charge can have (a CHECK in migration 0052). */
export const CHARGE_NAME_MAX = 60

export interface ExtraChargeInput {
  accountId: string
  /** What is owed, in paise: more than nothing, at most ₹1 crore. */
  amountPaise: number
  /** The day it falls due (ISO). */
  dueOn: string
  /** What it is for: "Hostel fee". */
  chargeName: string
  /** The hostel allotment it is the fee of (one charge per allotment). */
  hostelAllotmentId?: string | null
  /** Why, when the amount was changed from the one offered (a late joiner, say). */
  reason?: string | null
  /** The request's key (a UUID); it becomes the entry's id. */
  idempotencyKey: string
  /** The clock's now: the entry counts from its IST day. */
  now: Date
}

/** Who charges it: the fee actor, and for the audit entry the request it came in on (null user: the system). */
export type ExtraChargeActor = FeeActor & { requestId?: string | null }

function checked(input: ExtraChargeInput) {
  if (!isUuid(input.idempotencyKey)) throw new AppError('idempotency_key_invalid', 'The request key must be a UUID.')
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise < 1 || input.amountPaise > MAX_AMOUNT_PAISE) {
    throw new AppError('bad_request', 'A charge is a whole amount in paise, more than nothing and at most ₹1 crore.')
  }
  if (!isIsoDate(input.dueOn)) throw new AppError('bad_request', 'The due date must be a date (YYYY-MM-DD).')
  const chargeName = input.chargeName.trim()
  if (!chargeName || chargeName.length > CHARGE_NAME_MAX) {
    throw new AppError('bad_request', `Name the charge in 1 to ${CHARGE_NAME_MAX} characters.`)
  }
  const reason = input.reason?.trim() || null
  if (reason && reason.length > 500) throw new AppError('bad_request', 'Keep the reason to 500 characters.')
  if (input.hostelAllotmentId != null && !isUuid(input.hostelAllotmentId)) {
    throw new AppError('bad_request', 'That is not a hostel allotment.')
  }
  return { chargeName, reason, allotmentId: input.hostelAllotmentId ?? null }
}

/**
 * Adds an extra charge to an existing account: one ledger entry and one audit entry, in the caller's transaction.
 * Returns the entry's id (the idempotency key). 404 for an account (or allotment) not of this school or not the
 * student's; 409 for a closed year, an allotment already charged, or a key used for another charge.
 */
export async function addExtraCharge(
  scope: SchoolScope,
  input: ExtraChargeInput,
  actor: ExtraChargeActor,
): Promise<string> {
  const { tx, schoolId } = scope
  const { chargeName, reason, allotmentId } = checked(input)
  if (!isUuid(input.accountId)) throw new AppError('not_found', 'No such fee account.')
  const { rows: accounts } = await tx.execute<{ student_id: string; archived: boolean }>(sql`
    SELECT a.student_id, (y.archived_at IS NOT NULL) AS archived
      FROM fee_accounts a JOIN academic_years y ON y.school_id = a.school_id AND y.id = a.academic_year_id
     WHERE a.id = ${input.accountId}::uuid`)
  const account = accounts[0]
  if (!account) throw new AppError('not_found', 'No such fee account.')
  if (account.archived) {
    throw new AppError('conflict', 'That fee account belongs to a year that is closed. Charge this year’s account.')
  }
  if (allotmentId) {
    const { rows } = await tx.execute<{ student_id: string }>(sql`
      SELECT student_id FROM hostel_allotments WHERE id = ${allotmentId}::uuid`)
    if (rows[0]?.student_id !== account.student_id) {
      throw new AppError('not_found', 'No such hostel allotment for this student.')
    }
  }
  await lockAccounts(scope, [input.accountId])

  // The same key again: the charge it wrote, or a refusal when it named a different one.
  const { rows: was } = await tx.execute<{
    account_id: string
    entry_type: string
    amount_paise: string
    due_on: string | null
    charge_name: string | null
    hostel_allotment_id: string | null
  }>(sql`
    SELECT account_id, entry_type, amount_paise, due_on::text AS due_on, charge_name, hostel_allotment_id
      FROM ledger_entries WHERE id = ${input.idempotencyKey}::uuid`)
  if (was[0]) {
    const w = was[0]
    const same =
      w.account_id === input.accountId &&
      w.entry_type === 'extra_charge' &&
      Number(w.amount_paise) === input.amountPaise &&
      w.due_on === input.dueOn &&
      w.charge_name === chargeName &&
      w.hostel_allotment_id === allotmentId
    if (!same) throw new AppError('conflict', 'This request key was already used for a different charge.')
    return input.idempotencyKey
  }

  const id = input.idempotencyKey
  const effectiveOn = istDateOf(input.now)
  try {
    await tx.insert(ledgerEntries).values({
      id,
      schoolId,
      accountId: input.accountId,
      entryType: 'extra_charge',
      amountPaise: input.amountPaise,
      effectiveOn,
      dueOn: input.dueOn,
      chargeName,
      hostelAllotmentId: allotmentId,
      description: chargeName,
      reason,
      createdBy: actor.userId,
      createdByName: actor.name,
    })
  } catch (error) {
    if (pgErrorCode(error) === '23505') {
      if (constraintOf(error) === 'ledger_entries_allotment_once') {
        throw new AppError('conflict', `This hostel allotment was already charged its ${chargeName.toLowerCase()}.`)
      }
      // The key is another school's entry (it can't be read here): refused like any key used twice.
      throw new AppError('conflict', 'This request key was already used for a different charge.')
    }
    throw error
  }
  await tx.insert(auditLog).values({
    id: uuidv7(input.now.getTime()),
    schoolId,
    actorType: actor.userId ? 'user' : 'system',
    actorId: actor.userId,
    action: 'fees.extra_charge',
    entityType: 'ledger_entries',
    entityId: id,
    before: null,
    after: {
      accountId: input.accountId,
      chargeName,
      amount: rupeesOfPaise(input.amountPaise),
      dueOn: input.dueOn,
      ...(allotmentId ? { hostelAllotmentId: allotmentId } : {}),
      // Masked like every audit entry's free text (src/audit/audit.ts).
      ...(reason ? { reason: redactText(reason) } : {}),
    },
    requestId: actor.requestId ?? null,
  })
  return id
}
