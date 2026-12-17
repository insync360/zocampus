// The night roll call, read (Hostel, Task 10; spec "Night roll call"): who is on a building's list for a night, and
// what the roll call says of them. Everything runs in the request's school transaction (RLS).
//
// Who is on the list: every boarder whose stay in a bed of the building covers the night (from_date <= night, and
// to_date after it or open), taken from the allotment history by student: the latest stay covering the night wins, so
// a stay split by a move or the year rollover (closed 'moved' / 'year_end' and reopened the same day) neither
// duplicates nor drops a boarder. A boarder on approved student leave that date shows onLeave.
//
// What a warden sees of a boarder is what roll call needs (as the bed map): name, class, room and bed, plus the primary
// guardian's name and phone for night emergencies (spec "Night roll call"). Students have no photo on record yet.
import { sql } from 'drizzle-orm'
import {
  countMarks,
  wardenCanEdit,
  type ApiRollcall,
  type ApiRollcallBoarder,
  type ApiRollcallBuildingSummary,
  type ApiRollcallFloor,
  type RollcallMark,
  type RollcallStatus,
} from '@shared/hostel-rollcall'
import { approvedLeave } from '../attendance/leave'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidArray } from '../people/common'
import { studentNameSql } from './allotments-read'

/** A boarder on a night's list, with where they sleep. */
export interface RosterRow {
  studentId: string
  name: string
  firstName: string
  classLabel: string
  buildingId: string
  floorId: string
  floorName: string
  roomNumber: string
  bedLabel: string
  guardian: { name: string; phone: string } | null
}

/** The boarders of these buildings (all of the school's when omitted) on a night, in floor, room and bed order. */
export async function rosterOn(
  { tx }: SchoolScope,
  night: string,
  buildingIds?: readonly string[],
): Promise<RosterRow[]> {
  if (buildingIds && buildingIds.length === 0) return []
  const { rows } = await tx.execute<{
    student_id: string
    name: string
    first_name: string
    class_label: string
    building_id: string
    floor_id: string
    floor_name: string
    room_number: string
    bed_label: string
    guardian_name: string | null
    guardian_phone: string | null
  }>(sql`
    WITH stays AS (
      SELECT DISTINCT ON (a.student_id) a.student_id, a.bed_id
        FROM hostel_allotments a
       WHERE a.from_date <= ${night}::date AND (a.to_date IS NULL OR a.to_date > ${night}::date)
       ORDER BY a.student_id, a.from_date DESC, a.created_at DESC, a.id DESC
    )
    SELECT st.student_id, ${studentNameSql('s')} AS name, s.first_name, coalesce(cl.label, '') AS class_label,
           f.building_id, f.id AS floor_id, f.name AS floor_name, r.number AS room_number, b.label AS bed_label,
           gd.name AS guardian_name, gd.phone AS guardian_phone
      FROM stays st
      JOIN students s ON s.id = st.student_id
      JOIN hostel_beds b ON b.id = st.bed_id
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      JOIN hostel_floors f ON f.school_id = r.school_id AND f.id = r.floor_id
      LEFT JOIN LATERAL (
        SELECT c.name || '-' || sec.name AS label
          FROM enrolments e
          JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.is_current
          JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
          JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
         WHERE e.school_id = s.school_id AND e.student_id = s.id AND e.status = 'active'
         ORDER BY e.starts_on DESC
         LIMIT 1) cl ON true
      LEFT JOIN LATERAL (
        SELECT g.name, g.phone
          FROM student_guardians sg
          JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
         WHERE sg.school_id = s.school_id AND sg.student_id = s.id
         ORDER BY sg.is_primary DESC, g.id
         LIMIT 1) gd ON true
     WHERE ${buildingIds ? sql`f.building_id = ANY(${uuidArray(buildingIds)})` : sql`TRUE`}
     ORDER BY f.building_id, f.position, f.id, length(r.number), r.number, b.position, b.label`)
  return rows.map((r) => ({
    studentId: r.student_id,
    name: r.name,
    firstName: r.first_name,
    classLabel: r.class_label,
    buildingId: r.building_id,
    floorId: r.floor_id,
    floorName: r.floor_name,
    roomNumber: r.room_number,
    bedLabel: r.bed_label,
    guardian:
      r.guardian_name === null || r.guardian_phone === null ? null : { name: r.guardian_name, phone: r.guardian_phone },
  }))
}

/** The boarders among these who are on approved student leave that date (leave covers the night of each date). */
export async function onLeaveOn(
  scope: SchoolScope,
  studentIds: readonly string[],
  night: string,
): Promise<Set<string>> {
  return new Set((await approvedLeave(scope, studentIds, night)).map((l) => l.studentId))
}

export interface RollcallRow {
  id: string
  buildingId: string
  night: string
  status: RollcallStatus
  submittedAt: string | null
  submittedByName: string | null
  corrected: boolean
}

/** The roll calls of these buildings on a night, by building. */
export async function rollcallsOn(
  { tx }: SchoolScope,
  night: string,
  buildingIds?: readonly string[],
): Promise<Map<string, RollcallRow>> {
  const { rows } = await tx.execute<{
    id: string
    building_id: string
    night: string
    status: RollcallStatus
    submitted_at: Date | string | null
    submitted_by_name: string | null
    corrected: boolean
  }>(sql`
    SELECT rc.id, rc.building_id, rc.night::text AS night, rc.status, rc.submitted_at, rc.submitted_by_name,
           EXISTS (SELECT 1 FROM hostel_rollcall_corrections c
                    WHERE c.school_id = rc.school_id AND c.rollcall_id = rc.id) AS corrected
      FROM hostel_rollcalls rc
     WHERE rc.night = ${night}::date
       ${buildingIds ? sql`AND rc.building_id = ANY(${uuidArray(buildingIds)})` : sql``}`)
  return new Map(
    rows.map((r) => [
      r.building_id,
      {
        id: r.id,
        buildingId: r.building_id,
        night: r.night,
        status: r.status,
        submittedAt: r.submitted_at === null ? null : new Date(r.submitted_at).toISOString(),
        submittedByName: r.submitted_by_name,
        corrected: r.corrected,
      },
    ]),
  )
}

export interface MarkRow {
  mark: RollcallMark
  note: string | null
  markedAt: Date
}

/** The marks of these roll calls, by roll call and student. */
export async function marksOf(
  { tx }: SchoolScope,
  rollcallIds: readonly string[],
): Promise<Map<string, Map<string, MarkRow>>> {
  const out = new Map<string, Map<string, MarkRow>>()
  if (rollcallIds.length === 0) return out
  const { rows } = await tx.execute<{
    rollcall_id: string
    student_id: string
    mark: RollcallMark
    note: string | null
    marked_at: Date | string
  }>(sql`
    SELECT rollcall_id, student_id, mark, note, marked_at FROM hostel_rollcall_marks
     WHERE rollcall_id = ANY(${uuidArray(rollcallIds)})`)
  for (const r of rows) {
    const of = out.get(r.rollcall_id) ?? new Map<string, MarkRow>()
    of.set(r.student_id, { mark: r.mark, note: r.note, markedAt: new Date(r.marked_at) })
    out.set(r.rollcall_id, of)
  }
  return out
}

/** A building's name (404 when it is not this school's). */
export async function buildingName({ tx }: SchoolScope, buildingId: string): Promise<string> {
  const { rows } = await tx.execute<{ name: string }>(sql`SELECT name FROM hostel_buildings WHERE id = ${buildingId}`)
  if (!rows[0]) throw new AppError('not_found', "That building doesn't exist.")
  return rows[0].name
}

function boardersOf(roster: readonly RosterRow[], marks: Map<string, MarkRow>, leave: Set<string>) {
  return roster.map((r): ApiRollcallBoarder & { floorId: string; floorName: string } => ({
    studentId: r.studentId,
    name: r.name,
    classLabel: r.classLabel,
    roomNumber: r.roomNumber,
    bedLabel: r.bedLabel,
    mark: marks.get(r.studentId)?.mark ?? null,
    note: marks.get(r.studentId)?.note ?? null,
    onLeave: leave.has(r.studentId),
    guardian: r.guardian,
    floorId: r.floorId,
    floorName: r.floorName,
  }))
}

/** One building's roll call for a night, grouped by floor. */
export async function readRollcall(
  scope: SchoolScope,
  now: Date,
  buildingId: string,
  night: string,
): Promise<ApiRollcall> {
  const name = await buildingName(scope, buildingId)
  const roster = await rosterOn(scope, night, [buildingId])
  const rollcall = (await rollcallsOn(scope, night, [buildingId])).get(buildingId)
  const marks = rollcall ? ((await marksOf(scope, [rollcall.id])).get(rollcall.id) ?? new Map()) : new Map()
  const leave = await onLeaveOn(
    scope,
    roster.map((r) => r.studentId),
    night,
  )
  const floors: ApiRollcallFloor[] = []
  for (const { floorId, floorName, ...boarder } of boardersOf(roster, marks, leave)) {
    const last = floors.at(-1)
    if (last?.floorId === floorId) last.boarders.push(boarder)
    else floors.push({ floorId, name: floorName, boarders: [boarder] })
  }
  return {
    buildingId,
    buildingName: name,
    night,
    status: rollcall?.status ?? 'not_taken',
    submittedAt: rollcall?.submittedAt ?? null,
    submittedByName: rollcall?.submittedByName ?? null,
    wardenCanEdit: wardenCanEdit(night, now),
    corrected: rollcall?.corrected ?? false,
    floors,
  }
}

/** The night's overview: each active building of `buildingIds` (all when omitted), taken or not, counts, absentees. */
export async function summarizeNight(
  scope: SchoolScope,
  night: string,
  buildingIds?: readonly string[],
): Promise<ApiRollcallBuildingSummary[]> {
  if (buildingIds && buildingIds.length === 0) return []
  const { rows: buildings } = await scope.tx.execute<{ id: string; name: string }>(sql`
    SELECT id, name FROM hostel_buildings
     WHERE active ${buildingIds ? sql`AND id = ANY(${uuidArray(buildingIds)})` : sql``}
     ORDER BY position, id`)
  const ids = buildings.map((b) => b.id)
  const roster = await rosterOn(scope, night, ids)
  const rollcalls = await rollcallsOn(scope, night, ids)
  const marks = await marksOf(
    scope,
    [...rollcalls.values()].map((r) => r.id),
  )
  const leave = await onLeaveOn(
    scope,
    roster.map((r) => r.studentId),
    night,
  )
  return buildings.map((b) => {
    const rollcall = rollcalls.get(b.id)
    const boarders = boardersOf(
      roster.filter((r) => r.buildingId === b.id),
      (rollcall && marks.get(rollcall.id)) ?? new Map(),
      leave,
    )
    return {
      buildingId: b.id,
      buildingName: b.name,
      status: rollcall?.status ?? 'not_taken',
      submittedAt: rollcall?.submittedAt ?? null,
      counts: countMarks(boarders),
      absentees: boarders
        .filter((x) => x.mark === 'absent')
        .map((x) => ({ studentId: x.studentId, name: x.name, roomNumber: x.roomNumber, bedLabel: x.bedLabel })),
    }
  })
}
