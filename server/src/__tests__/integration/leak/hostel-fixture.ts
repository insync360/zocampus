// Rows in the hostel layout tables (migration 0051: hostel_buildings, hostel_floors, hostel_rooms, hostel_beds,
// hostel_wardens) for a leak-suite school, written as the superuser like the other fixtures: one building with a floor,
// a room on it, a bed in the room, and one of the school's staff listed as the building's warden, so the leak checks
// have rows in both schools to try to reach.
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
  await admin.query(
    `INSERT INTO hostel_buildings (id, school_id, name, gender, position, created_at, updated_at)
     VALUES ($1, $2, 'Leak Boys Hostel', 'boys', 1, now(), now())`,
    [buildingId, schoolId],
  )
  await admin.query(
    `INSERT INTO hostel_floors (id, school_id, building_id, name, position) VALUES ($1, $2, $3, 'Ground floor', 1)`,
    [floorId, schoolId, buildingId],
  )
  await admin.query(
    `INSERT INTO hostel_rooms (id, school_id, floor_id, number, kind, status) VALUES ($1, $2, $3, 'G-01', 'bedroom', 'in_use')`,
    [roomId, schoolId, floorId],
  )
  await admin.query(
    `INSERT INTO hostel_beds (id, school_id, room_id, label, status, position) VALUES ($1, $2, $3, 'A', 'in_use', 1)`,
    [uuidv7(), schoolId, roomId],
  )
  await admin.query(
    `INSERT INTO hostel_wardens (school_id, building_id, staff_id, created_at) VALUES ($1, $2, $3, now())`,
    [schoolId, buildingId, staffId],
  )
}
