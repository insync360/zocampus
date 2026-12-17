// The hostel at the year rollover (Hostel, Task 7; spec "Hostel fee": one charge per stay per year, never charged twice
// or lost). Called by the rollover commit (src/rollover/commit.ts) before it generates the new year's accounts.
import { sql } from 'drizzle-orm'
import { PREVIOUS_YEAR_FEE_REASON } from '@shared/hostel'
import { audit } from '../audit/audit'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'
import { uuidArray } from '../people/common'

/**
 * The year rollover: each continuing boarder whose run of stays (a stay and the ones it was moved from) began before
 * `on` (the new year's first day) has the current stay end that day, or the day it began if later, with 'year_end',
 * and a new stay in the same bed starts then ('rollover', not yet charged, so generation charges the new year's fee in
 * full), one audit entry each. A boarder moved after `on` is carried too: the move's difference stays on last year's
 * account. Only a new boarder, whose first stay began on or after `on` (allotted after the new year started, before
 * the commit), is left as is: that stay already has the new year's charge. Students with no bed are left alone.
 */
export async function carryBoarders(
  scope: SchoolScope,
  studentIds: readonly string[],
  on: string,
  actor: { userId: string; now: Date },
): Promise<number> {
  if (studentIds.length === 0) return 0
  const { rows } = await scope.tx.execute<{ id: string; student_id: string; bed_id: string; to_date: string }>(sql`
    WITH RECURSIVE run AS (
      SELECT h.id AS current_id, h.student_id, h.from_date FROM hostel_allotments h
       WHERE h.student_id = ANY(${uuidArray(studentIds)}) AND h.to_date IS NULL
      UNION
      SELECT run.current_id, p.student_id, p.from_date FROM run
        JOIN hostel_allotments p ON p.student_id = run.student_id AND p.end_reason = 'moved'
                                AND p.to_date = run.from_date
    )
    UPDATE hostel_allotments SET to_date = GREATEST(from_date, ${on}::date), end_reason = 'year_end'
     WHERE id IN (SELECT current_id FROM run GROUP BY current_id HAVING min(from_date) < ${on}::date)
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
  await waiveNewYearBoarders(scope, studentIds, on, actor)
  return rows.length
}

/**
 * A new boarder of the new year (their run of stays began on or after `on`) was charged on last year's account, and
 * that charge is this year's. When they were moved before the commit, the current stay holds nothing (the move charged
 * nothing on it, as last year's account had the fee): it is waived with PREVIOUS_YEAR_FEE_REASON, so the accounts
 * generated next skip it and charging it again needs a reason. Audited, one entry each.
 */
async function waiveNewYearBoarders(
  scope: SchoolScope,
  studentIds: readonly string[],
  on: string,
  actor: { userId: string; now: Date },
): Promise<void> {
  const paid = (alias: string) => sql`EXISTS (
    SELECT 1 FROM ledger_entries l WHERE l.school_id = ${sql.raw(alias)}.school_id
       AND l.hostel_allotment_id = ${sql.raw(alias)}.id AND l.entry_type = 'extra_charge'
       AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.school_id = l.school_id AND r.reverses_entry_id = l.id))`
  const { rows } = await scope.tx.execute<{ id: string; student_id: string }>(sql`
    WITH RECURSIVE run AS (
      SELECT h.id AS current_id, h.student_id, h.from_date, false AS paid FROM hostel_allotments h
       WHERE h.student_id = ANY(${uuidArray(studentIds)}) AND h.to_date IS NULL AND h.source <> 'upload'
         AND NOT h.charged AND h.pending_charge_paise IS NULL
      UNION
      SELECT run.current_id, p.student_id, p.from_date, ${paid('p')} FROM run
        JOIN hostel_allotments p ON p.student_id = run.student_id AND p.end_reason = 'moved'
                                AND p.to_date = run.from_date
    )
    UPDATE hostel_allotments
       SET pending_charge_paise = 0, pending_due_on = from_date, pending_reason = ${PREVIOUS_YEAR_FEE_REASON}
     WHERE id IN (SELECT current_id FROM run GROUP BY current_id
                   HAVING min(from_date) >= ${on}::date AND bool_or(paid))
    RETURNING id, student_id`)
  for (const row of rows) {
    await audit(
      scope,
      { actorId: actor.userId },
      'hostel_allotment.waive',
      { type: 'hostel_allotment', id: row.id },
      { pendingPaise: null },
      { studentId: row.student_id, pendingPaise: 0, reason: PREVIOUS_YEAR_FEE_REASON },
    )
  }
}
