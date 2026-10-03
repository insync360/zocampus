// Attendance registers, read side (Prompt 13; PRD ATT-1, ATT-2). Repositories take a SchoolScope (withSchool), so RLS
// limits every statement to the session's school; the routes decide who may see which register.
//
// A list is one statement whatever the page size (each row's counts come from a lateral aggregate), plus its total.
// One register is three statements: the register with its counts, its marks, its corrections.
import { sql, type SQL } from 'drizzle-orm'
import {
  prefillRegister,
  type ApiAttendanceActor,
  type ApiCorrection,
  type ApiOpenRegister,
  type ApiRegister,
  type ApiRegisterMark,
  type ApiRegisterSection,
  type ApiRegisterStudent,
  type ApiRegisterSummary,
  type MarkChange,
  type MarkStatus,
} from '@shared/attendance'
import type { Page } from '@shared/people'
import type { SchoolScope } from '../db/school-scope'
import { uuidArray } from '../people/common'
import { approvedLeave, type ApprovedLeaveSource } from './leave'

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

/** An instant as an IST clock time, "08:55". */
export function istTime(instant: Date | string): string {
  const ms = (instant instanceof Date ? instant : new Date(instant)).getTime()
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(11, 16)
}

export interface RegisterSectionInfo extends ApiRegisterSection {
  /** The section's academic year: a register's date must fall inside it. */
  yearStartsOn: string
  yearEndsOn: string
}

/** A section of this school with its year, or null. */
export async function registerSection({ tx }: SchoolScope, sectionId: string): Promise<RegisterSectionInfo | null> {
  const { rows } = await tx.execute<{
    id: string
    class_name: string
    section_name: string
    starts_on: string
    ends_on: string
  }>(sql`SELECT s.id, cl.name AS class_name, s.name AS section_name, y.starts_on::text AS starts_on,
                y.ends_on::text AS ends_on
           FROM sections s
           JOIN classes cl ON cl.school_id = s.school_id AND cl.id = s.class_id
           JOIN academic_years y ON y.school_id = s.school_id AND y.id = s.academic_year_id
          WHERE s.id = ${sectionId}`)
  const row = rows[0]
  if (!row) return null
  return {
    id: row.id,
    className: row.class_name,
    sectionName: row.section_name,
    label: `${row.class_name}-${row.section_name}`,
    yearStartsOn: row.starts_on,
    yearEndsOn: row.ends_on,
  }
}

export function sectionOf(info: RegisterSectionInfo): ApiRegisterSection {
  return { id: info.id, className: info.className, sectionName: info.sectionName, label: info.label }
}

interface StudentRow extends Record<string, unknown> {
  id: string
  admission_no: string
  first_name: string
  last_name: string | null
  roll_no: number | null
}

const toStudent = (r: StudentRow): ApiRegisterStudent => ({
  id: r.id,
  admissionNo: r.admission_no,
  firstName: r.first_name,
  lastName: r.last_name,
  rollNo: r.roll_no,
})

/**
 * The section's students on a date, in roll order: enrolled in the section from on or before that day, and not moved
 * out before it (an enrolment closed on the day of a move belongs to the new section from that day).
 */
export async function rosterOn({ tx }: SchoolScope, sectionId: string, date: string): Promise<ApiRegisterStudent[]> {
  const { rows } = await tx.execute<StudentRow>(sql`
    SELECT st.id, st.admission_no, st.first_name, st.last_name, e.roll_no
      FROM enrolments e
      JOIN students st ON st.school_id = e.school_id AND st.id = e.student_id
     WHERE e.section_id = ${sectionId} AND e.starts_on <= ${date} AND (e.ends_on IS NULL OR e.ends_on > ${date})
     ORDER BY e.roll_no NULLS LAST, st.first_name, st.id`)
  return rows.map(toStudent)
}

/** Students by id (a submitted register's students who have since left its roster). */
async function studentsByIds({ tx }: SchoolScope, ids: readonly string[]): Promise<ApiRegisterStudent[]> {
  if (!ids.length) return []
  const { rows } = await tx.execute<StudentRow>(sql`
    SELECT st.id, st.admission_no, st.first_name, st.last_name, NULL::smallint AS roll_no
      FROM students st WHERE st.id = ANY(${uuidArray(ids)}) ORDER BY st.first_name, st.id`)
  return rows.map(toStudent)
}

interface RegisterRow extends Record<string, unknown> {
  id: string
  section_id: string
  class_name: string
  section_name: string
  register_date: string
  period: number | null
  submitted_at: Date | string
  submitted_by: string | null
  submitted_by_staff_id: string | null
  submitted_by_name: string
  employee_id: string | null
  submission_key: string | null
  total: number
  present: number
  late: number
  halfday: number
  absent: number
  leave: number
  corrections: number
}

const FROM_REGISTERS = sql`
  FROM attendance_registers r
  JOIN sections s ON s.school_id = r.school_id AND s.id = r.section_id
  JOIN classes cl ON cl.school_id = s.school_id AND cl.id = s.class_id
  LEFT JOIN staff st ON st.school_id = r.school_id AND st.id = r.submitted_by_staff_id
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE m.status IN ('present', 'late', 'halfday'))::int AS present,
           count(*) FILTER (WHERE m.status = 'late')::int AS late,
           count(*) FILTER (WHERE m.status = 'halfday')::int AS halfday,
           count(*) FILTER (WHERE m.status = 'absent')::int AS absent,
           count(*) FILTER (WHERE m.status = 'leave')::int AS leave
      FROM attendance_marks m WHERE m.school_id = r.school_id AND m.register_id = r.id
  ) c ON true
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS corrections
      FROM attendance_corrections k WHERE k.school_id = r.school_id AND k.register_id = r.id
  ) k ON true`

const SELECT_REGISTER = sql`SELECT r.id, r.section_id, cl.name AS class_name, s.name AS section_name,
    r.register_date::text AS register_date, r.period, r.submitted_at, r.submitted_by, r.submitted_by_staff_id,
    r.submitted_by_name, st.employee_id, r.submission_key, c.total, c.present, c.late, c.halfday, c.absent, c.leave,
    k.corrections`

/** A register as the routes need it to check scope: its section and who submitted it. */
export interface RegisterRef {
  id: string
  sectionId: string
  date: string
  period: number | null
  submittedBy: string | null
  submittedByStaffId: string | null
  submissionKey: string | null
}

function toSummary(r: RegisterRow): ApiRegisterSummary {
  return {
    id: r.id,
    section: {
      id: r.section_id,
      className: r.class_name,
      sectionName: r.section_name,
      label: `${r.class_name}-${r.section_name}`,
    },
    date: r.register_date,
    period: r.period,
    submittedAt: new Date(r.submitted_at).toISOString(),
    markedAt: istTime(r.submitted_at),
    markedBy: { staffId: r.submitted_by_staff_id, employeeId: r.employee_id, name: r.submitted_by_name },
    counts: {
      total: r.total,
      present: r.present,
      late: r.late,
      halfday: r.halfday,
      absent: r.absent,
      leave: r.leave,
    },
    corrections: r.corrections,
  }
}

const toRef = (r: RegisterRow): RegisterRef => ({
  id: r.id,
  sectionId: r.section_id,
  date: r.register_date,
  period: r.period,
  submittedBy: r.submitted_by,
  submittedByStaffId: r.submitted_by_staff_id,
  submissionKey: r.submission_key,
})

/** The register's id at a section, date and period (null: the morning register), if one was submitted. */
export async function registerAt(
  { tx }: SchoolScope,
  sectionId: string,
  date: string,
  period: number | null,
): Promise<RegisterRef | null> {
  const { rows } = await tx.execute<RegisterRow>(
    sql`${SELECT_REGISTER} ${FROM_REGISTERS}
         WHERE r.section_id = ${sectionId} AND r.register_date = ${date}
           AND r.period IS NOT DISTINCT FROM ${period}::smallint`,
  )
  return rows[0] ? toRef(rows[0]) : null
}

export async function registerRef({ tx }: SchoolScope, id: string): Promise<RegisterRef | null> {
  const { rows } = await tx.execute<RegisterRow>(sql`${SELECT_REGISTER} ${FROM_REGISTERS} WHERE r.id = ${id}`)
  return rows[0] ? toRef(rows[0]) : null
}

interface CorrectionRow extends Record<string, unknown> {
  id: string
  register_id: string
  reason: string
  changes: MarkChange[]
  corrected_at: Date | string
  corrected_by_staff_id: string | null
  corrected_by_name: string
  employee_id: string | null
}

async function marksOf({ tx }: SchoolScope, registerId: string): Promise<ApiRegisterMark[]> {
  const { rows } = await tx.execute<{ student_id: string; status: MarkStatus }>(
    sql`SELECT student_id, status FROM attendance_marks WHERE register_id = ${registerId} ORDER BY student_id`,
  )
  return rows.map((m) => ({ studentId: m.student_id, status: m.status }))
}

async function correctionsOf({ tx }: SchoolScope, registerId: string): Promise<ApiCorrection[]> {
  const { rows } = await tx.execute<CorrectionRow>(sql`
    SELECT k.id, k.register_id, k.reason, k.changes, k.corrected_at, k.corrected_by_staff_id, k.corrected_by_name,
           st.employee_id
      FROM attendance_corrections k
      LEFT JOIN staff st ON st.school_id = k.school_id AND st.id = k.corrected_by_staff_id
     WHERE k.register_id = ${registerId}
     ORDER BY k.corrected_at, k.id`)
  return rows.map((k) => {
    const by: ApiAttendanceActor = {
      staffId: k.corrected_by_staff_id,
      employeeId: k.employee_id,
      name: k.corrected_by_name,
    }
    return {
      id: k.id,
      registerId: k.register_id,
      at: new Date(k.corrected_at).toISOString(),
      atTime: istTime(k.corrected_at),
      by,
      reason: k.reason,
      changes: k.changes,
    }
  })
}

/** Every morning register of the school on a date (the console's Today, Prompt 14), as summaries. */
export async function morningRegistersOn({ tx }: SchoolScope, date: string): Promise<ApiRegisterSummary[]> {
  const { rows } = await tx.execute<RegisterRow>(
    sql`${SELECT_REGISTER} ${FROM_REGISTERS} WHERE r.register_date = ${date}::date AND r.period IS NULL`,
  )
  return rows.map(toSummary)
}

/** One register with its marks and corrections, or null. */
export async function getRegister(scope: SchoolScope, id: string): Promise<ApiRegister | null> {
  const { rows } = await scope.tx.execute<RegisterRow>(sql`${SELECT_REGISTER} ${FROM_REGISTERS} WHERE r.id = ${id}`)
  const row = rows[0]
  if (!row) return null
  // One after the other: a transaction is one connection, which runs one statement at a time.
  const marks = await marksOf(scope, id)
  const correctionList = await correctionsOf(scope, id)
  return { ...toSummary(row), marks, correctionList }
}

/** What a list may show: the whole school, or some sections plus the registers a staff member submitted. */
export type RegisterFilter =
  | { all: true }
  | { sectionIds: readonly string[]; staffId: string | null; taughtSectionIds?: readonly string[] }
  | { none: true }

function filterCondition(filter: RegisterFilter): SQL {
  if ('all' in filter) return sql`true`
  if ('none' in filter) return sql`false`
  const bySection = filter.sectionIds.length ? sql`r.section_id = ANY(${uuidArray(filter.sectionIds)})` : sql`false`
  const byStaff = filter.staffId ? sql`r.submitted_by_staff_id = ${filter.staffId}` : sql`false`
  // Periods she covered (someone else may have marked them).
  const covered = filter.staffId
    ? sql`EXISTS (SELECT 1 FROM substitutions x WHERE x.substitute_id = ${filter.staffId}
              AND x.section_id = r.section_id AND x.on_date = r.register_date AND x.period = r.period)`
    : sql`false`
  const taught = filter.taughtSectionIds?.length
    ? sql`(r.period IS NOT NULL AND r.section_id = ANY(${uuidArray(filter.taughtSectionIds)}))`
    : sql`false`
  return sql`(${bySection} OR ${byStaff} OR ${taught} OR ${covered})`
}

export interface RegisterListOptions {
  from: string
  to: string
  sectionId?: string
  filter: RegisterFilter
  page: number
  limit: number
}

/** Registers between two dates, newest first (then class order, then the latest period first). */
export async function listRegisters(
  scope: SchoolScope,
  options: RegisterListOptions,
): Promise<Page<ApiRegisterSummary>> {
  const where: SQL[] = [filterCondition(options.filter), sql`r.register_date BETWEEN ${options.from} AND ${options.to}`]
  if (options.sectionId) where.push(sql`r.section_id = ${options.sectionId}`)
  const condition = sql.join(where, sql` AND `)
  const { rows: totals } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM attendance_registers r WHERE ${condition}`,
  )
  const { rows } = await scope.tx.execute<RegisterRow>(sql`${SELECT_REGISTER} ${FROM_REGISTERS} WHERE ${condition}
     ORDER BY r.register_date DESC, cl.sort_order, cl.name, s.name, r.period DESC NULLS LAST, r.id
     LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`)
  return { items: rows.map(toSummary), total: totals[0]?.n ?? 0, page: options.page, limit: options.limit }
}

/**
 * Opening a register (ATT-2): the roster on that date, the register if it was submitted, the morning register's marks
 * (for a period register), approved leave, and where each student starts.
 */
export async function openRegister(
  scope: SchoolScope,
  section: RegisterSectionInfo,
  date: string,
  period: number | null,
  leaveSource: ApprovedLeaveSource = approvedLeave,
  /** Include the morning register's marks (and carry them into the pre-fill): only for someone who may mark it. */
  withMorning = true,
): Promise<ApiOpenRegister> {
  const current = await registerAt(scope, section.id, date, period)
  const morningRef = period === null || !withMorning ? null : await registerAt(scope, section.id, date, null)
  const enrolled = await rosterOn(scope, section.id, date)
  const register = current ? await getRegister(scope, current.id) : null
  const morningMarks = morningRef ? await marksOf(scope, morningRef.id) : null
  // A submitted register shows everyone it marked, including anyone who has since moved out of the section.
  const onRoster = new Set(enrolled.map((s) => s.id))
  const departed = (register?.marks ?? []).map((m) => m.studentId).filter((id) => !onRoster.has(id))
  const roster = [...enrolled, ...(await studentsByIds(scope, departed))]
  const rosterIds = roster.map((s) => s.id)
  const leave = await leaveSource(scope, rosterIds, date)
  const prefill = prefillRegister({
    roster: rosterIds,
    period,
    existing: new Map((register?.marks ?? []).map((m) => [m.studentId, m.status])),
    leave: new Set(leave.map((l) => l.studentId)),
    morning: new Map((morningMarks ?? []).map((m) => [m.studentId, m.status])),
  })
  return {
    section: sectionOf(section),
    date,
    period,
    roster,
    register,
    morning: morningRef && morningMarks ? { id: morningRef.id, marks: morningMarks } : null,
    leave,
    prefill,
  }
}
