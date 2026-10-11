// TDS entered by hand, per person per month (Prompt 30; PRD HR-5: "TDS entered by hand"; the automated engine is
// v1.1). A month's payslip takes what was entered for the person for that month (staff_tds_entries; zero is an entry),
// and otherwise the standing monthly amount on their salary structure (Prompt 29). Nothing here works tax out.
//
// An entry for a month whose payroll is locked never changes (the route says why; migration 0032's trigger refuses it
// for every writer). An entry made while the month's run is calculated but not locked makes the run stale: locking
// asks for it to be calculated again, so the person approving sees the figure.
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql } from 'drizzle-orm'
import { addMonths, monthEnd, monthLabel, monthOf, monthStart } from '@shared/payroll'
import type { ApiTdsMonth, ApiTdsRow, TdsEntryBody } from '@shared/statutory'
import type { SchoolScope } from '../db/school-scope'
import { HR_STAFF_COLUMNS, hrStaffById, toHrStaff, type HrActor, type HrStaffRow } from '../hr/common'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { lastLockedMonth, refusal, structureFor, structureRows } from './structures'

interface EntryRow extends Record<string, unknown> {
  staff_id: string
  amount_paise: string | number
  note: string | null
  updated_by_name: string
}

/** What was entered for a month: staff id → paise. */
export async function tdsEntriesOf({ tx }: SchoolScope, month: string): Promise<Map<string, number>> {
  const { rows } = await tx.execute<EntryRow>(
    sql`SELECT staff_id, amount_paise, note, updated_by_name FROM staff_tds_entries WHERE month = ${month}`,
  )
  return new Map(rows.map((r) => [r.staff_id, Number(r.amount_paise)]))
}

/** GET /payroll/statutory/tds?month=: everyone with a salary structure in the month, and what their payslip takes. */
export async function tdsMonth(scope: SchoolScope, month: string): Promise<ApiTdsMonth> {
  const first = monthStart(month)
  const last = monthEnd(month)
  const { rows: staff } = await scope.tx.execute<HrStaffRow>(sql`
    SELECT ${HR_STAFF_COLUMNS} FROM staff st
     WHERE st.joining_date <= ${last}::date AND (st.last_working_day IS NULL OR st.last_working_day >= ${first}::date)
     ORDER BY st.name, st.id LIMIT 5000`)
  const structures = await structureRows(scope)
  const { rows: entries } = await scope.tx.execute<EntryRow>(
    sql`SELECT staff_id, amount_paise, note, updated_by_name FROM staff_tds_entries WHERE month = ${month}`,
  )
  const entered = new Map(entries.map((e) => [e.staff_id, e]))
  const locked = await lastLockedMonth(scope)
  const rows: ApiTdsRow[] = []
  for (const person of staff) {
    const structure = structureFor(structures, person.id, month).current
    if (!structure) continue
    const entry = entered.get(person.id)
    rows.push({
      staff: toHrStaff(person),
      standingPaise: structure.tdsMonthlyPaise,
      enteredPaise: entry ? Number(entry.amount_paise) : null,
      amountPaise: entry ? Number(entry.amount_paise) : structure.tdsMonthlyPaise,
      note: entry?.note ?? null,
      updatedByName: entry?.updated_by_name ?? null,
    })
  }
  return { month, editable: !locked || month > locked, rows }
}

/**
 * Enters (or, with a null amount, removes) a person's TDS for a month. Nobody enters their own (403 `own_pay`). Call
 * under the payroll lock.
 */
export async function saveTdsEntry(
  scope: SchoolScope,
  clock: Clock,
  staffId: string,
  body: TdsEntryBody,
  actor: HrActor,
  today: string,
): Promise<{ staffName: string; beforePaise: number | null; afterPaise: number | null }> {
  if (actor.staffId === staffId) {
    throw new AppError('forbidden', "You can't set your own pay.", { details: { reason: 'own_pay' } })
  }
  const staff = await hrStaffById(scope, staffId)
  if (!staff) throw new AppError('not_found', 'No such staff member.')
  const locked = await lastLockedMonth(scope)
  if (locked && body.month <= locked) {
    throw refusal(
      'payroll_locked',
      `${monthLabel(body.month)}'s payroll is locked: what it deducted never changes. Enter TDS for ${monthLabel(addMonths(locked, 1))} or later.`,
      { lockedMonth: locked },
    )
  }
  if (body.month > addMonths(monthOf(today), 24)) {
    throw new AppError('bad_request', 'Choose a month within the next two years.')
  }
  const { rows: old } = await scope.tx.execute<EntryRow>(sql`
    SELECT staff_id, amount_paise, note, updated_by_name FROM staff_tds_entries
     WHERE staff_id = ${staffId} AND month = ${body.month} FOR UPDATE`)
  const beforePaise = old[0] ? Number(old[0].amount_paise) : null
  if (body.amountPaise === null) {
    await scope.tx.execute(sql`DELETE FROM staff_tds_entries WHERE staff_id = ${staffId} AND month = ${body.month}`)
  } else {
    await scope.tx.execute(sql`
      INSERT INTO staff_tds_entries (school_id, staff_id, month, amount_paise, note, updated_by, updated_by_name, updated_at)
      VALUES (${scope.schoolId}::uuid, ${staffId}::uuid, ${body.month}, ${body.amountPaise}, ${body.note?.trim() || null},
              ${actor.userId}::uuid, ${actor.name}, ${clock.now().toISOString()}::timestamptz)
      ON CONFLICT (school_id, staff_id, month) DO UPDATE
        SET amount_paise = EXCLUDED.amount_paise, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by,
            updated_by_name = EXCLUDED.updated_by_name, updated_at = EXCLUDED.updated_at`)
  }
  return { staffName: staff.name, beforePaise, afterPaise: body.amountPaise }
}
