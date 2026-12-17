// The night roll call as the office sees it (Hostel, Task 12; spec "Night roll call"): what school-wide readers get on
// top of the warden's view, the school's "roll call expected by" time, and the parent's hostel line. Everything runs
// in the request's school transaction (RLS).
//
// - Synced late: a mark that came from an offline phone's write received after the night's 06:00 cutoff (recorded
//   before it). A late write stores each applied mark with marked_at = the write's recorded time, the same instant the
//   submission keeps as recorded_at, so a mark still carrying a late submission's recorded time (by the same person)
//   is that write's. A later mark (a correction, a newer write) replaces marked_at, and the flag goes. A late copy of
//   an unchanged mark leaves the mark as it was (src/hostel/rollcall.ts), and on_leave (the server's, from approved
//   leave) is never flagged.
// - Corrections: every row of hostel_rollcall_corrections for the roll call, newest first (the reason included; the
//   notes are not).
import { sql } from 'drizzle-orm'
import {
  nightCutoffOf,
  rollcallByOf,
  type ApiHostelChildLine,
  type ApiRollcall,
  type ApiRollcallCorrection,
  type RollcallMark,
} from '@shared/hostel-rollcall'
import type { SchoolScope } from '../db/school-scope'
import { studentNameSql } from './allotments-read'
import { readRollcall } from './rollcall-read'

/** The students of a roll call whose mark arrived late (recorded before the cutoff, received after it). */
async function syncedLateOf({ tx }: SchoolScope, rollcallId: string, night: string): Promise<Set<string>> {
  const { rows } = await tx.execute<{ student_id: string }>(sql`
    SELECT m.student_id FROM hostel_rollcall_marks m
     WHERE m.rollcall_id = ${rollcallId}
       AND m.mark <> 'on_leave'
       AND EXISTS (SELECT 1 FROM hostel_rollcall_submissions s
                    WHERE s.school_id = m.school_id AND s.rollcall_id = m.rollcall_id
                      AND s.received_at > ${nightCutoffOf(night)}::timestamptz
                      AND s.recorded_at = m.marked_at
                      AND s.user_id IS NOT DISTINCT FROM m.marked_by)`)
  return new Set(rows.map((r) => r.student_id))
}

/** A roll call's corrections, newest first. */
async function correctionsOf({ tx }: SchoolScope, rollcallId: string): Promise<ApiRollcallCorrection[]> {
  const { rows } = await tx.execute<{
    student_id: string
    name: string
    before_mark: RollcallMark | null
    after_mark: RollcallMark
    reason: string
    corrected_by_name: string
    corrected_at: Date | string
  }>(sql`
    SELECT c.student_id, ${studentNameSql('s')} AS name, c.before_mark, c.after_mark, c.reason, c.corrected_by_name,
           c.corrected_at
      FROM hostel_rollcall_corrections c
      JOIN students s ON s.school_id = c.school_id AND s.id = c.student_id
     WHERE c.rollcall_id = ${rollcallId}
     ORDER BY c.corrected_at DESC, c.id DESC`)
  return rows.map((r) => ({
    studentId: r.student_id,
    name: r.name,
    beforeMark: r.before_mark,
    afterMark: r.after_mark,
    reason: r.reason,
    correctedByName: r.corrected_by_name,
    correctedAt: new Date(r.corrected_at).toISOString(),
  }))
}

/** One building's roll call for a night, for a school-wide reader: with synced-late marks and the corrections. */
export async function readRollcallForOffice(
  scope: SchoolScope,
  now: Date,
  buildingId: string,
  night: string,
): Promise<ApiRollcall> {
  const base = await readRollcall(scope, now, buildingId, night)
  const { rows } = await scope.tx.execute<{ id: string }>(sql`
    SELECT id FROM hostel_rollcalls WHERE building_id = ${buildingId} AND night = ${night}::date`)
  const id = rows[0]?.id
  const late = id ? await syncedLateOf(scope, id, night) : new Set<string>()
  return {
    ...base,
    floors: base.floors.map((f) => ({
      ...f,
      boarders: f.boarders.map((b) => ({ ...b, syncedLate: late.has(b.studentId) })),
    })),
    corrections: id ? await correctionsOf(scope, id) : [],
  }
}

/** The school's "roll call expected by" time (22:00 unless the admin set another). */
export async function rollcallByOn({ tx }: SchoolScope): Promise<string> {
  const { rows } = await tx.execute<{ settings: unknown }>(sql`SELECT settings FROM schools`)
  return rollcallByOf(rows[0]?.settings)
}

/** Sets the school's "roll call expected by" time; returns the time before. */
export async function setRollcallBy(scope: SchoolScope, rollcallBy: string): Promise<string> {
  const before = await rollcallByOn(scope)
  await scope.tx.execute(sql`
    UPDATE schools
       SET settings = jsonb_set(settings, '{hostel}',
                                coalesce(settings -> 'hostel', '{}'::jsonb) || jsonb_build_object('rollcallBy', ${rollcallBy}::text),
                                true)
     WHERE id = ${scope.schoolId}`)
  return before
}

/** Where a student sleeps now (their open stay), or null: the parent's line, nothing else of the hostel. */
export async function hostelLineOf({ tx }: SchoolScope, studentId: string): Promise<ApiHostelChildLine> {
  const { rows } = await tx.execute<{ building_name: string; room_number: string; bed_label: string }>(sql`
    SELECT bu.name AS building_name, r.number AS room_number, b.label AS bed_label
      FROM hostel_allotments a
      JOIN hostel_beds b ON b.school_id = a.school_id AND b.id = a.bed_id
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      JOIN hostel_floors f ON f.school_id = r.school_id AND f.id = r.floor_id
      JOIN hostel_buildings bu ON bu.school_id = f.school_id AND bu.id = f.building_id
     WHERE a.student_id = ${studentId} AND a.to_date IS NULL
     ORDER BY a.from_date DESC, a.id DESC
     LIMIT 1`)
  const row = rows[0]
  return {
    hostel: row ? { buildingName: row.building_name, roomNumber: row.room_number, bedLabel: row.bed_label } : null,
  }
}
