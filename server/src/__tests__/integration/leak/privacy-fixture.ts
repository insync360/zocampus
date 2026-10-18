// Rows in every privacy table (migration 0034) for one school, so the leak suite has something of each school's to try
// to reach: a consent answer, the privacy settings, an export, a request, a retention period and a retention run.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadPrivacyFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const one = async (text: string) => (await admin.query<{ id: string }>(text, [schoolId])).rows[0]!.id
  const studentId = await one('SELECT id FROM students WHERE school_id = $1 ORDER BY id LIMIT 1')
  const guardianId = await one(
    `SELECT g.id FROM guardians g JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
      WHERE g.school_id = $1 ORDER BY g.id LIMIT 1`,
  )
  const by = uuidv7()
  await admin.query(
    `INSERT INTO consent_events (id, school_id, guardian_id, student_id, purpose, decision, notice_version, language,
                                 method, recorded_by, recorded_by_name, decided_at)
     VALUES ($1, $2, $3, NULL, 'sms', 'declined', 'draft-1', 'en', 'app', $4, 'Only this school may read it', now())`,
    [uuidv7(), schoolId, guardianId, by],
  )
  await admin.query(
    `INSERT INTO privacy_settings (school_id, officer_name, officer_email, response_target_days)
     VALUES ($1, 'Only this school', 'officer@example.invalid', 21)
     ON CONFLICT (school_id) DO NOTHING`,
    [schoolId],
  )
  const exportId = uuidv7()
  await admin.query(
    `INSERT INTO privacy_exports (id, school_id, scope, guardian_id, status, requested_by, requested_by_name, requested_at)
     VALUES ($1, $2, 'family', $3, 'queued', $4, 'Only this school', now())`,
    [exportId, schoolId, guardianId, by],
  )
  await admin.query(
    `INSERT INTO data_requests (id, school_id, number, kind, status, guardian_id, student_id, raised_via, raised_by,
                                raised_by_name, raised_at, due_on, details, export_id)
     VALUES ($1, $2, 1, 'access', 'in_progress', $3, $4, 'app', $5, 'Only this school', now(), current_date + 30,
             'Only this school may read it.', $6)`,
    [uuidv7(), schoolId, guardianId, studentId, by, exportId],
  )
  await admin.query(
    `INSERT INTO retention_rules (school_id, category, months, note, updated_by, updated_by_name)
     VALUES ($1, 'notifications', 12, 'Only this school', $2, 'Only this school')
     ON CONFLICT (school_id, category) DO NOTHING`,
    [schoolId, by],
  )
  await admin.query(
    `INSERT INTO retention_runs (id, school_id, ran_at, result) VALUES ($1, $2, now(), '{"dryRun": false}')`,
    [uuidv7(), schoolId],
  )
}
