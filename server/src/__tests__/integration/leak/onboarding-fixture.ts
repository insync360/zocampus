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
  // Prompt 11 (migration 0010): the message log and the go-live checklist (written by the gateway and by
  // set_handover_item; here as the superuser, like ground truth).
  await admin.query(
    `INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, test_mode)
     VALUES ($1, $2, now(), 'sms', 'sign_in_code', '••••2187', 'delivered', NULL),
            ($3, $2, now(), 'email', 'test_message', 'a•••@school.in', 'suppressed_uat', 'uat')`,
    [uuidv7(), schoolId, uuidv7()],
  )
  const { rows: owners } = await admin.query<{ id: string }>(
    `INSERT INTO platform_users (id, email, name, role, password_hash, totp_secret)
     VALUES ($1, $2, 'Leak Owner', 'owner', '$scrypt$test', 'v1:test') RETURNING id`,
    [uuidv7(), `owner-${schoolId}@leak.test`],
  )
  await admin.query(
    `INSERT INTO handover_checklist (id, school_id, item, ticked, changed_by, changed_at, note)
     VALUES ($1, $2, 'data_verified', true, $4, now(), 'Checked with the office'),
            ($3, $2, 'fees_reconciled', false, $4, now(), NULL)`,
    [uuidv7(), schoolId, uuidv7(), owners[0]!.id],
  )
}
