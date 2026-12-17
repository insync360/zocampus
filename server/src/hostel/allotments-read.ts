// Hostel allotments, read (Hostel, Task 5): one allotment, a student's or a bed's history (newest first), and the
// current boarder of each bed for the bed map. Everything runs in the request's school transaction (RLS). A warden may
// read these: what is returned of the student is their name (and on the bed map their class), nothing else.
import { sql, type SQL } from 'drizzle-orm'
import type { AllotmentEndReason, AllotmentSource, ApiAllotment, ApiBedBoarder } from '@shared/hostel'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidArray } from '../people/common'
import { liveHostelFeeOn } from './charges'
import { stayFeeOf } from './stay-fee'

interface AllotmentRow extends Record<string, unknown> {
  id: string
  student_id: string
  student_name: string
  bed_id: string
  building_id: string
  building_name: string
  floor_name: string
  room_number: string
  bed_label: string
  from_date: string
  to_date: string | null
  end_reason: AllotmentEndReason | null
  source: AllotmentSource
  charged: boolean
  pending_paise: string | null
  pending_due_on: string | null
  pending_reason: string | null
  has_account: boolean
  live_hostel_fee: boolean
  charged_once: boolean
  live_own: boolean
}

/** The student's full name as the school writes it. */
export const studentNameSql = (alias: string): SQL =>
  sql.raw(`concat_ws(' ', ${alias}.first_name, nullif(btrim(${alias}.last_name), ''))`)

/** Who reads: a school-wide reader also gets each stay's hostel fee (`fee`); a warden does not. */
export interface ReadOpts {
  withFee: boolean
}

/**
 * Allotments with where they were, filtered by `where` (on a: hostel_allotments, bl: hostel_buildings), newest first:
 * by start, then the current one before one that ended the same day (a move), then by when it was written. The fee
 * facts read the student's account in the request's year (fa).
 */
async function select({ tx }: SchoolScope, where: SQL, opts: ReadOpts): Promise<ApiAllotment[]> {
  const { rows } = await tx.execute<AllotmentRow>(sql`
    SELECT a.id, a.student_id, ${studentNameSql('s')} AS student_name, a.bed_id, bl.id AS building_id,
           bl.name AS building_name, f.name AS floor_name, r.number AS room_number, b.label AS bed_label,
           a.from_date::text AS from_date, a.to_date::text AS to_date, a.end_reason, a.source, a.charged,
           a.pending_charge_paise::text AS pending_paise, a.pending_due_on::text AS pending_due_on, a.pending_reason,
           fa.id IS NOT NULL AS has_account, ${liveHostelFeeOn('fa')} AS live_hostel_fee,
           EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = a.school_id AND l.hostel_allotment_id = a.id
                      AND l.entry_type = 'extra_charge') AS charged_once,
           EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = a.school_id AND l.hostel_allotment_id = a.id
                      AND l.entry_type = 'extra_charge'
                      AND NOT EXISTS (SELECT 1 FROM ledger_entries x
                                       WHERE x.school_id = l.school_id AND x.reverses_entry_id = l.id)) AS live_own
      FROM hostel_allotments a
      LEFT JOIN fee_accounts fa ON fa.school_id = a.school_id AND fa.student_id = a.student_id
                               AND fa.academic_year_id = (SELECT app_year_id())
      JOIN students s ON s.school_id = a.school_id AND s.id = a.student_id
      JOIN hostel_beds b ON b.school_id = a.school_id AND b.id = a.bed_id
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      JOIN hostel_floors f ON f.school_id = r.school_id AND f.id = r.floor_id
      JOIN hostel_buildings bl ON bl.school_id = f.school_id AND bl.id = f.building_id
     WHERE ${where}
     ORDER BY a.from_date DESC, a.to_date DESC NULLS FIRST, a.created_at DESC, a.id DESC`)
  return rows.map((r) => ({
    id: r.id,
    studentId: r.student_id,
    studentName: r.student_name,
    bedId: r.bed_id,
    buildingId: r.building_id,
    buildingName: r.building_name,
    floorName: r.floor_name,
    roomNumber: r.room_number,
    bedLabel: r.bed_label,
    from: r.from_date,
    to: r.to_date,
    endReason: r.end_reason,
    source: r.source,
    charged: r.charged,
    ...(opts.withFee
      ? {
          fee: stayFeeOf({
            charged: r.charged,
            source: r.source,
            pendingPaise: r.pending_paise === null ? null : Number(r.pending_paise),
            pendingDueOn: r.pending_due_on,
            pendingReason: r.pending_reason,
            hasAccount: r.has_account,
            liveHostelFee: r.live_hostel_fee,
            chargedOnce: r.charged_once,
            liveOwn: r.live_own,
          }),
        }
      : {}),
  }))
}

/** One allotment (404 when it is not this school's), with its fee: its readers (the writes) are school-wide. */
export async function readAllotment(scope: SchoolScope, id: string): Promise<ApiAllotment> {
  const [row] = await select(scope, sql`a.id = ${id}`, { withFee: true })
  if (!row) throw new AppError('not_found', "That allotment doesn't exist.")
  return row
}

/**
 * A student's stays, newest first; only those in `buildingIds` when given (a warden's own buildings). 404 when the
 * student is not this school's.
 */
export async function allotmentsOfStudent(
  scope: SchoolScope,
  studentId: string,
  buildingIds?: readonly string[],
  opts: ReadOpts = { withFee: false },
): Promise<ApiAllotment[]> {
  const { rows } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM students WHERE id = ${studentId}`)
  if (!rows[0]) throw new AppError('not_found', "That student doesn't exist.")
  if (buildingIds && buildingIds.length === 0) return []
  return select(
    scope,
    buildingIds
      ? sql`a.student_id = ${studentId} AND bl.id = ANY(${uuidArray(buildingIds)})`
      : sql`a.student_id = ${studentId}`,
    opts,
  )
}

/** A bed's boarders, newest first. */
export function allotmentsOfBed(
  scope: SchoolScope,
  bedId: string,
  opts: ReadOpts = { withFee: false },
): Promise<ApiAllotment[]> {
  return select(scope, sql`a.bed_id = ${bedId}`, opts)
}

/** The building a bed is in, retired beds too (404 when the bed is not this school's). */
export async function buildingOfBed({ tx }: SchoolScope, bedId: string): Promise<string> {
  const { rows } = await tx.execute<{ building_id: string }>(sql`
    SELECT f.building_id
      FROM hostel_beds b
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      JOIN hostel_floors f ON f.school_id = r.school_id AND f.id = r.floor_id
     WHERE b.id = ${bedId}`)
  if (!rows[0]) throw new AppError('not_found', "That bed doesn't exist.")
  return rows[0].building_id
}

/** The current boarder of each of these beds that has one: name and class this year ("7-A", or "" with none). */
export async function currentBoarders(
  { tx }: SchoolScope,
  bedIds: readonly string[],
): Promise<Map<string, ApiBedBoarder>> {
  if (bedIds.length === 0) return new Map()
  const { rows } = await tx.execute<{
    id: string
    bed_id: string
    student_id: string
    name: string
    class_label: string
  }>(
    sql`
    SELECT a.id, a.bed_id, a.student_id, ${studentNameSql('s')} AS name, coalesce(cl.label, '') AS class_label
      FROM hostel_allotments a
      JOIN students s ON s.school_id = a.school_id AND s.id = a.student_id
      LEFT JOIN LATERAL (
        SELECT c.name || '-' || sec.name AS label
          FROM enrolments e
          JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.is_current
          JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
          JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
         WHERE e.school_id = a.school_id AND e.student_id = a.student_id AND e.status = 'active'
         ORDER BY e.starts_on DESC
         LIMIT 1) cl ON true
     WHERE a.to_date IS NULL AND a.bed_id = ANY(${uuidArray(bedIds)})`,
  )
  return new Map(
    rows.map((r) => [
      r.bed_id,
      { allotmentId: r.id, studentId: r.student_id, name: r.name, classLabel: r.class_label },
    ]),
  )
}
