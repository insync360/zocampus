// Rows in the circulars tables (migration 0018: circulars, circular_recipients, calendar_events) for a leak-suite
// school. The API writes them as app_user inside withSchool; the fixture writes them as the superuser, like ground
// truth, since the leak checks only need rows for both schools to try to reach.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadCircularsFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const circularId = uuidv7()
  await admin.query(
    `INSERT INTO circulars (id, school_id, title, body, audience_kind, audience_label, channels, status, sent_at,
                            sent_by_name)
     VALUES ($1, $2, 'Leak circular', 'Only this school may read it.', 'all_parents', 'All parents', '{push}', 'sent',
             now(), 'Leak Fixture')`,
    [circularId, schoolId],
  )
  const { rows } = await admin.query<{ id: string }>(
    'SELECT id FROM guardians WHERE school_id = $1 ORDER BY id LIMIT 1',
    [schoolId],
  )
  await admin.query(
    `INSERT INTO circular_recipients (id, school_id, circular_id, kind, guardian_id, channel)
     VALUES ($1, $2, $3, 'parent', $4, 'app')`,
    [uuidv7(), schoolId, circularId, rows[0]!.id],
  )
  await admin.query(
    `INSERT INTO calendar_events (id, school_id, title, event_type, starts_on, ends_on, audience)
     VALUES ($1, $2, 'Leak sports day', 'event', '2026-10-10', '2026-10-10', 'Whole school')`,
    [uuidv7(), schoolId],
  )
}
