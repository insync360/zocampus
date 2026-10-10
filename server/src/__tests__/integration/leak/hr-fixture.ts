// Rows in the staff leave and claims tables (migration 0027: leave_types, staff_leave_requests, staff_leave_days,
// leave_balance_entries, staff_claims) for a leak-suite school. The API writes them as app_user inside withSchool; the
// fixture writes them as the superuser, like ground truth, since the leak checks only need rows for both schools to
// try to reach.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadHrFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const one = async (text: string) => (await admin.query<{ id: string }>(text, [schoolId])).rows[0]!.id
  const staffId = await one('SELECT id FROM staff WHERE school_id = $1 ORDER BY id LIMIT 1')
  const yearId = await one('SELECT id FROM academic_years WHERE school_id = $1 ORDER BY starts_on DESC LIMIT 1')
  const typeId = uuidv7()
  await admin.query(
    `INSERT INTO leave_types (id, school_id, code, name, paid, quota_half_days, carry_forward_max_half_days, sort_order)
     VALUES ($1, $2, 'CL', 'Casual leave', true, 24, 0, 1)`,
    [typeId, schoolId],
  )
  const requestId = uuidv7()
  await admin.query(
    `INSERT INTO staff_leave_requests (id, school_id, staff_id, leave_type_id, academic_year_id, from_date, to_date,
                                       half_days, paid, reason, status, applied_at, decided_by_name, decided_at)
     VALUES ($1, $2, $3, $4, $5, '2026-10-06', '2026-10-06', 2, true, 'Leak leave', 'approved', now(),
             'Leak Fixture', now())`,
    [requestId, schoolId, staffId, typeId, yearId],
  )
  await admin.query(
    `INSERT INTO staff_leave_days (school_id, staff_id, leave_date, leave_request_id, half_days, paid)
     VALUES ($1, $2, '2026-10-06', $3, 2, true)`,
    [schoolId, staffId, requestId],
  )
  await admin.query(
    `INSERT INTO leave_balance_entries (id, school_id, staff_id, leave_type_id, academic_year_id, kind, half_days,
                                        created_by_name, created_at)
     VALUES ($1, $2, $3, $4, $5, 'grant', 24, 'Leak Fixture', now())`,
    [uuidv7(), schoolId, staffId, typeId, yearId],
  )
  await admin.query(
    `INSERT INTO staff_claims (id, school_id, claim_no, staff_id, claim_type, amount_paise, expense_date, description,
                               status, submitted_at)
     VALUES ($1, $2, 1, $3, 'travel', 64000, '2026-09-28', 'Only this school may read it.', 'submitted', now())`,
    [uuidv7(), schoolId, staffId],
  )
}
