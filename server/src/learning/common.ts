// What homework and the syllabus share (Prompt 24; COM-8): the school's day, the records a response names (refs), and
// who teaches a class-subject.
import { sql } from 'drizzle-orm'
import { DEMO_SCHOOL_NOW_TIME, DEMO_SCHOOL_TODAY, weekStartOf, type LearningRefs } from '@shared/learning'
import { isDemoSchool } from '../attendance/teaching'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'

export interface SchoolDay {
  /** The school's day: the IST date, or the demo school's fixed day (its data was seeded from the mock around it). */
  today: string
  weekStart: string
  demo: boolean
}

export async function schoolDay(scope: SchoolScope, clock: Clock): Promise<SchoolDay> {
  const demo = await isDemoSchool(scope)
  const today = demo ? DEMO_SCHOOL_TODAY : clock.todayIST()
  return { today, weekStart: weekStartOf(today), demo }
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000

/** "2026-09-09T16:10" (IST) for an instant. */
export function istLocal(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16)
}

/**
 * When new homework counts as posted. A real school: now. The demo school: its fixed day at the time of day now (IST),
 * never earlier than its fixed clock (1:10 PM), so a new post sorts first there as it did in the mock.
 */
export function postedAtFor(day: SchoolDay, now: Date): Date {
  if (!day.demo) return now
  const time = istLocal(now).slice(11, 16)
  const at =
    time > DEMO_SCHOOL_NOW_TIME
      ? `${time}:${String(now.getUTCSeconds()).padStart(2, '0')}`
      : `${DEMO_SCHOOL_NOW_TIME}:00`
  return new Date(`${day.today}T${at}+05:30`)
}

/** The sections, subjects and teachers these ids name (for the app's id bridge). */
export async function learningRefs(
  { tx }: SchoolScope,
  ids: { sectionIds: Iterable<string>; subjectIds: Iterable<string>; teacherIds: Iterable<string> },
): Promise<LearningRefs> {
  const sectionIds = [...new Set(ids.sectionIds)]
  const subjectIds = [...new Set(ids.subjectIds)]
  const teacherIds = [...new Set(ids.teacherIds)]
  // One after the other: a transaction is one connection.
  const sections = sectionIds.length
    ? await tx.execute<{ id: string; class_name: string; section_name: string }>(sql`
        SELECT sec.id, cl.name AS class_name, sec.name AS section_name
          FROM sections sec JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
         WHERE sec.id = ANY(${sql.param(sectionIds)}::uuid[])
         ORDER BY sec.id`)
    : { rows: [] }
  const subjects = subjectIds.length
    ? await tx.execute<{ id: string; code: string; name: string; short_name: string | null }>(sql`
        SELECT id, code, name, short_name FROM subjects WHERE id = ANY(${sql.param(subjectIds)}::uuid[]) ORDER BY id`)
    : { rows: [] }
  const teachers = teacherIds.length
    ? await tx.execute<{ id: string; employee_id: string; name: string }>(sql`
        SELECT id, employee_id, name FROM staff WHERE id = ANY(${sql.param(teacherIds)}::uuid[]) ORDER BY id`)
    : { rows: [] }
  return {
    sections: sections.rows.map((s) => ({
      id: s.id,
      className: s.class_name,
      sectionName: s.section_name,
      label: `${s.class_name}-${s.section_name}`,
    })),
    subjects: subjects.rows.map((s) => ({ id: s.id, code: s.code, name: s.name, shortName: s.short_name })),
    teachers: teachers.rows.map((t) => ({ id: t.id, employeeId: t.employee_id, name: t.name })),
  }
}

/**
 * Whether `staffId` teaches `subjectId` in `sectionId` this year: she is its subject teacher (Timetable → Settings), or
 * she has a lesson of it in this year's timetable.
 */
export async function teachesClassSubject(
  { tx }: SchoolScope,
  staffId: string,
  sectionId: string,
  subjectId: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ yes: number }>(sql`
    SELECT 1 AS yes FROM subject_teachers st
      JOIN sections sec ON sec.school_id = st.school_id AND sec.id = st.section_id
      JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE st.section_id = ${sectionId} AND st.subject_id = ${subjectId} AND st.teacher_id = ${staffId}
    UNION ALL
    SELECT 1 FROM timetable_slots t
      JOIN academic_years y ON y.school_id = t.school_id AND y.id = t.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE t.section_id = ${sectionId} AND t.subject_id = ${subjectId} AND t.teacher_id = ${staffId}
    LIMIT 1`)
  return rows.length > 0
}

/** The class-subjects `staffId` teaches this year (subject teacher or a lesson in the timetable). */
export async function taughtClassSubjects(
  { tx }: SchoolScope,
  staffId: string,
): Promise<{ sectionId: string; subjectId: string }[]> {
  const { rows } = await tx.execute<{ section_id: string; subject_id: string }>(sql`
    SELECT st.section_id, st.subject_id FROM subject_teachers st
      JOIN sections sec ON sec.school_id = st.school_id AND sec.id = st.section_id
      JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE st.teacher_id = ${staffId}
    UNION
    SELECT t.section_id, t.subject_id FROM timetable_slots t
      JOIN academic_years y ON y.school_id = t.school_id AND y.id = t.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE t.teacher_id = ${staffId}`)
  return rows.map((r) => ({ sectionId: r.section_id, subjectId: r.subject_id }))
}
