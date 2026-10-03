// Rows in the onboarding school tables (migration 0008: holidays, message_templates, number_series,
// school_setup_steps) for a leak-suite school. Onboarding writes the first three through create_school (SECURITY
// DEFINER) and the school's admin the last; the fixture writes them as the superuser, like ground truth, since the
// leak checks only need rows for both schools to try to reach.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadOnboardingFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const { rows } = await admin.query<{ id: string }>(
    'SELECT id FROM academic_years WHERE school_id = $1 ORDER BY starts_on DESC LIMIT 1',
    [schoolId],
  )
  const yearId = rows[0]!.id
  await admin.query(
    `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
     VALUES ($1, $2, $3, '2026-08-15', '2026-08-15', 'Independence Day', 'national'),
            ($4, $2, $3, '2026-10-02', '2026-10-02', 'Gandhi Jayanti', 'national')`,
    [uuidv7(), schoolId, yearId, uuidv7()],
  )
  await admin.query(
    `INSERT INTO message_templates (id, school_id, key, name, use_note, title, variables, bodies)
     VALUES ($1, $2, 'tpl-absent', 'Attendance absent', 'When absent', 'Absent today', '{student_name}',
             '{"en": "{student_name} was absent today."}')`,
    [uuidv7(), schoolId],
  )
  await admin.query(
    `INSERT INTO number_series (id, school_id, kind, financial_year, next_value)
     VALUES ($1, $2, 'receipt', '2026-27', 1), ($3, $2, 'tc', '2026-27', 1)`,
    [uuidv7(), schoolId, uuidv7()],
  )
  await admin.query(
    `INSERT INTO school_setup_steps (id, school_id, step, completed_at, data)
     VALUES ($1, $2, 'profile', now(), '{}'), ($3, $2, 'year', now(), '{"terms": []}')`,
    [uuidv7(), schoolId, uuidv7()],
  )
}
