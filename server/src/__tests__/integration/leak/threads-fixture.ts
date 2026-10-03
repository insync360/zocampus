// Rows in the messages, queries and PTM tables (migration 0020: message_threads, thread_messages, parent_queries,
// query_messages, ptm_setups, ptm_bookings) for a leak-suite school. The API writes them as app_user inside withSchool;
// the fixture writes them as the superuser, like ground truth, since the leak checks only need rows for both schools.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadThreadsFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const one = async (text: string) => (await admin.query<{ id: string }>(text, [schoolId])).rows[0]!.id
  const studentId = await one('SELECT student_id AS id FROM student_guardians WHERE school_id = $1 ORDER BY 1 LIMIT 1')
  const guardianId = await one(
    `SELECT guardian_id AS id FROM student_guardians WHERE school_id = $1 AND student_id =
       (SELECT student_id FROM student_guardians WHERE school_id = $1 ORDER BY 1 LIMIT 1) ORDER BY 1 LIMIT 1`,
  )
  const staffId = await one('SELECT id FROM staff WHERE school_id = $1 ORDER BY id LIMIT 1')
  const sectionId = await one('SELECT id FROM sections WHERE school_id = $1 ORDER BY id LIMIT 1')

  const threadId = uuidv7()
  await admin.query(
    `INSERT INTO message_threads (id, school_id, student_id, staff_id, guardian_id, last_message_at, last_from)
     VALUES ($1, $2, $3, $4, $5, now(), 'parent')`,
    [threadId, schoolId, studentId, staffId, guardianId],
  )
  await admin.query(
    `INSERT INTO thread_messages (id, school_id, thread_id, sender, guardian_id, body, sent_at)
     VALUES ($1, $2, $3, 'parent', $4, 'Only this school may read it.', now())`,
    [uuidv7(), schoolId, threadId, guardianId],
  )
  const queryId = uuidv7()
  await admin.query(
    `INSERT INTO parent_queries (id, school_id, number, student_id, guardian_id, category, status, raised_at,
                                 last_activity_at)
     VALUES ($1, $2, 1001, $3, $4, 'Fees', 'open', now(), now())`,
    [queryId, schoolId, studentId, guardianId],
  )
  await admin.query(
    `INSERT INTO query_messages (id, school_id, query_id, sender, author_name, body, sent_at)
     VALUES ($1, $2, $3, 'parent', 'Leak Parent', 'Only this school may read it.', now())`,
    [uuidv7(), schoolId, queryId],
  )
  const eventId = uuidv7()
  await admin.query(
    `INSERT INTO calendar_events (id, school_id, title, event_type, starts_on, ends_on, audience)
     VALUES ($1, $2, 'Leak PTM', 'ptm', '2026-10-17', '2026-10-17', 'All parents')`,
    [eventId, schoolId],
  )
  const ptmId = uuidv7()
  await admin.query(
    `INSERT INTO ptm_setups (id, school_id, event_id, starts_at, ends_at, slot_minutes, teacher_ids, section_ids)
     VALUES ($1, $2, $3, '09:00', '10:00', 15, ARRAY[$4::uuid], ARRAY[$5::uuid])`,
    [ptmId, schoolId, eventId, staffId, sectionId],
  )
  await admin.query(
    `INSERT INTO ptm_bookings (id, school_id, ptm_id, staff_id, slot_time, student_id, guardian_id, booked_at)
     VALUES ($1, $2, $3, $4, '09:15', $5, $6, now())`,
    [uuidv7(), schoolId, ptmId, staffId, studentId, guardianId],
  )
}
