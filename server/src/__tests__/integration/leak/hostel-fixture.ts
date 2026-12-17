// Rows in the hostel tables (migration 0051: hostel_buildings, hostel_floors, hostel_rooms, hostel_beds,
// hostel_wardens; 0052: hostel_allotments) for a leak-suite school, written as the superuser like the other fixtures:
// one building with a floor, a room on it, a bed in the room, one of the school's staff listed as the building's
// warden, and the school's first student in the bed, so the leak checks have rows in both schools to try to reach.
// Task 7: a hostel fee category for the school's current year (the room names it), and a note on one of the school's
// fee accounts when it has any. Task 10 (0053): a night roll call with a mark, a correction and a phone's submission.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadHostelFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const { rows } = await admin.query<{ id: string }>('SELECT id FROM staff WHERE school_id = $1 ORDER BY id LIMIT 1', [
    schoolId,
  ])
  const staffId = rows[0]!.id
  const buildingId = uuidv7()
  const floorId = uuidv7()
  const roomId = uuidv7()
  const bedId = uuidv7()
  await admin.query(
    `INSERT INTO hostel_buildings (id, school_id, name, gender, position, created_at, updated_at)
     VALUES ($1, $2, 'Leak Boys Hostel', 'boys', 1, now(), now())`,
    [buildingId, schoolId],
  )
  await admin.query(
    `INSERT INTO hostel_floors (id, school_id, building_id, name, position) VALUES ($1, $2, $3, 'Ground floor', 1)`,
    [floorId, schoolId, buildingId],
  )
  const categoryId = uuidv7()
  await admin.query(
    `INSERT INTO hostel_fee_categories (id, school_id, academic_year_id, name, amount_paise)
     SELECT $1, $2, y.id, 'Leak 4-bed', 6000000 FROM academic_years y
      WHERE y.school_id = $2 ORDER BY y.is_current DESC, y.starts_on DESC LIMIT 1`,
    [categoryId, schoolId],
  )
  await admin.query(
    `INSERT INTO hostel_rooms (id, school_id, floor_id, number, kind, status, fee_category_id)
     VALUES ($1, $2, $3, 'G-01', 'bedroom', 'in_use', $4)`,
    [roomId, schoolId, floorId, categoryId],
  )
  await admin.query(
    `INSERT INTO fee_account_notes (id, school_id, account_id, body, created_by_name, created_at)
     SELECT $1, $2, a.id, 'Moved to a cheaper room: consider a concession', 'Leak fixture', now()
       FROM fee_accounts a WHERE a.school_id = $2 ORDER BY a.id LIMIT 1`,
    [uuidv7(), schoolId],
  )
  await admin.query(
    `INSERT INTO hostel_beds (id, school_id, room_id, label, status, position) VALUES ($1, $2, $3, 'A', 'in_use', 1)`,
    [bedId, schoolId, roomId],
  )
  await admin.query(
    `INSERT INTO hostel_wardens (school_id, building_id, staff_id, created_at) VALUES ($1, $2, $3, now())`,
    [schoolId, buildingId, staffId],
  )
  const { rows: students } = await admin.query<{ id: string }>(
    'SELECT id FROM students WHERE school_id = $1 ORDER BY admission_no, id LIMIT 1',
    [schoolId],
  )
  await admin.query(
    `INSERT INTO hostel_allotments (id, school_id, student_id, bed_id, from_date, created_at)
     VALUES ($1, $2, $3, $4, '2026-06-01', now())`,
    [uuidv7(), schoolId, students[0]!.id, bedId],
  )
  // Task 10: a submitted night roll call with the boarder's mark, an office correction of it, and the phone's write.
  const rollcallId = uuidv7()
  await admin.query(
    `INSERT INTO hostel_rollcalls (id, school_id, building_id, night, status, submitted_by_name, submitted_at, created_at,
                                   updated_at)
     VALUES ($1, $2, $3, '2026-06-02', 'submitted', 'Leak warden', now(), now(), now())`,
    [rollcallId, schoolId, buildingId],
  )
  await admin.query(
    `INSERT INTO hostel_rollcall_marks (school_id, rollcall_id, student_id, mark, note, marked_at)
     VALUES ($1, $2, $3, 'away_permitted', 'Weekend at home', now())`,
    [schoolId, rollcallId, students[0]!.id],
  )
  await admin.query(
    `INSERT INTO hostel_rollcall_corrections (id, school_id, rollcall_id, student_id, before_mark, after_mark,
                                              after_note, reason, corrected_by_name, corrected_at)
     VALUES ($1, $2, $3, $4, 'absent', 'away_permitted', 'Weekend at home', 'Leak correction', 'Leak admin', now())`,
    [uuidv7(), schoolId, rollcallId, students[0]!.id],
  )
  await admin.query(
    `INSERT INTO hostel_rollcall_submissions (school_id, client_id, rollcall_id, received_at)
     VALUES ($1, $2, $3, now())`,
    [schoolId, uuidv7(), rollcallId],
  )
}
