// Rows in the admissions field tables (migration 0043: admission_leads, admission_lead_notes, admission_visits) for a
// leak-suite school, written as the superuser like the other fixtures: a lead owned by one of the school's staff, a
// note on it and a visit to it, so the leak checks have rows in both schools to try to reach.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadAdmissionsFixture(admin: pg.Pool, schoolId: string, userId: string): Promise<void> {
  const { rows } = await admin.query<{ id: string }>('SELECT id FROM staff WHERE school_id = $1 ORDER BY id LIMIT 1', [
    schoolId,
  ])
  const staffId = rows[0]!.id
  const leadId = uuidv7()
  await admin.query(
    `INSERT INTO admission_leads (id, school_id, child_name, class_applying, parent_name, phone_e164, source, stage,
                                  owner_id, created_by, admission_year, created_at, updated_at)
     VALUES ($1, $2, 'Leak Child', '1', 'Leak Parent', '+919876500001', 'field', 'contacted', $3, $4, '2027-28',
             now(), now())`,
    [leadId, schoolId, staffId, userId],
  )
  await admin.query(
    `INSERT INTO admission_lead_notes (id, school_id, lead_id, author_id, body, created_at)
     VALUES ($1, $2, $3, $4, 'Called the family', now())`,
    [uuidv7(), schoolId, leadId, userId],
  )
  await admin.query(
    `INSERT INTO admission_visits (id, school_id, lead_id, visited_by, client_id, consent_given, consent_version,
                                   consent_lang, lat, lng, accuracy_m, location_at, captured_at, received_at,
                                   mock_location, outcome)
     VALUES ($1, $2, $3, $4, $5, false, 'v1', 'en', 12.97, 77.59, 12, now(), now(), now(), false, 'interested')`,
    [uuidv7(), schoolId, leadId, staffId, uuidv7()],
  )
}
