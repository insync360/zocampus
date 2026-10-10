// Staff attendance (Prompt 14; PRD ATT-6): one row per staff member per day. A teacher checks herself in and out from
// the app (the server's clock sets the times; after the first bell is late); the biometric devices' records arrive as
// `device` rows (the seed loads the demo's); the office corrects or fills a day by hand, with a reason (audited).
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
//
// Approved staff leave (Prompt 28, staff_leave_days) is read WITH these rows, never copied into them: a day of
// approved leave with no check-in reads as `leave` (or `halfday` for half a day), even where the office had marked
// the person absent; a day with a check-in keeps its times (the person came) and reads as `halfday` when half the
// day was leave. So a cancelled leave, or a day that became a holiday, simply stops showing.
import { sql, type SQL } from 'drizzle-orm'
import {
  checkInStatus,
  DEFAULT_DAY_START,
  type ApiStaffDay,
  type StaffDayEntryBody,
  type StaffDaySource,
  type StaffDayStatus,
} from '@shared/attendance-office'
import { staffAttendance } from '../db/attendance-office-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { lockSeries } from '../people/common'
import { istTime } from './registers'

interface StaffDayRow extends Record<string, unknown> {
  staff_id: string
  employee_id: string
  attendance_date: string
  status: StaffDayStatus
  check_in: string | null
  check_out: string | null
  source: StaffDaySource
  reason: string | null
  recorded_by_name: string | null
  recorded_at: Date | string
}

const SELECT_DAY = sql`
  SELECT a.staff_id, st.employee_id, a.attendance_date::text AS attendance_date, a.status,
         to_char(a.check_in, 'HH24:MI') AS check_in, to_char(a.check_out, 'HH24:MI') AS check_out, a.source,
         a.reason, a.recorded_by_name, a.recorded_at
    FROM (
      -- The recorded days, except a day without a check-in that approved leave covers (the leave is the day).
      SELECT sa.school_id, sa.staff_id, sa.attendance_date,
             CASE WHEN sa.check_in IS NOT NULL AND EXISTS (
                         SELECT 1 FROM staff_leave_days d
                          WHERE d.school_id = sa.school_id AND d.staff_id = sa.staff_id
                            AND d.leave_date = sa.attendance_date AND d.half_days = 1)
                  THEN 'halfday' ELSE sa.status END AS status,
             sa.check_in, sa.check_out, sa.source, sa.reason, sa.recorded_by_name, sa.recorded_at
        FROM staff_attendance sa
       WHERE sa.check_in IS NOT NULL
          OR NOT EXISTS (SELECT 1 FROM staff_leave_days d
                          WHERE d.school_id = sa.school_id AND d.staff_id = sa.staff_id
                            AND d.leave_date = sa.attendance_date)
      UNION ALL
      -- Approved leave on a day without a check-in: recorded by whoever approved it.
      SELECT d.school_id, d.staff_id, d.leave_date, CASE WHEN d.half_days = 2 THEN 'leave' ELSE 'halfday' END,
             NULL::time, NULL::time, 'manual', lt.name || ' (approved)', r.decided_by_name, r.decided_at
        FROM staff_leave_days d
        JOIN staff_leave_requests r ON r.school_id = d.school_id AND r.id = d.leave_request_id
        JOIN leave_types lt ON lt.school_id = r.school_id AND lt.id = r.leave_type_id
       WHERE NOT EXISTS (SELECT 1 FROM staff_attendance sa
                          WHERE sa.school_id = d.school_id AND sa.staff_id = d.staff_id
                            AND sa.attendance_date = d.leave_date AND sa.check_in IS NOT NULL)
    ) a
    JOIN staff st ON st.school_id = a.school_id AND st.id = a.staff_id`

const toDay = (r: StaffDayRow): ApiStaffDay => ({
  staffId: r.staff_id,
  employeeId: r.employee_id,
  date: r.attendance_date,
  status: r.status,
  checkIn: r.check_in,
  checkOut: r.check_out,
  source: r.source,
  reason: r.reason,
  recordedByName: r.recorded_by_name,
  recordedAtTime: istTime(r.recorded_at),
})

export async function staffDayAt({ tx }: SchoolScope, staffId: string, date: string): Promise<ApiStaffDay | null> {
  const { rows } = await tx.execute<StaffDayRow>(
    sql`${SELECT_DAY} WHERE a.staff_id = ${staffId} AND a.attendance_date = ${date}::date`,
  )
  return rows[0] ? toDay(rows[0]) : null
}

/** Staff days between two dates (one person's, or everyone's), oldest first. */
export async function listStaffDays(
  { tx }: SchoolScope,
  options: { from: string; to: string; staffId?: string },
): Promise<ApiStaffDay[]> {
  const where: SQL[] = [sql`a.attendance_date BETWEEN ${options.from}::date AND ${options.to}::date`]
  if (options.staffId) where.push(sql`a.staff_id = ${options.staffId}`)
  const { rows } = await tx.execute<StaffDayRow>(
    sql`${SELECT_DAY} WHERE ${sql.join(where, sql` AND `)} ORDER BY a.attendance_date, st.name, a.staff_id`,
  )
  return rows.map(toDay)
}

/**
 * A staff member of this school who was on the staff on `date` (someone who has left counts up to their last working
 * day, so the office can still record their final days), or null.
 */
export async function staffMember(
  { tx }: SchoolScope,
  staffId: string,
  date: string,
): Promise<{ id: string; name: string; status: string } | null> {
  const { rows } = await tx.execute<{ id: string; name: string; status: string }>(
    sql`SELECT id, name, status FROM staff
         WHERE id = ${staffId} AND (status <> 'left' OR last_working_day >= ${date}::date)`,
  )
  return rows[0] ?? null
}

/** When the school day starts: the first bell, else 08:30. Checking in after it is late. */
async function dayStart({ tx }: SchoolScope): Promise<string> {
  const { rows } = await tx.execute<{ starts: string }>(
    sql`SELECT to_char(starts_at, 'HH24:MI') AS starts FROM bell_periods ORDER BY period LIMIT 1`,
  )
  return rows[0]?.starts ?? DEFAULT_DAY_START
}

/** Now as an IST clock time, "08:21". */
const nowTime = (clock: Clock) => istTime(clock.now())

/**
 * Checks the person in (ATT-6): present, or late after the first bell, at the server's time. Once a day: a second
 * check-in is refused (409), and so is one on a day the office recorded as leave. An absence the office recorded
 * before she arrived becomes her check-in.
 */
export async function checkIn(
  scope: SchoolScope,
  clock: Clock,
  staffId: string,
  date: string,
): Promise<{ before: ApiStaffDay | null; after: ApiStaffDay }> {
  await lockSeries(scope, `staff-day:${staffId}:${date}`)
  const existing = await staffDayAt(scope, staffId, date)
  if (existing?.checkIn) {
    throw new AppError('conflict', 'You have already checked in today.', {
      details: { reason: 'already_checked_in', checkIn: existing.checkIn },
    })
  }
  if (existing?.status === 'leave') {
    throw new AppError('conflict', "You're on leave today.", { details: { reason: 'on_leave' } })
  }
  const time = nowTime(clock)
  // Stored as it happened (present or late). With half a day's approved leave the day READS as a half day (SELECT_DAY),
  // so if that leave is cancelled later the day is simply present again.
  const status = checkInStatus(time, await dayStart(scope))
  const values = {
    status,
    checkIn: time,
    checkOut: null,
    source: 'app' as const,
    reason: null,
    recordedBy: null,
    recordedByName: null,
    recordedAt: clock.now(),
  }
  await scope.tx
    .insert(staffAttendance)
    .values({ schoolId: scope.schoolId, staffId, attendanceDate: date, ...values })
    .onConflictDoUpdate({
      target: [staffAttendance.schoolId, staffAttendance.staffId, staffAttendance.attendanceDate],
      set: values,
    })
  return { before: existing, after: (await staffDayAt(scope, staffId, date))! }
}

/** Checks the person out at the server's time: only after checking in, and once. */
export async function checkOut(
  scope: SchoolScope,
  clock: Clock,
  staffId: string,
  date: string,
): Promise<{ before: ApiStaffDay | null; after: ApiStaffDay }> {
  await lockSeries(scope, `staff-day:${staffId}:${date}`)
  const existing = await staffDayAt(scope, staffId, date)
  if (!existing?.checkIn) {
    throw new AppError('conflict', 'Check in first.', { details: { reason: 'not_checked_in' } })
  }
  if (existing.checkOut) {
    throw new AppError('conflict', 'You have already checked out today.', {
      details: { reason: 'already_checked_out', checkOut: existing.checkOut },
    })
  }
  const time = nowTime(clock)
  // A clock that went back past the check-in (it can't, on the server) still never leaves out before in.
  const out = time < existing.checkIn ? existing.checkIn : time
  await scope.tx.execute(sql`
    UPDATE staff_attendance SET check_out = ${out}::time, recorded_at = ${clock.now()}
     WHERE staff_id = ${staffId} AND attendance_date = ${date}::date`)
  return { before: existing, after: (await staffDayAt(scope, staffId, date))! }
}

/**
 * The office's manual entry for a day (ATT-6): the status, the times for a day at school, and why. It replaces the
 * day's record (a device or app record included); the route audits before and after.
 */
export async function recordStaffDay(
  scope: SchoolScope,
  clock: Clock,
  staffId: string,
  date: string,
  input: StaffDayEntryBody,
  actor: { userId: string; name: string },
): Promise<{ before: ApiStaffDay | null; after: ApiStaffDay }> {
  await lockSeries(scope, `staff-day:${staffId}:${date}`)
  const before = await staffDayAt(scope, staffId, date)
  const away = input.status === 'absent' || input.status === 'leave'
  const values = {
    status: input.status,
    checkIn: away ? null : (input.checkIn ?? null),
    checkOut: away ? null : (input.checkOut ?? null),
    source: 'manual' as const,
    reason: input.reason.trim(),
    recordedBy: actor.userId,
    recordedByName: actor.name,
    recordedAt: clock.now(),
  }
  await scope.tx
    .insert(staffAttendance)
    .values({ schoolId: scope.schoolId, staffId, attendanceDate: date, ...values })
    .onConflictDoUpdate({
      target: [staffAttendance.schoolId, staffAttendance.staffId, staffAttendance.attendanceDate],
      set: values,
    })
  return { before, after: (await staffDayAt(scope, staffId, date))! }
}
