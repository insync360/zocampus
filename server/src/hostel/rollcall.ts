// The night roll call, written (Hostel, Task 10; spec "Night roll call"; shared/hostel-rollcall.ts):
//
//   - The warden's marks (writeWardenMarks): any subset of the building's boarders on that night, and submit to close
//     the register. Taken until 06:00 IST the next morning; a phone that recorded its marks offline inside that window
//     may send them up to a day after it (wardenWriteTime), unless the admin has corrected that night (409
//     rollcall_corrected: a late sync never overwrites a correction). Each mark keeps when it was made (the phone's
//     recorded time), and a mark is never replaced by one made earlier: two phones syncing out of order keep the newer
//     mark, and the answer names the stale ones. A mark recorded at or before the admin's latest correction of that
//     boarder that night is stale too, whenever it arrives. The phone's clientId is unique per school: the same write
//     sent again (the outbox resending with a new key) changes nothing and gets the replay answer, even after the window
//     closed.
//   - The admin's correction (correctMarks): any time, with a reason; one append-only row per boarder changed.
//   - A boarder on approved student leave that date is stored on_leave whatever was sent, unless sent present (back
//     early). Whenever a write leaves the register submitted (a submit, a later write, a correction), every boarder on
//     leave left unmarked, or still marked absent or away from before the leave was approved, is stored on_leave; so
//     a leave approved after the warden's draft never sends the family an absence alert.
//
// The caller has checked who may do it (the route: hostel.rollcall.take or hostel.rollcall.correct on the building).
import { sql } from 'drizzle-orm'
import {
  nightOf,
  wardenWriteTime,
  type RollcallCorrectInput,
  type RollcallMark,
  type RollcallMarksInput,
  type RollcallStatus,
  type SentMark,
} from '@shared/hostel-rollcall'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { uuidArray } from '../people/common'
import { buildingName, marksOf, onLeaveOn, rosterOn, type MarkRow } from './rollcall-read'

export interface RollcallActor {
  userId: string
  /** The person's name, for the register ("Submitted by"). */
  name: string
}

/** What a write changed, for the audit: each boarder's mark before and after (never the notes). */
export interface RollcallChange {
  rollcallId: string
  statusBefore: RollcallStatus | 'not_taken'
  status: RollcallStatus
  before: Record<string, RollcallMark | null>
  after: Record<string, RollcallMark>
}

/** The roll call of a building on a night, made if missing, locked for this transaction. */
async function lockRollcall(
  { tx, schoolId }: SchoolScope,
  now: Date,
  buildingId: string,
  night: string,
): Promise<{ id: string; status: RollcallStatus; existed: boolean }> {
  const { rows: made } = await tx.execute<{ id: string }>(sql`
    INSERT INTO hostel_rollcalls (id, school_id, building_id, night, status, created_at, updated_at)
    VALUES (${uuidv7(now.getTime())}, ${schoolId}, ${buildingId}, ${night}::date, 'open', ${now}, ${now})
    ON CONFLICT (school_id, building_id, night) DO NOTHING
    RETURNING id`)
  const { rows } = await tx.execute<{ id: string; status: RollcallStatus }>(sql`
    SELECT id, status FROM hostel_rollcalls WHERE building_id = ${buildingId} AND night = ${night}::date FOR UPDATE`)
  return { ...rows[0]!, existed: made.length === 0 }
}

/** The boarders on the list that night, and those of them on leave; 400 naming anyone sent who is not on it. */
async function rosterFor(
  scope: SchoolScope,
  buildingId: string,
  night: string,
  sent: readonly { studentId: string }[],
) {
  const roster = await rosterOn(scope, night, [buildingId])
  const on = new Set(roster.map((r) => r.studentId))
  const strangers = sent.map((m) => m.studentId).filter((id) => !on.has(id))
  if (strangers.length > 0) {
    throw new AppError('bad_request', "Some of these students don't board in this building that night.", {
      details: { studentIds: strangers },
    })
  }
  return {
    roster,
    leave: await onLeaveOn(
      scope,
      roster.map((r) => r.studentId),
      night,
    ),
  }
}

/** What is stored for a sent mark: on leave is never absent or away; a note only where it means something. */
function storedMark(
  m: { mark: SentMark; note?: string },
  onLeave: boolean,
): { mark: RollcallMark; note: string | null } {
  if (onLeave && m.mark !== 'present') return { mark: 'on_leave', note: null }
  return { mark: m.mark, note: m.note ?? null }
}

async function setSubmitted(
  { tx }: SchoolScope,
  rollcallId: string,
  actor: RollcallActor,
  at: Date,
  now: Date,
): Promise<void> {
  await tx.execute(sql`
    UPDATE hostel_rollcalls
       SET status = 'submitted', submitted_by = ${actor.userId}, submitted_by_name = ${actor.name.slice(0, 200)},
           submitted_at = ${at}, updated_at = ${now}
     WHERE id = ${rollcallId} AND status = 'open'`)
}

/**
 * On a submitted register, each boarder on leave is on_leave: stored for those with no mark yet, and over an absent or
 * away mark made before the leave was approved. Returns each one changed, with the mark it had.
 */
async function settleLeave(
  { tx, schoolId }: SchoolScope,
  rollcallId: string,
  leave: Set<string>,
  actor: RollcallActor,
  at: Date,
): Promise<Map<string, RollcallMark | null>> {
  const changed = new Map<string, RollcallMark | null>()
  if (leave.size === 0) return changed
  const ids = uuidArray([...leave])
  const { rows: was } = await tx.execute<{ student_id: string; mark: RollcallMark }>(sql`
    SELECT student_id, mark FROM hostel_rollcall_marks
     WHERE rollcall_id = ${rollcallId} AND student_id = ANY(${ids}) AND mark IN ('absent', 'away_permitted')
     FOR UPDATE`)
  await tx.execute(sql`
    UPDATE hostel_rollcall_marks SET mark = 'on_leave', note = NULL, marked_by = ${actor.userId},
           marked_at = greatest(marked_at, ${at}::timestamptz)
     WHERE rollcall_id = ${rollcallId} AND student_id = ANY(${ids}) AND mark IN ('absent', 'away_permitted')`)
  for (const r of was) changed.set(r.student_id, r.mark)
  const values = [...leave].map(
    (studentId) => sql`(${schoolId}::uuid, ${rollcallId}::uuid, ${studentId}::uuid, 'on_leave', NULL,
                        ${actor.userId}::uuid, ${at}::timestamptz)`,
  )
  const { rows } = await tx.execute<{ student_id: string }>(sql`
    INSERT INTO hostel_rollcall_marks (school_id, rollcall_id, student_id, mark, note, marked_by, marked_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, rollcall_id, student_id) DO NOTHING
    RETURNING student_id`)
  for (const r of rows) changed.set(r.student_id, null)
  return changed
}

/** The latest correction of each boarder's mark on a roll call. */
async function correctedAt({ tx }: SchoolScope, rollcallId: string): Promise<Map<string, Date>> {
  const { rows } = await tx.execute<{ student_id: string; at: Date | string }>(sql`
    SELECT student_id, max(corrected_at) AS at FROM hostel_rollcall_corrections
     WHERE rollcall_id = ${rollcallId} GROUP BY student_id`)
  return new Map(rows.map((r) => [r.student_id, new Date(r.at)]))
}

/** A write already applied (the outbox resending it): the replay answer, or 400 for another roll call's clientId. */
async function replayOf(
  { tx }: SchoolScope,
  buildingId: string,
  night: string,
  clientId: string,
): Promise<WardenWrite | null> {
  const { rows } = await tx.execute<{
    rollcall_id: string
    building_id: string
    night: string
    status: RollcallStatus
  }>(
    sql`
    SELECT s.rollcall_id, rc.building_id, rc.night::text AS night, rc.status
      FROM hostel_rollcall_submissions s
      JOIN hostel_rollcalls rc ON rc.school_id = s.school_id AND rc.id = s.rollcall_id
     WHERE s.client_id = ${clientId}`,
  )
  const seen = rows[0]
  if (!seen) return null
  if (seen.building_id !== buildingId || seen.night !== night) {
    throw new AppError('bad_request', 'This clientId was already used for another roll call.')
  }
  return {
    rollcallId: seen.rollcall_id,
    statusBefore: seen.status,
    status: seen.status,
    before: {},
    after: {},
    replayed: true,
    stale: [],
  }
}

export type WardenWrite = RollcallChange & { replayed: boolean; stale: string[] }

/** The warden's marks for a night (see the top of the file). */
export async function writeWardenMarks(
  scope: SchoolScope,
  clock: Clock,
  buildingId: string,
  night: string,
  input: RollcallMarksInput & { marks: { studentId: string; mark: SentMark; note?: string }[] },
  actor: RollcallActor,
): Promise<WardenWrite> {
  const { tx, schoolId } = scope
  const now = clock.now()
  await buildingName(scope, buildingId)
  // The same write again (the outbox resending it): nothing changes, whenever it arrives.
  const replay = await replayOf(scope, buildingId, night, input.clientId)
  if (replay) return replay
  const time = wardenWriteTime(night, now, input.recordedAt)
  if (!time.ok) throw new AppError(time.code, time.message)
  const rollcall = await lockRollcall(scope, now, buildingId, night)
  const statusBefore: RollcallStatus | 'not_taken' = rollcall.existed ? rollcall.status : 'not_taken'
  // Two sends of one clientId racing: the second waits on the lock above, then replays.
  const raced = await replayOf(scope, buildingId, night, input.clientId)
  if (raced) return raced
  if (time.late) {
    const { rows: corrected } = await tx.execute(sql`
      SELECT 1 FROM hostel_rollcall_corrections WHERE rollcall_id = ${rollcall.id} LIMIT 1`)
    if (corrected.length > 0) {
      throw new AppError(
        'rollcall_corrected',
        "The admin has corrected that night's roll call since these marks were taken: they weren't applied.",
      )
    }
  }
  await tx.execute(sql`
    INSERT INTO hostel_rollcall_submissions (school_id, client_id, rollcall_id, user_id, recorded_at, received_at)
    VALUES (${schoolId}, ${input.clientId}, ${rollcall.id}, ${actor.userId}, ${input.recordedAt ? time.at : null}, ${now})`)

  const { leave } = await rosterFor(scope, buildingId, night, input.marks)
  const existing = (await marksOf(scope, [rollcall.id])).get(rollcall.id) ?? new Map<string, MarkRow>()
  const before: Record<string, RollcallMark | null> = {}
  const after: Record<string, RollcallMark> = {}
  const applied = new Set<string>()
  // A boarder the admin corrected after (or at) the moment these marks were taken keeps the correction.
  const corrected = await correctedAt(scope, rollcall.id)
  const current = input.marks.filter((m) => {
    const fixed = corrected.get(m.studentId)
    return fixed === undefined || time.at.getTime() > fixed.getTime()
  })
  if (current.length > 0) {
    const stored = current.map((m) => ({ studentId: m.studentId, ...storedMark(m, leave.has(m.studentId)) }))
    const row = (m: (typeof stored)[number]) =>
      sql`(${schoolId}::uuid, ${rollcall.id}::uuid, ${m.studentId}::uuid, ${m.mark}, ${m.note}, ${actor.userId}::uuid,
           ${time.at}::timestamptz)`
    const values = stored.map(row)
    // A mark made later (another phone, or the admin) is never replaced by this one. A copy of the mark already there
    // (same mark and note) changes nothing, so it keeps its time and who made it: a late duplicate of an unchanged mark
    // is not a late change ("synced late", src/hostel/rollcall-office.ts).
    const { rows } = await tx.execute<{ student_id: string }>(sql`
      INSERT INTO hostel_rollcall_marks (school_id, rollcall_id, student_id, mark, note, marked_by, marked_at)
      VALUES ${sql.join(values, sql`, `)}
      ON CONFLICT (school_id, rollcall_id, student_id) DO UPDATE
         SET mark = EXCLUDED.mark, note = EXCLUDED.note, marked_by = EXCLUDED.marked_by, marked_at = EXCLUDED.marked_at
       WHERE hostel_rollcall_marks.marked_at <= EXCLUDED.marked_at
         AND (hostel_rollcall_marks.mark, hostel_rollcall_marks.note) IS DISTINCT FROM (EXCLUDED.mark, EXCLUDED.note)
      RETURNING student_id`)
    for (const r of rows) applied.add(r.student_id)
    // The unchanged copies count as applied for the phone (not stale) when they are not older than the mark there.
    for (const m of stored) {
      const was = existing.get(m.studentId)
      if (was && was.mark === m.mark && was.note === m.note && was.markedAt.getTime() <= time.at.getTime()) {
        applied.add(m.studentId)
      }
    }
    for (const m of stored) {
      const was = existing.get(m.studentId)
      if (!applied.has(m.studentId) || (was?.mark === m.mark && was.note === m.note)) continue
      before[m.studentId] = was?.mark ?? null
      after[m.studentId] = m.mark
    }
  }
  let status = rollcall.status
  if (input.submit) {
    await setSubmitted(scope, rollcall.id, actor, time.at, now)
    status = 'submitted'
  }
  if (status === 'submitted') {
    for (const [studentId, was] of await settleLeave(scope, rollcall.id, leave, actor, time.at)) {
      before[studentId] ??= was
      after[studentId] = 'on_leave'
    }
  }
  await tx.execute(sql`UPDATE hostel_rollcalls SET updated_at = ${now} WHERE id = ${rollcall.id}`)
  return {
    rollcallId: rollcall.id,
    statusBefore,
    status,
    before,
    after,
    replayed: false,
    stale: input.marks.map((m) => m.studentId).filter((id) => !applied.has(id)),
  }
}

/** The admin's correction of a night's roll call, with a reason (any time once the night has started). */
export async function correctMarks(
  scope: SchoolScope,
  clock: Clock,
  buildingId: string,
  night: string,
  input: RollcallCorrectInput & { marks: { studentId: string; mark: SentMark; note?: string }[] },
  actor: RollcallActor,
): Promise<RollcallChange> {
  const { tx, schoolId } = scope
  const now = clock.now()
  await buildingName(scope, buildingId)
  if (night > nightOf(now)) throw new AppError('rollcall_not_open', "That night's roll call hasn't started yet.")
  const rollcall = await lockRollcall(scope, now, buildingId, night)
  const { leave } = await rosterFor(scope, buildingId, night, input.marks)
  const existing = (await marksOf(scope, [rollcall.id])).get(rollcall.id) ?? new Map<string, MarkRow>()
  const before: Record<string, RollcallMark | null> = {}
  const after: Record<string, RollcallMark> = {}
  const reason = input.reason.trim()
  for (const m of input.marks) {
    const next = storedMark(m, leave.has(m.studentId))
    const was = existing.get(m.studentId)
    if (was && was.mark === next.mark && was.note === next.note) continue
    await tx.execute(sql`
      INSERT INTO hostel_rollcall_marks (school_id, rollcall_id, student_id, mark, note, marked_by, marked_at)
      VALUES (${schoolId}, ${rollcall.id}, ${m.studentId}, ${next.mark}, ${next.note}, ${actor.userId}, ${now})
      ON CONFLICT (school_id, rollcall_id, student_id) DO UPDATE
         SET mark = EXCLUDED.mark, note = EXCLUDED.note, marked_by = EXCLUDED.marked_by, marked_at = EXCLUDED.marked_at`)
    await tx.execute(sql`
      INSERT INTO hostel_rollcall_corrections (id, school_id, rollcall_id, student_id, before_mark, before_note,
                                               after_mark, after_note, reason, corrected_by, corrected_by_name,
                                               corrected_at)
      VALUES (${uuidv7(now.getTime())}, ${schoolId}, ${rollcall.id}, ${m.studentId}, ${was?.mark ?? null},
              ${was?.note ?? null}, ${next.mark}, ${next.note}, ${reason}, ${actor.userId}, ${actor.name.slice(0, 200)},
              ${now})`)
    before[m.studentId] = was?.mark ?? null
    after[m.studentId] = next.mark
  }
  // A correction closes a register the warden never sent.
  await setSubmitted(scope, rollcall.id, actor, now, now)
  for (const [studentId, was] of await settleLeave(scope, rollcall.id, leave, actor, now)) {
    before[studentId] ??= was
    after[studentId] = 'on_leave'
  }
  await tx.execute(sql`UPDATE hostel_rollcalls SET updated_at = ${now} WHERE id = ${rollcall.id}`)
  return {
    rollcallId: rollcall.id,
    statusBefore: rollcall.existed ? rollcall.status : 'not_taken',
    status: 'submitted',
    before,
    after,
  }
}
