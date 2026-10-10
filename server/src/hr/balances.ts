// Leave balances (Prompt 28; PRD HR-1). A balance is never stored: it is the sum of the append-only ledger
// (leave_balance_entries) for one person, type and year, plus the year's grant when that hasn't been posted yet.
//
// The grant: each person gets the type's quota for the year (pro rata if they joined during it: shared/hr.ts
// entitlementHalfDays). It is posted to the ledger the first time anything is written for that person in that year
// (ensureGrants, under the person's lock; a unique index allows one per person, type and year). A read never writes:
// until the grant is posted, the read adds it from the same rule, so a balance reads the same before and after.
import { sql, type SQL } from 'drizzle-orm'
import {
  balanceFrom,
  entitlementHalfDays,
  type ApiLeaveBalance,
  type LedgerSums,
  type LeaveEntryKind,
} from '@shared/hr'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import { uuidArray } from '../people/common'
import type { HrActor, HrStaffRow, LeaveTypeRow, StoredLeaveType, YearRow } from './common'

/** The name a grant is posted under: nobody asked for it. */
const SYSTEM = 'School OS'

interface SumRow extends Record<string, unknown> {
  staff_id: string
  leave_type_id: string
  entitled: string | number
  adjusted: string | number
  used: string | number
  granted: boolean
}

/** Ledger sums per person and type for a year, with whether the year's grant has been posted. */
async function ledgerSums(
  { tx }: SchoolScope,
  yearId: string,
  staffIds: readonly string[] | null,
): Promise<Map<string, LedgerSums & { granted: boolean }>> {
  const who: SQL = staffIds ? sql`AND staff_id = ANY(${uuidArray(staffIds)})` : sql``
  const { rows } = await tx.execute<SumRow>(sql`
    SELECT staff_id, leave_type_id,
           coalesce(sum(half_days) FILTER (WHERE kind IN ('grant', 'carry_forward')), 0) AS entitled,
           coalesce(sum(half_days) FILTER (WHERE kind = 'adjustment'), 0) AS adjusted,
           coalesce(-sum(half_days) FILTER (WHERE kind IN ('leave', 'leave_reversal', 'leave_recount')), 0) AS used,
           bool_or(kind = 'grant') AS granted
      FROM leave_balance_entries
     WHERE academic_year_id = ${yearId} ${who}
     GROUP BY staff_id, leave_type_id`)
  return new Map(
    rows.map((r) => [
      `${r.staff_id}|${r.leave_type_id}`,
      { entitled: Number(r.entitled), adjusted: Number(r.adjusted), used: Number(r.used), granted: r.granted === true },
    ]),
  )
}

/** Half days asked for and not decided yet, per person and type, for a year. */
async function pendingSums(
  { tx }: SchoolScope,
  yearId: string,
  staffIds: readonly string[] | null,
  exceptRequestId?: string,
): Promise<Map<string, number>> {
  const who: SQL = staffIds ? sql`AND staff_id = ANY(${uuidArray(staffIds)})` : sql``
  const except: SQL = exceptRequestId ? sql`AND id <> ${exceptRequestId}` : sql``
  const { rows } = await tx.execute<{ staff_id: string; leave_type_id: string; pending: string | number }>(sql`
    SELECT staff_id, leave_type_id, sum(half_days) AS pending FROM staff_leave_requests
     WHERE academic_year_id = ${yearId} AND status = 'pending' ${who} ${except}
     GROUP BY staff_id, leave_type_id`)
  return new Map(rows.map((r) => [`${r.staff_id}|${r.leave_type_id}`, Number(r.pending)]))
}

/**
 * Balances for these people in a year: one per person and type that has a quota (leave without pay has no balance).
 * `types` may be the unwritten defaults (id null): then nothing is in the ledger and the balance is the grant.
 */
export async function balancesFor(
  scope: SchoolScope,
  year: YearRow,
  types: readonly LeaveTypeRow[],
  staff: readonly Pick<HrStaffRow, 'id' | 'joining_date'>[],
  options: { exceptRequestId?: string } = {},
): Promise<ApiLeaveBalance[]> {
  if (!staff.length) return []
  const ids = staff.map((s) => s.id)
  const sums = await ledgerSums(scope, year.id, ids)
  const pending = await pendingSums(scope, year.id, ids, options.exceptRequestId)
  const out: ApiLeaveBalance[] = []
  for (const person of staff) {
    for (const type of types) {
      if (type.quotaHalfDays === null) continue
      const key = `${person.id}|${type.id ?? ''}`
      const posted = sums.get(key)
      const due = posted?.granted ? 0 : entitlementHalfDays(type, year, person.joining_date)
      out.push(
        balanceFrom(
          person.id,
          type.code,
          { entitled: (posted?.entitled ?? 0) + due, adjusted: posted?.adjusted ?? 0, used: posted?.used ?? 0 },
          pending.get(key) ?? 0,
        ),
      )
    }
  }
  return out
}

/** One person's balance for one type in a year (null for a type without a quota). */
export async function balanceOf(
  scope: SchoolScope,
  year: YearRow,
  type: LeaveTypeRow,
  staff: Pick<HrStaffRow, 'id' | 'joining_date'>,
  options: { exceptRequestId?: string } = {},
): Promise<ApiLeaveBalance | null> {
  return (await balancesFor(scope, year, [type], [staff], options))[0] ?? null
}

export interface NewEntry {
  staffId: string
  leaveTypeId: string
  yearId: string
  kind: LeaveEntryKind
  /** Signed: a credit is positive. */
  halfDays: number
  leaveRequestId?: string | null
  reason?: string | null
  by: { userId: string | null; name: string }
}

/** Appends one entry. The ledger is only ever added to. */
export async function postEntry(scope: SchoolScope, clock: Clock, entry: NewEntry): Promise<string> {
  const id = uuidv7(clock.now().getTime())
  await scope.tx.execute(sql`
    INSERT INTO leave_balance_entries (id, school_id, staff_id, leave_type_id, academic_year_id, kind, half_days,
                                       leave_request_id, reason, created_by, created_by_name, created_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${entry.staffId}::uuid, ${entry.leaveTypeId}::uuid,
            ${entry.yearId}::uuid, ${entry.kind}, ${entry.halfDays}, ${entry.leaveRequestId ?? null}::uuid,
            ${entry.reason ?? null}, ${entry.by.userId}::uuid, ${entry.by.name}, ${clock.now().toISOString()}::timestamptz)`)
  return id
}

/**
 * Posts the year's grants this person is due and doesn't have yet (one per type with a quota). Call it under the
 * person's lock before anything else is written for them in that year; the unique index makes a second post a no-op
 * even without the lock.
 */
export async function ensureGrants(
  scope: SchoolScope,
  clock: Clock,
  year: YearRow,
  types: readonly StoredLeaveType[],
  staff: Pick<HrStaffRow, 'id' | 'joining_date'>,
): Promise<void> {
  const now = clock.now()
  const values = types
    .map((t) => ({ type: t, due: entitlementHalfDays(t, year, staff.joining_date) }))
    .filter((g) => g.due > 0)
    .map(
      (g) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${staff.id}::uuid, ${g.type.id}::uuid,
                  ${year.id}::uuid, 'grant', ${g.due}, ${SYSTEM}, ${now.toISOString()}::timestamptz)`,
    )
  if (!values.length) return
  await scope.tx.execute(sql`
    INSERT INTO leave_balance_entries (id, school_id, staff_id, leave_type_id, academic_year_id, kind, half_days,
                                       created_by_name, created_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, staff_id, leave_type_id, academic_year_id, kind)
      WHERE kind IN ('grant', 'carry_forward') DO NOTHING`)
}

/** HR's correction of a balance: an adjustment entry with its reason. Returns the balance before and after. */
export async function adjustBalance(
  scope: SchoolScope,
  clock: Clock,
  year: YearRow,
  type: StoredLeaveType,
  staff: Pick<HrStaffRow, 'id' | 'joining_date'>,
  input: { halfDays: number; reason: string },
  actor: HrActor,
): Promise<{ before: ApiLeaveBalance; after: ApiLeaveBalance }> {
  const before = (await balanceOf(scope, year, type, staff))!
  await postEntry(scope, clock, {
    staffId: staff.id,
    leaveTypeId: type.id,
    yearId: year.id,
    kind: 'adjustment',
    halfDays: input.halfDays,
    reason: input.reason.trim(),
    by: { userId: actor.userId, name: actor.name },
  })
  return { before, after: (await balanceOf(scope, year, type, staff))! }
}
