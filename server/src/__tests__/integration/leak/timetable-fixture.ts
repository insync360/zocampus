// Rows in the timetable tables (migration 0012: timetable_settings, subject_teachers, timetable_slots, substitutions)
// for a leak-suite school, written as the API writes them: inside withSchool, as app_user.
import { sql } from 'drizzle-orm'
import { DEFAULT_TIMETABLE_SETTINGS } from '@shared/timetable'
import type { Database } from '../../../db/pool'
import { withSchool } from '../../../db/school-scope'
import { uuidv7 } from '../../../lib/uuid'

export async function loadTimetableFixture(app: Database, schoolId: string): Promise<void> {
  await withSchool(app, schoolId, async ({ tx }) => {
    const { rows: years } = await tx.execute<{ id: string }>(sql`SELECT id FROM academic_years WHERE is_current`)
    const { rows: sections } = await tx.execute<{ id: string; teacher: string }>(
      sql`SELECT id, class_teacher_id AS teacher FROM sections ORDER BY name, id LIMIT 2`,
    )
    const { rows: subjects } = await tx.execute<{ id: string }>(sql`SELECT id FROM subjects ORDER BY code LIMIT 1`)
    const yearId = years[0]!.id
    const [one, two] = sections as [{ id: string; teacher: string }, { id: string; teacher: string }]
    const subjectId = subjects[0]!.id
    const s = DEFAULT_TIMETABLE_SETTINGS
    await tx.execute(sql`
      INSERT INTO timetable_settings (school_id, academic_year_id, periods_per_day, bells, lunch_after, lunch_starts,
                                      lunch_ends, working_days)
      VALUES (${schoolId}, ${yearId}, ${s.periodsPerDay}, ${JSON.stringify(s.bells)}::jsonb, ${s.lunchAfter},
              ${s.lunch.startTime}::time, ${s.lunch.endTime}::time, ${sql.param([...s.workingDays])}::smallint[])`)
    await tx.execute(sql`
      INSERT INTO subject_teachers (school_id, section_id, subject_id, teacher_id)
      VALUES (${schoolId}, ${one.id}, ${subjectId}, ${one.teacher}), (${schoolId}, ${two.id}, ${subjectId}, ${two.teacher})`)
    await tx.execute(sql`
      INSERT INTO timetable_slots (id, school_id, academic_year_id, section_id, day, period, subject_id, teacher_id)
      VALUES (${uuidv7()}, ${schoolId}, ${yearId}, ${one.id}, 1, 1, ${subjectId}, ${one.teacher}),
             (${uuidv7()}, ${schoolId}, ${yearId}, ${two.id}, 1, 1, ${subjectId}, ${two.teacher})`)
    // The second section's teacher covers the first's lesson on a Monday.
    await tx.execute(sql`
      INSERT INTO substitutions (id, school_id, academic_year_id, on_date, section_id, period, subject_id,
                                 absent_teacher_id, substitute_id, assigned_at)
      VALUES (${uuidv7()}, ${schoolId}, ${yearId}, '2026-09-14', ${one.id}, 2, ${subjectId}, ${one.teacher},
              ${two.teacher}, now())`)
  })
}
