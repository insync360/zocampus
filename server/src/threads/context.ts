// What the messages, queries and PTM code needs to know about the school and its people (Prompt 23). Every function
// takes the caller's SchoolScope, so it reads only this school's rows (RLS) inside the request's transaction.
//
// Time: the demo school runs on the mock's fixed clock (shared/threads.ts DEMO_NOW: Thursday 10 September 2026, 1:10 PM
// IST), as its other screens do; every other school on the real clock. Messaging hours, new messages' times and the
// queries' ages all use businessNow.
import { sql } from 'drizzle-orm'
import { canMessageAt, DEMO_NOW, istParts, type PersonStaff, type PersonStudent } from '@shared/threads'
import { isDemoSchool } from '../attendance/teaching'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'

/** The school's "now" for business rules: the demo's fixed instant, or the real clock. */
export async function businessNow(scope: SchoolScope, clock: Clock): Promise<Date> {
  return (await isDemoSchool(scope)) ? new Date(DEMO_NOW) : clock.now()
}

/** Whether the school's holiday list closes this IST date. */
export async function isHoliday({ tx }: SchoolScope, date: string): Promise<boolean> {
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM holidays WHERE starts_on <= ${date}::date AND ends_on >= ${date}::date`)
  return (rows[0]?.n ?? 0) > 0
}

/** Messaging hours at `now` for this school: a school day (not Sunday, not a holiday), 9 AM to 5 PM IST. */
export async function messagingOpen(scope: SchoolScope, now: Date): Promise<boolean> {
  return canMessageAt(now, await isHoliday(scope, istParts(now).date))
}

export type StudentInfo = PersonStudent & { sectionId: string | null; classTeacherId: string | null }

/** Students with their section this year ("10-A") and its class teacher. */
export async function studentsById({ tx }: SchoolScope, ids: readonly string[]): Promise<Map<string, StudentInfo>> {
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<{
    id: string
    admission_no: string
    first_name: string
    last_name: string | null
    section_id: string | null
    label: string | null
    class_teacher_id: string | null
  }>(sql`
    SELECT s.id, s.admission_no, s.first_name, s.last_name, sec.id AS section_id,
           CASE WHEN sec.id IS NULL THEN NULL ELSE c.name || '-' || sec.name END AS label,
           sec.class_teacher_id
      FROM students s
      LEFT JOIN LATERAL (
        SELECT e.section_id FROM enrolments e
          JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
         WHERE e.student_id = s.id AND e.status = 'active'
         ORDER BY e.starts_on DESC LIMIT 1
      ) en ON TRUE
      LEFT JOIN sections sec ON sec.school_id = s.school_id AND sec.id = en.section_id
      LEFT JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
     WHERE s.id = ANY(${sql.param([...ids])}::uuid[])`)
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        admissionNo: r.admission_no,
        firstName: r.first_name,
        lastName: r.last_name ?? '',
        sectionLabel: r.label,
        sectionId: r.section_id,
        classTeacherId: r.class_teacher_id,
      },
    ]),
  )
}

export type StaffInfo = PersonStaff & { designation: string | null; active: boolean }

export async function staffById({ tx }: SchoolScope, ids: readonly string[]): Promise<Map<string, StaffInfo>> {
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<{
    id: string
    employee_id: string
    name: string
    designation: string | null
    status: string
  }>(sql`
    SELECT id, employee_id, name, designation, status FROM staff WHERE id = ANY(${sql.param([...ids])}::uuid[])`)
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        employeeId: r.employee_id,
        name: r.name,
        designation: r.designation,
        active: r.status !== 'left',
      },
    ]),
  )
}

/**
 * Whether `staffId` teaches the child this year: the class teacher of the child's section, or a subject teacher of it
 * (the timetable's subject teachers, Prompt 12). The people a parent may message, and book a PTM slot with.
 */
export async function teachesStudent({ tx }: SchoolScope, staffId: string, studentId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ ok: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM enrolments e
        JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
        JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
        JOIN staff st ON st.school_id = e.school_id AND st.id = ${staffId}::uuid AND st.status <> 'left'
       WHERE e.student_id = ${studentId}::uuid AND e.status = 'active'
         AND (sec.class_teacher_id = st.id OR EXISTS (
               SELECT 1 FROM subject_teachers t WHERE t.section_id = sec.id AND t.teacher_id = st.id))
    ) AS ok`)
  return rows[0]?.ok === true
}

/** The teachers of each child this year: the class teacher first, then the subject teachers. */
export async function teachersOf(
  { tx }: SchoolScope,
  studentIds: readonly string[],
): Promise<{ studentId: string; staffId: string; classTeacher: boolean }[]> {
  if (!studentIds.length) return []
  const { rows } = await tx.execute<{ student_id: string; staff_id: string; class_teacher: boolean }>(sql`
    SELECT DISTINCT e.student_id, x.staff_id, x.class_teacher
      FROM enrolments e
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
      JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
      CROSS JOIN LATERAL (
        SELECT sec.class_teacher_id AS staff_id, TRUE AS class_teacher WHERE sec.class_teacher_id IS NOT NULL
        UNION
        SELECT t.teacher_id, FALSE FROM subject_teachers t
         WHERE t.section_id = sec.id AND t.teacher_id IS DISTINCT FROM sec.class_teacher_id
      ) x
      JOIN staff st ON st.school_id = e.school_id AND st.id = x.staff_id AND st.status <> 'left'
     WHERE e.student_id = ANY(${sql.param([...studentIds])}::uuid[]) AND e.status = 'active'`)
  return rows.map((r) => ({ studentId: r.student_id, staffId: r.staff_id, classTeacher: r.class_teacher }))
}

/** The caller's guardian record for a child: a guardian of the child with the account's phone (null: none). */
export async function guardianFor(
  { tx }: SchoolScope,
  phone: string,
  studentId: string,
): Promise<{ id: string; name: string } | null> {
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`
    SELECT g.id, g.name FROM guardians g
      JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
     WHERE g.phone = ${phone} AND sg.student_id = ${studentId}::uuid
     ORDER BY sg.is_primary DESC, g.id LIMIT 1`)
  return rows[0] ?? null
}

/** The phones of a child's guardians (whose accounts a teacher's message notifies). */
export async function guardianPhonesOf({ tx }: SchoolScope, studentId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ phone: string }>(sql`
    SELECT DISTINCT g.phone FROM guardians g
      JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
     WHERE sg.student_id = ${studentId}::uuid`)
  return rows.map((r) => r.phone)
}

/** The language a guardian record keeps (for a push in their language). */
export async function guardianLanguages({ tx }: SchoolScope, phones: readonly string[]): Promise<Map<string, string>> {
  if (!phones.length) return new Map()
  const { rows } = await tx.execute<{ phone: string; language: string }>(sql`
    SELECT DISTINCT ON (phone) phone, language FROM guardians
     WHERE phone = ANY(${sql.param([...phones])}::text[]) ORDER BY phone, id`)
  return new Map(rows.map((r) => [r.phone, r.language]))
}
