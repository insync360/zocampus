// HR → Holidays (Prompt 28; PRD HR-1): the school's ONE holiday list (the holidays table of migration 0008), which
// attendance skips, the calendar shows and leave day counts leave out. HR adds, changes and removes entries here; a
// holiday added from Communication → Calendar lands in the same table.
//
// A change to the list changes what approved leave costs: a day that becomes a holiday is no longer leave, and a day
// that becomes a working day again is. So every change runs under the calendar's lock (no day count is made while it
// is in flight) and counts the affected requests again in the same transaction (leave.ts recountLeave): their days are
// rewritten and the ledger gets a recount entry for the difference.
import { sql } from 'drizzle-orm'
import {
  HOLIDAY_MAX_SPAN_DAYS,
  type ApiHoliday,
  type ApiHolidayList,
  type HolidayBody,
  type HolidayKind,
} from '@shared/hr'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { mapConstraintErrors } from '../people/common'
import {
  holidaysBetween,
  hrToday,
  lockCalendarForChange,
  workingDaysOf,
  yearContaining,
  type HrActor,
  type YearRow,
} from './common'
import { recountLeave } from './leave'

const DAY_MS = 86_400_000
const span = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS

/** The current academic year's holidays and working weekdays (the year of the school's day). */
export async function listHolidays(scope: SchoolScope, clock: Clock): Promise<ApiHolidayList> {
  const year = await yearContaining(scope, await hrToday(scope, clock))
  if (!year) throw new AppError('conflict', 'Set up the academic year first.')
  return {
    year: { label: year.label, startsOn: year.startsOn, endsOn: year.endsOn },
    workingDays: await workingDaysOf(scope, year.id),
    holidays: await holidaysBetween(scope, year.startsOn, year.endsOn),
  }
}

interface HolidayRow extends Record<string, unknown> {
  id: string
  academic_year_id: string
  starts_on: string
  ends_on: string
  name: string
  kind: HolidayKind
}

const toHoliday = (r: HolidayRow): ApiHoliday => ({
  id: r.id,
  date: r.starts_on,
  endDate: r.ends_on === r.starts_on ? null : r.ends_on,
  name: r.name,
  kind: r.kind,
})

async function holidayById({ tx }: SchoolScope, id: string): Promise<HolidayRow | null> {
  const { rows } = await tx.execute<HolidayRow>(sql`
    SELECT id, academic_year_id, starts_on::text AS starts_on, ends_on::text AS ends_on, name, kind
      FROM holidays WHERE id = ${id} FOR UPDATE`)
  return rows[0] ?? null
}

/** The body's dates, checked: in order, not too long, and inside one of the school's academic years. */
async function datesOf(scope: SchoolScope, body: HolidayBody): Promise<{ from: string; to: string; year: YearRow }> {
  const from = body.date
  const to = body.endDate && body.endDate !== body.date ? body.endDate : body.date
  if (to < from) throw new AppError('bad_request', 'The last day is before the first.')
  if (span(from, to) > HOLIDAY_MAX_SPAN_DAYS) {
    throw new AppError('bad_request', `A holiday runs at most ${HOLIDAY_MAX_SPAN_DAYS} days.`)
  }
  const year = await yearContaining(scope, from)
  if (!year || to > year.endsOn) {
    throw new AppError('bad_request', 'Pick dates inside one of the school’s academic years (April to March).')
  }
  return { from, to, year }
}

const DUPLICATE = { holidays_school_id_academic_year_id_starts_on_name_key: 'That holiday is already on the list.' }

export async function addHoliday(
  scope: SchoolScope,
  clock: Clock,
  body: HolidayBody,
  actor: HrActor,
): Promise<{ holiday: ApiHoliday; recounted: number; overdrawn: number }> {
  await lockCalendarForChange(scope)
  const { from, to, year } = await datesOf(scope, body)
  const id = uuidv7(clock.now().getTime())
  // ON CONFLICT rather than a caught error: a refused insert would abort the transaction's later statements.
  const inserted = await scope.tx.execute(sql`
    INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${year.id}::uuid, ${from}::date, ${to}::date, ${body.name.trim()},
            ${body.kind})
    ON CONFLICT (school_id, academic_year_id, starts_on, name) DO NOTHING`)
  if (!inserted.rowCount) throw new AppError('conflict', 'That holiday is already on the list.')
  const { changed: recounted, overdrawn } = await recountLeave(scope, clock, { from, to }, actor)
  return {
    holiday: { id, date: from, endDate: to === from ? null : to, name: body.name.trim(), kind: body.kind },
    recounted,
    overdrawn,
  }
}

export async function updateHoliday(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  body: HolidayBody,
  actor: HrActor,
): Promise<{ before: ApiHoliday; holiday: ApiHoliday; recounted: number; overdrawn: number }> {
  await lockCalendarForChange(scope)
  const row = await holidayById(scope, id)
  if (!row) throw new AppError('not_found', 'No such holiday.')
  const { from, to, year } = await datesOf(scope, body)
  if (year.id !== row.academic_year_id) {
    throw new AppError('bad_request', 'A holiday stays in its academic year. Remove it and add it in the other year.')
  }
  await mapConstraintErrors(
    () =>
      scope.tx.execute(sql`
        UPDATE holidays SET starts_on = ${from}::date, ends_on = ${to}::date, name = ${body.name.trim()},
               kind = ${body.kind}
         WHERE id = ${id}`),
    DUPLICATE,
  )
  const dates = [row.starts_on, row.ends_on, from, to].sort()
  const { changed: recounted, overdrawn } = await recountLeave(scope, clock, { from: dates[0]!, to: dates[3]! }, actor)
  return {
    before: toHoliday(row),
    holiday: { id, date: from, endDate: to === from ? null : to, name: body.name.trim(), kind: body.kind },
    recounted,
    overdrawn,
  }
}

export async function removeHoliday(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  actor: HrActor,
): Promise<{ holiday: ApiHoliday; recounted: number; overdrawn: number }> {
  await lockCalendarForChange(scope)
  const row = await holidayById(scope, id)
  if (!row) throw new AppError('not_found', 'No such holiday.')
  await scope.tx.execute(sql`DELETE FROM holidays WHERE id = ${id}`)
  const { changed: recounted, overdrawn } = await recountLeave(
    scope,
    clock,
    { from: row.starts_on, to: row.ends_on },
    actor,
  )
  return { holiday: toHoliday(row), recounted, overdrawn }
}
