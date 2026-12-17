// A student who leaves the school loses their hostel bed on their last day (Hostel, Task 5; spec "Allotment": "A
// student who leaves the school ... has their bed vacated on that date automatically, audited"). Called inside the
// leaving write's own transaction: the student lifecycle's leaveSchool (withdrawal, graduation, a status change on the
// file) and the year rollover's commit (leavers and graduates). The allotment closes with end_reason 'left_school';
// no fee changes (a refund, if any, is the office's decision on the fee account).
import { sql } from 'drizzle-orm'
import { audit, auditDiff } from '../audit/audit'
import { auditLog } from '../db/core-schema'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'
import { uuidArray } from '../people/common'

/** Who made the student leave: their account, or null for the system. */
export interface VacateActor {
  userId: string | null
  requestId?: string | null
}

/**
 * Closes the current allotment of each of these students on `on` (their last day; never before the stay began), with
 * end_reason 'left_school', one audit entry each. Students with no bed are left alone.
 */
export async function vacateLeavers(
  scope: SchoolScope,
  studentIds: readonly string[],
  on: string,
  actor: VacateActor,
): Promise<number> {
  if (studentIds.length === 0) return 0
  const { rows } = await scope.tx.execute<{ id: string; student_id: string; bed_id: string; to_date: string }>(sql`
    UPDATE hostel_allotments SET to_date = GREATEST(from_date, ${on}::date), end_reason = 'left_school'
     WHERE student_id = ANY(${uuidArray(studentIds)}) AND to_date IS NULL
    RETURNING id, student_id, bed_id, to_date::text AS to_date`)
  for (const row of rows) {
    const entity = { type: 'hostel_allotment', id: row.id }
    const before = { studentId: row.student_id, bedId: row.bed_id, to: null, endReason: null }
    const after = { studentId: row.student_id, bedId: row.bed_id, to: row.to_date, endReason: 'left_school' }
    if (actor.userId) {
      await audit(
        scope,
        { actorId: actor.userId, requestId: actor.requestId },
        'hostel_allotment.vacate',
        entity,
        before,
        after,
      )
      continue
    }
    const diff = auditDiff(before, after)!
    await scope.tx.insert(auditLog).values({
      id: uuidv7(),
      schoolId: scope.schoolId,
      actorType: 'system',
      actorId: null,
      action: 'hostel_allotment.vacate',
      entityType: entity.type,
      entityId: entity.id,
      before: diff.before,
      after: diff.after,
      requestId: actor.requestId ?? null,
    })
  }
  return rows.length
}

/** One student leaves the school: their bed (if any) is vacated on `on`, audited. */
export async function vacateOnLeaving(
  scope: SchoolScope,
  studentId: string,
  on: string,
  actor: VacateActor,
): Promise<void> {
  await vacateLeavers(scope, [studentId], on, actor)
}
