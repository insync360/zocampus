// What staff leave, the holiday list and claims share (Prompt 28; PRD HR-1, HR-2): the school's leave types, the
// academic year and calendar a day count is made on, the school's day, the staff a response names, and the locks that
// keep two writes from overdrawing a balance or counting days on a calendar that is changing under them.
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql } from 'drizzle-orm'
import {
  DEFAULT_LEAVE_TYPES,
  type ApiAcademicYear,
  type ApiHoliday,
  type ApiHrStaff,
  type ApiLeaveContext,
  type ApiLeaveType,
  type HolidayKind,
} from '@shared/hr'
import { DEFAULT_TIMETABLE_SETTINGS } from '@shared/timetable'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { schoolDay } from '../learning/common'
import { uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'

// ── Locks ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// Order, always: the calendar first, then staff (in id order when there are several). Advisory, transaction-long.

/**
 * A change to the holiday list: nothing counts days until it has committed, and it waits for the counts in flight.
 */
export async function lockCalendarForChange({ tx, schoolId }: SchoolScope): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('hr-calendar'), hashtext(${schoolId}))`)
}

/** A write that counts days on the calendar (an application, an approval): many at once, never during a change. */
export async function lockCalendarForCount({ tx, schoolId }: SchoolScope): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('hr-calendar'), hashtext(${schoolId}))`)
}

/**
 * One person's leave: their requests, days and ledger change one write at a time, so two applications can't both take
 * the last days of a balance and two approvals can't both debit it.
 */
export async function lockStaffLeave(scope: SchoolScope, staffId: string): Promise<void> {
  await lockSeries(scope, `staff-leave:${staffId}`)
}

// ── Staff ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HrStaffRow extends Record<string, unknown> {
  id: string
  employee_id: string
  name: string
  designation: string | null
  department: string | null
  joining_date: string
  status: string
  last_working_day: string | null
  user_id: string | null
}

export const HR_STAFF_COLUMNS = sql`st.id, st.employee_id, st.name, st.designation, st.department,
  st.joining_date::text AS joining_date, st.status, st.last_working_day::text AS last_working_day, st.user_id`

export const toHrStaff = (
  r: Pick<HrStaffRow, 'id' | 'employee_id' | 'name' | 'designation' | 'department'>,
): ApiHrStaff => ({
  id: r.id,
  employeeId: r.employee_id,
  name: r.name,
  designation: r.designation,
  department: r.department,
})

export async function hrStaffById({ tx }: SchoolScope, staffId: string): Promise<HrStaffRow | null> {
  const { rows } = await tx.execute<HrStaffRow>(sql`SELECT ${HR_STAFF_COLUMNS} FROM staff st WHERE st.id = ${staffId}`)
  return rows[0] ?? null
}

/** Everyone on the staff now (not those who have left), by name. */
export async function currentHrStaff({ tx }: SchoolScope): Promise<HrStaffRow[]> {
  const { rows } = await tx.execute<HrStaffRow>(
    sql`SELECT ${HR_STAFF_COLUMNS} FROM staff st WHERE st.status <> 'left' ORDER BY st.name, st.id`,
  )
  return rows
}

/** Whether the person is on the staff through `date` (someone who has left counts up to their last working day). */
export const onStaffThrough = (staff: Pick<HrStaffRow, 'status' | 'last_working_day' | 'joining_date'>, date: string) =>
  staff.status !== 'left' || (staff.last_working_day !== null && staff.last_working_day >= date)

// ── Leave types ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A leave type; `id` is null for a default the school hasn't written yet. */
export interface LeaveTypeRow extends ApiLeaveType {
  id: string | null
}
export type StoredLeaveType = LeaveTypeRow & { id: string }

export const toApiType = (t: LeaveTypeRow): ApiLeaveType => ({
  code: t.code,
  name: t.name,
  paid: t.paid,
  quotaHalfDays: t.quotaHalfDays,
  carryForwardMaxHalfDays: t.carryForwardMaxHalfDays,
  sortOrder: t.sortOrder,
})

async function storedTypes({ tx }: SchoolScope): Promise<StoredLeaveType[]> {
  const { rows } = await tx.execute<{
    id: string
    code: string
    name: string
    paid: boolean
    quota_half_days: number | null
    carry_forward_max_half_days: number
    sort_order: number
  }>(sql`SELECT id, code, name, paid, quota_half_days, carry_forward_max_half_days, sort_order
           FROM leave_types ORDER BY sort_order, code`)
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    paid: r.paid,
    quotaHalfDays: r.quota_half_days === null ? null : Number(r.quota_half_days),
    carryForwardMaxHalfDays: Number(r.carry_forward_max_half_days),
    sortOrder: Number(r.sort_order),
  }))
}

/** The school's leave types: its own rows, or the defaults (shared/hr.ts) until it has any. Never writes. */
export async function leaveTypesOf(scope: SchoolScope): Promise<LeaveTypeRow[]> {
  const stored = await storedTypes(scope)
  return stored.length ? stored : DEFAULT_LEAVE_TYPES.map((t) => ({ ...t, id: null }))
}

/**
 * The school's leave types as rows, writing the defaults the first time the school writes leave (so a request and a
 * ledger entry can name their type). Serialised per school, so two first writes make one set.
 */
export async function ensureLeaveTypes(scope: SchoolScope, clock: Clock): Promise<StoredLeaveType[]> {
  const stored = await storedTypes(scope)
  if (stored.length) return stored
  await lockSeries(scope, 'leave-types')
  const again = await storedTypes(scope)
  if (again.length) return again
  const now = clock.now().getTime()
  const values = DEFAULT_LEAVE_TYPES.map(
    (t) => sql`(${uuidv7(now)}::uuid, ${scope.schoolId}::uuid, ${t.code}, ${t.name}, ${t.paid}, ${t.quotaHalfDays},
                ${t.carryForwardMaxHalfDays}, ${t.sortOrder})`,
  )
  await scope.tx.execute(sql`
    INSERT INTO leave_types (id, school_id, code, name, paid, quota_half_days, carry_forward_max_half_days, sort_order)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT ON CONSTRAINT leave_types_one_per_code DO NOTHING`)
  return storedTypes(scope)
}

// ── The year and the calendar ───────────────────────────────────────────────────────────────────────────────────────

export interface YearRow extends ApiAcademicYear {
  id: string
}

/** The academic year a date falls in, or null when the school has none for it. */
export async function yearContaining({ tx }: SchoolScope, date: string): Promise<YearRow | null> {
  const { rows } = await tx.execute<{ id: string; label: string; starts_on: string; ends_on: string }>(sql`
    SELECT id, label, starts_on::text AS starts_on, ends_on::text AS ends_on FROM academic_years
     WHERE starts_on <= ${date}::date AND ends_on >= ${date}::date ORDER BY starts_on DESC LIMIT 1`)
  const r = rows[0]
  return r ? { id: r.id, label: r.label, startsOn: r.starts_on, endsOn: r.ends_on } : null
}

export async function yearById({ tx }: SchoolScope, id: string): Promise<YearRow | null> {
  const { rows } = await tx.execute<{ id: string; label: string; starts_on: string; ends_on: string }>(sql`
    SELECT id, label, starts_on::text AS starts_on, ends_on::text AS ends_on FROM academic_years WHERE id = ${id}`)
  const r = rows[0]
  return r ? { id: r.id, label: r.label, startsOn: r.starts_on, endsOn: r.ends_on } : null
}

/** The holiday list's entries overlapping two dates, in date order. */
export async function holidaysBetween({ tx }: SchoolScope, from: string, to: string): Promise<ApiHoliday[]> {
  const { rows } = await tx.execute<{
    id: string
    starts_on: string
    ends_on: string
    name: string
    kind: HolidayKind
  }>(
    sql`SELECT id, starts_on::text AS starts_on, ends_on::text AS ends_on, name, kind FROM holidays
         WHERE starts_on <= ${to}::date AND ends_on >= ${from}::date ORDER BY starts_on, name, id`,
  )
  return rows.map((r) => ({
    id: r.id,
    date: r.starts_on,
    endDate: r.ends_on === r.starts_on ? null : r.ends_on,
    name: r.name,
    kind: r.kind,
  }))
}

/** The weekdays the school works in a year (the timetable's settings; Monday to Saturday until they are saved). */
export async function workingDaysOf({ tx }: SchoolScope, yearId: string): Promise<number[]> {
  const { rows } = await tx.execute<{ working_days: number[] }>(
    sql`SELECT working_days FROM timetable_settings WHERE academic_year_id = ${yearId}`,
  )
  const days = rows[0]?.working_days ?? DEFAULT_TIMETABLE_SETTINGS.workingDays
  return days.map(Number).sort((a, b) => a - b)
}

export interface YearCalendar {
  workingDays: number[]
  holidays: ApiHoliday[]
}

/** What a day count in `year` is made on: its working weekdays and every holiday in it. */
export async function calendarOf(scope: SchoolScope, year: YearRow): Promise<YearCalendar> {
  return {
    workingDays: await workingDaysOf(scope, year.id),
    holidays: await holidaysBetween(scope, year.startsOn, year.endsOn),
  }
}

/** The school's day: the IST date, or the demo school's fixed day (its data was seeded from the mock around it). */
export async function hrToday(scope: SchoolScope, clock: Clock): Promise<string> {
  return (await schoolDay(scope, clock)).today
}

/** The year, day, types and calendar a response's counts and balances are measured against (the year of today). */
export async function leaveContext(
  scope: SchoolScope,
  clock: Clock,
): Promise<{ context: ApiLeaveContext; year: YearRow | null; types: LeaveTypeRow[] }> {
  const today = await hrToday(scope, clock)
  const year = await yearContaining(scope, today)
  const types = await leaveTypesOf(scope)
  const calendar = year
    ? await calendarOf(scope, year)
    : { workingDays: [...DEFAULT_TIMETABLE_SETTINGS.workingDays], holidays: [] }
  return {
    context: {
      year: year ? { label: year.label, startsOn: year.startsOn, endsOn: year.endsOn } : null,
      today,
      types: types.map(toApiType),
      calendar,
    },
    year,
    types,
  }
}

/** Who writes: their account, their staff record here when they have one, and the name to record. */
export interface HrActor {
  userId: string
  staffId: string | null
  name: string
}

/** The actor for a write: their staff record's name when they have one, else the name on their account. */
export async function hrActor({ tx }: SchoolScope, userId: string, accountName: string): Promise<HrActor> {
  const { rows } = await tx.execute<{ id: string; name: string }>(
    sql`SELECT id, name FROM staff WHERE user_id = ${userId} ORDER BY id LIMIT 1`,
  )
  if (rows[0]) return { userId, staffId: rows[0].id, name: rows[0].name }
  return { userId, staffId: null, name: accountName.trim() || 'School office' }
}
