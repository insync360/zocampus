// Which periods a teacher may mark beyond her class-teacher sections (Prompt 13 on Prompt 12's timetable): a period
// she teaches by the timetable (this year's lesson on that weekday and period), unless someone covers it for her that
// day, and a period she covers that day (a substitution). Morning registers stay with the class teacher. Attendance
// only: other modules' scopes are unchanged.
import { sql } from 'drizzle-orm'
import type { SchoolScope } from '../db/school-scope'

/**
 * How `staffId` takes `period` of `sectionId` on `date`: 'cover' (a substitution that day), 'lesson' (her lesson that
 * weekday in this year's timetable, unless someone covers it for her that day), or null.
 */
export async function takesPeriod(
  { tx }: SchoolScope,
  staffId: string,
  sectionId: string,
  date: string,
  period: number,
): Promise<'cover' | 'lesson' | null> {
  const { rows } = await tx.execute<{ how: 'cover' | 'lesson' }>(sql`
    SELECT 'cover' AS how FROM substitutions
     WHERE section_id = ${sectionId} AND on_date = ${date}::date AND period = ${period} AND substitute_id = ${staffId}
    UNION ALL
    SELECT 'lesson' AS how FROM timetable_slots t
      JOIN academic_years y ON y.school_id = t.school_id AND y.id = t.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE t.section_id = ${sectionId} AND t.teacher_id = ${staffId} AND t.period = ${period}
       AND t.day = extract(isodow FROM ${date}::date)
       AND NOT EXISTS (
         SELECT 1 FROM substitutions x
          WHERE x.section_id = t.section_id AND x.on_date = ${date}::date AND x.period = t.period
            AND x.absent_teacher_id = ${staffId}
       )
    LIMIT 1`)
  return rows[0]?.how ?? null
}

/** Whether the school is the demo, which runs on the mock's fixed date (10 September 2026). */
export async function isDemoSchool({ tx, schoolId }: SchoolScope): Promise<boolean> {
  const { rows } = await tx.execute<{ is_demo: boolean }>(sql`SELECT is_demo FROM schools WHERE id = ${schoolId}`)
  return rows[0]?.is_demo === true
}

/** Sections `staffId` teaches by this year's timetable (for the history list: their period registers). */
export async function taughtSectionIds({ tx }: SchoolScope, staffId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ section_id: string }>(sql`
    SELECT DISTINCT t.section_id FROM timetable_slots t
      JOIN academic_years y ON y.school_id = t.school_id AND y.id = t.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE t.teacher_id = ${staffId}`)
  return rows.map((r) => r.section_id)
}
