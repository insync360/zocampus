// The daily view (Prompt 14; PRD ATT-5): a student's day is the latest register of that day, the highest period's,
// else the morning register's (latestOfDay in shared/attendance-office.ts, which the app uses on its side too). Here
// the database applies the same rule with DISTINCT ON, ordering by period with the morning register (NULL) last.
//
// Each read is a fixed number of statements whatever the range.
import { sql } from 'drizzle-orm'
import type { ApiRegisterStudent, MarkStatus } from '@shared/attendance'
import type { ApiAbsentee, ApiSectionMonth, ApiStudentDay } from '@shared/attendance-office'
import type { SchoolScope } from '../db/school-scope'
import { uuidArray } from '../people/common'
import { listLeave } from './leave'
import { istTime, sectionOf, type RegisterSectionInfo } from './registers'

interface DayRow extends Record<string, unknown> {
  student_id: string
  register_date: string
  period: number | null
  status: MarkStatus
  submitted_at: Date | string
  submitted_by_staff_id: string | null
  submitted_by_name: string
  employee_id: string | null
}

/** The latest register's mark per student per day, for some students between two dates (optionally one section's). */
async function latestMarks(
  { tx }: SchoolScope,
  studentIds: readonly string[],
  from: string,
  to: string,
  sectionId?: string,
): Promise<DayRow[]> {
  if (!studentIds.length) return []
  const inSection = sectionId ? sql`AND r.section_id = ${sectionId}` : sql``
  const { rows } = await tx.execute<DayRow>(sql`
    SELECT DISTINCT ON (m.student_id, r.register_date)
           m.student_id, r.register_date::text AS register_date, r.period, m.status, r.submitted_at,
           r.submitted_by_staff_id, r.submitted_by_name, st.employee_id
      FROM attendance_marks m
      JOIN attendance_registers r ON r.school_id = m.school_id AND r.id = m.register_id
      LEFT JOIN staff st ON st.school_id = r.school_id AND st.id = r.submitted_by_staff_id
     WHERE m.student_id = ANY(${uuidArray(studentIds)})
       AND r.register_date BETWEEN ${from}::date AND ${to}::date ${inSection}
     ORDER BY m.student_id, r.register_date, r.period DESC NULLS LAST`)
  return rows
}

/** A student by id (any status), or null. */
export async function dayStudent({ tx }: SchoolScope, studentId: string): Promise<ApiRegisterStudent | null> {
  const { rows } = await tx.execute<{
    id: string
    admission_no: string
    first_name: string
    last_name: string | null
    roll_no: number | null
  }>(sql`
    SELECT st.id, st.admission_no, st.first_name, st.last_name, e.roll_no
      FROM students st
      LEFT JOIN LATERAL (
        SELECT en.roll_no FROM enrolments en
          JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id AND y.id = (SELECT app_year_id())
         WHERE en.school_id = st.school_id AND en.student_id = st.id
         ORDER BY en.starts_on DESC LIMIT 1
      ) e ON true
     WHERE st.id = ${studentId}`)
  const r = rows[0]
  return r
    ? { id: r.id, admissionNo: r.admission_no, firstName: r.first_name, lastName: r.last_name, rollNo: r.roll_no }
    : null
}

/** One student's days between two dates, oldest first (the parent's calendar, percentages and Home tile). */
export async function studentDays(
  scope: SchoolScope,
  studentId: string,
  from: string,
  to: string,
): Promise<ApiStudentDay[]> {
  const rows = await latestMarks(scope, [studentId], from, to)
  return rows.map((r) => ({
    date: r.register_date,
    period: r.period,
    status: r.status,
    markedAt: istTime(r.submitted_at),
    markedBy: { staffId: r.submitted_by_staff_id, employeeId: r.employee_id, name: r.submitted_by_name },
  }))
}

/** The last day of a month ("2026-09" → "2026-09-30"). */
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10)
}

/**
 * The monthly register (ATT-4): everyone on the section's roster at any time in the month (roll order), their day in
 * this section's registers, and approved leave overlapping the month.
 */
export async function sectionMonth(
  scope: SchoolScope,
  section: RegisterSectionInfo,
  month: string,
): Promise<ApiSectionMonth> {
  const from = `${month}-01`
  const to = monthEnd(month)
  const { rows: roster } = await scope.tx.execute<{
    id: string
    admission_no: string
    first_name: string
    last_name: string | null
    roll_no: number | null
  }>(sql`
    SELECT DISTINCT ON (st.id) st.id, st.admission_no, st.first_name, st.last_name, e.roll_no
      FROM enrolments e
      JOIN students st ON st.school_id = e.school_id AND st.id = e.student_id
     WHERE e.section_id = ${section.id} AND e.starts_on <= ${to}::date AND (e.ends_on IS NULL OR e.ends_on > ${from}::date)
     ORDER BY st.id, e.starts_on DESC`)
  const students: ApiRegisterStudent[] = roster
    .map((r) => ({
      id: r.id,
      admissionNo: r.admission_no,
      firstName: r.first_name,
      lastName: r.last_name,
      rollNo: r.roll_no,
    }))
    .sort((a, b) => (a.rollNo ?? 9_999) - (b.rollNo ?? 9_999) || a.firstName.localeCompare(b.firstName))
  const ids = students.map((s) => s.id)
  const marks = await latestMarks(scope, ids, from, to, section.id)
  const leave = ids.length
    ? await listLeave(scope, {
        filter: { studentIds: ids },
        status: 'approved',
        overlapping: { from, to },
        page: 1,
        limit: 1_000,
      })
    : { items: [] }
  return {
    section: sectionOf(section),
    month,
    roster: students,
    days: marks.map((r) => ({ studentId: r.student_id, date: r.register_date, period: r.period, status: r.status })),
    leave: leave.items,
  }
}

/** Students absent on a date in the daily view (their latest register that day), in class, section and roll order. */
export async function absenteesOn({ tx }: SchoolScope, date: string): Promise<ApiAbsentee[]> {
  const { rows } = await tx.execute<{
    student_id: string
    admission_no: string
    first_name: string
    last_name: string | null
    roll_no: number | null
    section_id: string
    period: number | null
  }>(sql`
    SELECT d.student_id, st.admission_no, st.first_name, st.last_name, e.roll_no, d.section_id, d.period
      FROM (
        SELECT DISTINCT ON (m.student_id) m.student_id, m.status, r.section_id, r.period
          FROM attendance_marks m
          JOIN attendance_registers r ON r.school_id = m.school_id AND r.id = m.register_id
         WHERE r.register_date = ${date}::date
         ORDER BY m.student_id, r.period DESC NULLS LAST
      ) d
      JOIN students st ON st.id = d.student_id
      JOIN sections s ON s.id = d.section_id
      JOIN classes cl ON cl.school_id = s.school_id AND cl.id = s.class_id
      LEFT JOIN enrolments e ON e.student_id = d.student_id AND e.section_id = d.section_id
           AND e.starts_on <= ${date}::date AND (e.ends_on IS NULL OR e.ends_on > ${date}::date)
     WHERE d.status = 'absent'
     ORDER BY cl.sort_order, cl.name, s.name, e.roll_no NULLS LAST, st.first_name, st.id`)
  return rows.map((r) => ({
    student: {
      id: r.student_id,
      admissionNo: r.admission_no,
      firstName: r.first_name,
      lastName: r.last_name,
      rollNo: r.roll_no,
    },
    sectionId: r.section_id,
    period: r.period,
  }))
}
