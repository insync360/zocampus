// Day-one boarders (Hostel, Task 8; spec "Allotment") as an import kind on Prompt 10's tooling: the students already in
// the hostel, and already paid for it, are loaded into their beds with no charge. The rules are
// shared/boarders-import-rules.ts, the allotment's own (server/src/hostel/allotments.ts) plus the file's.
//
// Each row becomes a current allotment: source 'upload', charged false (so generating the fee accounts never bills
// it: chargeNewBoarders skips source 'upload'), from the day of the commit. Nothing is written to the ledger.
//
// Locks follow the hostel's one order (layout.ts): the buildings, floors and rooms the beds are in, shared; then the
// beds, for update; then the students, for update, each in id order. The caller then checks the rows again against
// what it reads under those locks (steps.ts), so a layout edit or an allotment made at the same moment either waits
// for the commit or is seen by it.
//
// Undo deletes the batch's stays, but only while each is still the stay the upload made: current (no later move or
// vacate), never charged, and with no hostel fee entry on the ledger. The delete guard on hostel_allotments (0052)
// allows exactly this, naming the batch for the transaction (app.undo_boarders_batch).
import { sql } from 'drizzle-orm'
import { bedKey, type BoarderContext, type BoarderRecord } from '@shared/boarders-import-rules'
import type { ImportRowResult } from '@shared/import-rules'
import { audit, type AuditContext } from '../audit/audit'
import { hostelAllotments } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { requireHostelOn } from '../hostel/gate'
import type { CreatedRecord } from './batches'
import { chunked } from './util'

/** Every student (their gender, whether they have a class this year and a bed now) and every live bed by its names. */
export async function boarderContext(scope: SchoolScope): Promise<BoarderContext> {
  const { tx } = scope
  await requireHostelOn(scope)
  const { rows: students } = await tx.execute<{
    id: string
    admission_no: string
    name: string
    gender: 'M' | 'F' | 'O'
    enrolled: boolean
    boarder: boolean
  }>(sql`
    SELECT s.id, s.admission_no, btrim(s.first_name || ' ' || coalesce(s.last_name, '')) AS name, s.gender,
           s.status = 'active' AND EXISTS (SELECT 1 FROM enrolments e
                     JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.is_current
                    WHERE e.school_id = s.school_id AND e.student_id = s.id AND e.status = 'active') AS enrolled,
           EXISTS (SELECT 1 FROM hostel_allotments h WHERE h.school_id = s.school_id AND h.student_id = s.id
                    AND h.to_date IS NULL) AS boarder
      FROM students s`)
  const { rows: beds } = await tx.execute<{
    id: string
    building: string
    floor: string
    room: string
    label: string
    gender: 'boys' | 'girls' | 'any'
    usable: boolean
    taken: boolean
  }>(sql`
    SELECT b.id, bu.name AS building, f.name AS floor, r.number AS room, b.label, bu.gender,
           (b.status = 'in_use' AND r.kind = 'bedroom' AND r.status = 'in_use' AND bu.active) AS usable,
           EXISTS (SELECT 1 FROM hostel_allotments h WHERE h.school_id = b.school_id AND h.bed_id = b.id
                    AND h.to_date IS NULL) AS taken
      FROM hostel_beds b
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id AND r.retired_at IS NULL
      JOIN hostel_floors f ON f.school_id = r.school_id AND f.id = r.floor_id AND f.retired_at IS NULL
      JOIN hostel_buildings bu ON bu.school_id = f.school_id AND bu.id = f.building_id
     WHERE b.retired_at IS NULL`)
  return {
    students: new Map(
      students.map((s) => [
        s.admission_no.trim().toLowerCase(),
        { id: s.id, name: s.name, gender: s.gender, enrolled: s.enrolled, boarder: s.boarder },
      ]),
    ),
    beds: new Map(
      beds.map((b) => [
        bedKey(b.building, b.floor, b.room, b.label),
        { id: b.id, buildingGender: b.gender, usable: b.usable, taken: b.taken },
      ]),
    ),
  }
}

const uuids = (ids: readonly string[]) => sql`${sql.param([...ids])}::uuid[]`

/**
 * Locks what the rows write to, in the hostel's order, for the rest of the transaction. The caller re-checks the rows
 * after this returns.
 */
export async function lockBoarderRows(
  { tx }: SchoolScope,
  rows: readonly ImportRowResult<BoarderRecord>[],
): Promise<void> {
  const bedIds = rows.map((r) => r.record!.bedId).sort()
  const studentIds = rows.map((r) => r.record!.studentId).sort()
  await tx.execute(sql`
    SELECT 1 FROM hostel_buildings WHERE id IN (
      SELECT f.building_id FROM hostel_beds b JOIN hostel_rooms r ON r.id = b.room_id JOIN hostel_floors f ON f.id = r.floor_id
       WHERE b.id = ANY(${uuids(bedIds)})) ORDER BY id FOR SHARE`)
  await tx.execute(sql`
    SELECT 1 FROM hostel_floors WHERE id IN (
      SELECT r.floor_id FROM hostel_beds b JOIN hostel_rooms r ON r.id = b.room_id WHERE b.id = ANY(${uuids(bedIds)}))
     ORDER BY id FOR SHARE`)
  await tx.execute(sql`
    SELECT 1 FROM hostel_rooms WHERE id IN (SELECT room_id FROM hostel_beds WHERE id = ANY(${uuids(bedIds)}))
     ORDER BY id FOR SHARE`)
  await tx.execute(sql`SELECT 1 FROM hostel_beds WHERE id = ANY(${uuids(bedIds)}) ORDER BY id FOR UPDATE`)
  await tx.execute(sql`SELECT 1 FROM students WHERE id = ANY(${uuids(studentIds)}) ORDER BY id FOR UPDATE`)
}

/** Writes one current allotment per row, tagged with the batch. Nothing goes to the ledger. */
export async function commitBoarders(
  scope: SchoolScope,
  rows: readonly ImportRowResult<BoarderRecord>[],
  options: {
    batchId: string
    committedBy: string
    audit: AuditContext
    today: string
    nowMs: number
    onProgress?: (done: number, total: number) => Promise<void>
  },
): Promise<{ created: Record<string, number>; records: CreatedRecord[] }> {
  const { tx, schoolId } = scope
  const records: CreatedRecord[] = []
  const values = rows.map((row) => {
    const r = row.record!
    const id = uuidv7(options.nowMs)
    records.push({ rowNo: row.rowNo, table: 'hostel_allotments', id })
    return {
      id,
      schoolId,
      studentId: r.studentId,
      bedId: r.bedId,
      fromDate: options.today,
      source: 'upload' as const,
      charged: false,
      createdBy: options.committedBy,
      createdAt: new Date(options.nowMs),
    }
  })
  let done = 0
  for (const chunk of chunked(values, 1_000)) {
    await tx.insert(hostelAllotments).values(chunk)
    done += chunk.length
    await options.onProgress?.(done, values.length)
  }
  await audit(scope, options.audit, 'hostel_allotment.upload', { type: 'import_batch', id: options.batchId }, null, {
    allotments: values.length,
    from: options.today,
    charged: false,
  })
  // Keyed by the kind, as the dialog reads it ("2 boarders imported").
  return { created: { boarders: values.length }, records }
}

/** Why the batch can't be undone (empty when it can): stays that moved, were vacated, or were charged since. */
export async function boarderUndoBlockers({ tx }: SchoolScope, allotmentIds: readonly string[]): Promise<string[]> {
  if (!allotmentIds.length) return []
  const { rows } = await tx.execute<{ present: number; ended: number; charged: number }>(sql`
    SELECT count(*)::int AS present,
           count(*) FILTER (WHERE h.to_date IS NOT NULL)::int AS ended,
           count(*) FILTER (WHERE h.charged OR h.source <> 'upload' OR EXISTS (
             SELECT 1 FROM ledger_entries l WHERE l.school_id = h.school_id AND l.hostel_allotment_id = h.id))::int AS charged
      FROM hostel_allotments h WHERE h.id = ANY(${uuids(allotmentIds)})`)
  const r = rows[0]!
  const reasons: string[] = []
  if (r.present !== allotmentIds.length) reasons.push('Some of this import’s stays are missing.')
  if (r.ended) {
    reasons.push(`${r.ended} ${r.ended === 1 ? 'boarder has' : 'boarders have'} moved or left since the import.`)
  }
  if (r.charged) {
    reasons.push(`${r.charged} ${r.charged === 1 ? 'stay has' : 'stays have'} a hostel fee since the import.`)
  }
  return reasons
}

/** Deletes the batch's stays after locking them and checking none has changed. 409 with the reasons otherwise. */
export async function undoBoarders(
  scope: SchoolScope,
  input: { batchId: string; allotmentIds: readonly string[]; audit: AuditContext },
): Promise<{ removed: number }> {
  const { tx } = scope
  await requireHostelOn(scope)
  if (input.allotmentIds.length) {
    await tx.execute(
      sql`SELECT 1 FROM hostel_allotments WHERE id = ANY(${uuids(input.allotmentIds)}) ORDER BY id FOR UPDATE`,
    )
  }
  const reasons = await boarderUndoBlockers(scope, input.allotmentIds)
  if (reasons.length) {
    throw new AppError('conflict', `This import can’t be undone: ${reasons.join(' ')}`, { details: { reasons } })
  }
  await tx.execute(sql`SELECT set_config('app.undo_boarders_batch', ${input.batchId}, true)`)
  const result = await tx.execute(sql`DELETE FROM hostel_allotments WHERE id = ANY(${uuids(input.allotmentIds)})`)
  await tx.execute(sql`SELECT set_config('app.undo_boarders_batch', '', true)`)
  const removed = result.rowCount ?? 0
  await audit(scope, input.audit, 'hostel_allotment.upload_undo', { type: 'import_batch', id: input.batchId }, null, {
    allotments: removed,
  })
  return { removed }
}
