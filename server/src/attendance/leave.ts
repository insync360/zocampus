// Student leave (Prompt 14; PRD ATT-5): a parent applies for a child's leave, the class teacher approves or declines
// it. Approved leave is what a register's pre-fill reads (ATT-2, Prompt 13's seam: `approvedLeave` below) and what the
// parent's calendar shows over an absence. Repositories take a SchoolScope (withSchool); the routes decide who may see
// or decide which request.
import { sql, type SQL } from 'drizzle-orm'
import type { ApiRegisterLeave } from '@shared/attendance'
import type { ApiLeaveRequest, ApplyLeaveBody, LeaveStatus } from '@shared/attendance-office'
import type { Page } from '@shared/people'
import { studentLeaveRequests } from '../db/attendance-office-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries, uuidArray } from '../people/common'

/** Approved leave covering `date` for any of `studentIds` (API ids). */
export type ApprovedLeaveSource = (
  scope: SchoolScope,
  studentIds: readonly string[],
  date: string,
) => Promise<ApiRegisterLeave[]>

/** The school's approved leave requests covering the date (the latest request first, one per student). */
export const approvedLeave: ApprovedLeaveSource = async ({ tx }, studentIds, date) => {
  if (!studentIds.length) return []
  const { rows } = await tx.execute<{ student_id: string; reason: string; note: string | null }>(sql`
    SELECT DISTINCT ON (student_id) student_id, reason, note
      FROM student_leave_requests
     WHERE status = 'approved' AND student_id = ANY(${uuidArray(studentIds)})
       AND from_date <= ${date}::date AND to_date >= ${date}::date
     ORDER BY student_id, applied_at DESC, id`)
  return rows.map((r) => ({ studentId: r.student_id, reason: r.reason, note: r.note }))
}

interface LeaveRow extends Record<string, unknown> {
  id: string
  student_id: string
  admission_no: string
  first_name: string
  last_name: string | null
  roll_no: number | null
  section_id: string | null
  from_date: string
  to_date: string
  reason: string
  note: string | null
  status: LeaveStatus
  applied_at: Date | string
  applied_by_guardian_id: string | null
  applied_by_name: string
  decided_at: Date | string | null
  decided_by_staff_id: string | null
  decided_by_name: string | null
  decided_employee_id: string | null
}

// The student's enrolment this year (their section for the teacher's scope).
const SELECT_LEAVE = sql`
  SELECT l.id, l.student_id, st.admission_no, st.first_name, st.last_name, e.roll_no, e.section_id,
         l.from_date::text AS from_date, l.to_date::text AS to_date, l.reason, l.note, l.status, l.applied_at,
         l.applied_by_guardian_id, l.applied_by_name, l.decided_at, l.decided_by_staff_id, l.decided_by_name,
         ds.employee_id AS decided_employee_id
    FROM student_leave_requests l
    JOIN students st ON st.school_id = l.school_id AND st.id = l.student_id
    LEFT JOIN LATERAL (
      SELECT en.section_id, en.roll_no FROM enrolments en
        JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id AND y.id = (SELECT app_year_id())
       WHERE en.school_id = l.school_id AND en.student_id = l.student_id AND en.status = 'active'
       ORDER BY en.starts_on DESC LIMIT 1
    ) e ON true
    LEFT JOIN staff ds ON ds.school_id = l.school_id AND ds.id = l.decided_by_staff_id`

function toLeave(r: LeaveRow): ApiLeaveRequest {
  return {
    id: r.id,
    student: {
      id: r.student_id,
      admissionNo: r.admission_no,
      firstName: r.first_name,
      lastName: r.last_name,
      rollNo: r.roll_no,
      sectionId: r.section_id,
    },
    from: r.from_date,
    to: r.to_date,
    reason: r.reason,
    note: r.note,
    status: r.status,
    appliedAt: new Date(r.applied_at).toISOString(),
    appliedOn: istDateOf(new Date(r.applied_at)),
    appliedBy: { guardianId: r.applied_by_guardian_id, name: r.applied_by_name },
    decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    decidedBy: r.decided_by_name
      ? { staffId: r.decided_by_staff_id, employeeId: r.decided_employee_id, name: r.decided_by_name }
      : null,
  }
}

export async function getLeave({ tx }: SchoolScope, id: string): Promise<ApiLeaveRequest | null> {
  const { rows } = await tx.execute<LeaveRow>(sql`${SELECT_LEAVE} WHERE l.id = ${id}`)
  return rows[0] ? toLeave(rows[0]) : null
}

/** What a list may show: the whole school, students in some sections, or some children. */
export type LeaveFilter = { all: true } | { sectionIds: readonly string[] } | { studentIds: readonly string[] }

function leaveFilter(filter: LeaveFilter): SQL {
  if ('all' in filter) return sql`true`
  if ('sectionIds' in filter) {
    return filter.sectionIds.length ? sql`e.section_id = ANY(${uuidArray(filter.sectionIds)})` : sql`false`
  }
  return filter.studentIds.length ? sql`l.student_id = ANY(${uuidArray(filter.studentIds)})` : sql`false`
}

export interface LeaveListOptions {
  filter: LeaveFilter
  studentId?: string
  status?: LeaveStatus
  /** Requests overlapping this range. */
  overlapping?: { from: string; to: string }
  page: number
  limit: number
}

/** Requests newest first (by the day they start, then when they were made). */
export async function listLeave(scope: SchoolScope, options: LeaveListOptions): Promise<Page<ApiLeaveRequest>> {
  const where: SQL[] = [leaveFilter(options.filter)]
  if (options.studentId) where.push(sql`l.student_id = ${options.studentId}`)
  if (options.status) where.push(sql`l.status = ${options.status}`)
  if (options.overlapping) {
    where.push(sql`l.from_date <= ${options.overlapping.to}::date AND l.to_date >= ${options.overlapping.from}::date`)
  }
  const condition = sql.join(where, sql` AND `)
  const { rows: totals } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM (${SELECT_LEAVE} WHERE ${condition}) x`,
  )
  const { rows } = await scope.tx.execute<LeaveRow>(sql`${SELECT_LEAVE} WHERE ${condition}
     ORDER BY l.from_date DESC, l.applied_at DESC, l.id
     LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`)
  return { items: rows.map(toLeave), total: totals[0]?.n ?? 0, page: options.page, limit: options.limit }
}

/** A student for a leave request: their section this year (scope), or null when there's no such student. */
export async function leaveStudent(
  { tx }: SchoolScope,
  studentId: string,
): Promise<{ id: string; sectionId: string | null } | null> {
  const { rows } = await tx.execute<{ id: string; section_id: string | null }>(sql`
    SELECT st.id, e.section_id FROM students st
      LEFT JOIN LATERAL (
        SELECT en.section_id FROM enrolments en
          JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id AND y.id = (SELECT app_year_id())
         WHERE en.school_id = st.school_id AND en.student_id = st.id AND en.status = 'active'
         ORDER BY en.starts_on DESC LIMIT 1
      ) e ON true
     WHERE st.id = ${studentId}`)
  return rows[0] ? { id: rows[0].id, sectionId: rows[0].section_id } : null
}

/** Who applies: their guardian record for this student (a parent signs in by phone), and the name to show. */
export async function applicantFor(
  { tx }: SchoolScope,
  studentId: string,
  phone: string | null,
): Promise<{ guardianId: string | null; name: string } | null> {
  if (!phone) return null
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`
    SELECT g.id, g.name FROM guardians g
      JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
     WHERE sg.student_id = ${studentId} AND g.phone = ${phone}
     ORDER BY sg.is_primary DESC, g.id LIMIT 1`)
  return rows[0] ? { guardianId: rows[0].id, name: rows[0].name } : null
}

/**
 * Records a parent's request (pending). A request overlapping one of the child's pending or approved requests is
 * refused (409), so a day is never asked for twice; serialised per student, so two at once can't both pass.
 */
export async function applyLeave(
  scope: SchoolScope,
  clock: Clock,
  input: ApplyLeaveBody,
  applicant: { userId: string; guardianId: string | null; name: string },
): Promise<ApiLeaveRequest> {
  await lockSeries(scope, `student-leave:${input.studentId}`)
  const { rows } = await scope.tx.execute<{ id: string; from_date: string; to_date: string; status: string }>(sql`
    SELECT id, from_date::text AS from_date, to_date::text AS to_date, status FROM student_leave_requests
     WHERE student_id = ${input.studentId} AND status IN ('pending', 'approved')
       AND from_date <= ${input.to}::date AND to_date >= ${input.from}::date
     ORDER BY from_date LIMIT 1`)
  const clash = rows[0]
  if (clash) {
    throw new AppError('conflict', 'There is already a leave request for those days.', {
      details: { reason: 'overlapping_request', requestId: clash.id, status: clash.status },
    })
  }
  const id = uuidv7(clock.now().getTime())
  await scope.tx.insert(studentLeaveRequests).values({
    id,
    schoolId: scope.schoolId,
    studentId: input.studentId,
    fromDate: input.from,
    toDate: input.to,
    reason: input.reason,
    note: input.note?.trim() || null,
    status: 'pending',
    appliedBy: applicant.userId,
    appliedByGuardianId: applicant.guardianId,
    appliedByName: applicant.name,
    appliedAt: clock.now(),
  })
  return (await getLeave(scope, id))!
}

/**
 * The class teacher's decision on a pending request (approved or declined). A request decided already is refused
 * (409): a decision is made once. Serialised per request.
 */
export async function decideLeave(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  decision: 'approved' | 'declined',
  actor: { userId: string; staffId: string | null; name: string },
): Promise<{ before: ApiLeaveRequest; after: ApiLeaveRequest }> {
  await lockSeries(scope, `student-leave-request:${id}`)
  const before = await getLeave(scope, id)
  if (!before) throw new AppError('not_found', 'No such leave request.')
  if (before.status !== 'pending') {
    throw new AppError('conflict', 'This request was already decided.', {
      details: { reason: 'already_decided', status: before.status, decidedBy: before.decidedBy?.name ?? null },
    })
  }
  await scope.tx.execute(sql`
    UPDATE student_leave_requests
       SET status = ${decision}, decided_by = ${actor.userId}, decided_by_staff_id = ${actor.staffId},
           decided_by_name = ${actor.name}, decided_at = ${clock.now()}
     WHERE id = ${id} AND status = 'pending'`)
  return { before, after: (await getLeave(scope, id))! }
}
