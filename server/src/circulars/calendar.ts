// The school calendar (Prompt 22; PRD COM-7): the calendar's own events (calendar_events) plus the school's holidays
// from the ONE holiday list (holidays, migration 0008: HR's list, which attendance skips). The calendar never keeps a
// copy of a holiday; a holiday added from Communication → Calendar goes into that list.
import { sql } from 'drizzle-orm'
import type { ApiCalendarEntry, CalendarEventBody, CalendarEventType } from '@shared/circulars'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'

const day = (v: string | Date) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10))

/** Every entry overlapping [from, to] (ISO dates), in date order. */
export async function listCalendar(
  scope: SchoolScope,
  range: { from: string; to: string },
): Promise<ApiCalendarEntry[]> {
  const { rows } = await scope.tx.execute<{
    id: string
    title: string
    starts_on: string | Date
    ends_on: string | Date
    type: CalendarEventType
    audience: string
    source: 'holiday' | 'event'
    added_here: boolean
    holiday_kind: ApiCalendarEntry['holidayKind']
  }>(sql`
    SELECT id, title, starts_on::text AS starts_on, ends_on::text AS ends_on, event_type AS type, audience,
           'event' AS source, created_by IS NOT NULL AS added_here, NULL::text AS holiday_kind
      FROM calendar_events
     WHERE starts_on <= ${range.to}::date AND ends_on >= ${range.from}::date
    UNION ALL
    SELECT id, name AS title, starts_on::text, ends_on::text, 'holiday', 'Whole school', 'holiday', FALSE, kind
      FROM holidays
     WHERE starts_on <= ${range.to}::date AND ends_on >= ${range.from}::date
     ORDER BY starts_on, title, id`)
  return rows.map((r) => {
    const date = day(r.starts_on)
    const end = day(r.ends_on)
    return {
      id: r.id,
      title: r.title,
      date,
      endDate: end === date ? null : end,
      type: r.type,
      audience: r.audience,
      source: r.source,
      addedHere: r.added_here,
      holidayKind: r.holiday_kind,
    }
  })
}

/**
 * Adds an entry: a holiday to the school's holiday list (in the academic year it falls in), anything else to the
 * calendar. Returns it.
 */
export async function addCalendarEntry(
  scope: SchoolScope,
  clock: Clock,
  input: CalendarEventBody,
  userId: string,
): Promise<ApiCalendarEntry> {
  const id = uuidv7(clock.now().getTime())
  const endDate = input.endDate && input.endDate !== input.date ? input.endDate : null
  const ends = endDate ?? input.date
  if (input.type === 'holiday') {
    const { rows: years } = await scope.tx.execute<{ id: string }>(sql`
      SELECT id FROM academic_years WHERE starts_on <= ${input.date}::date AND ends_on >= ${ends}::date
       ORDER BY starts_on DESC LIMIT 1`)
    const yearId = years[0]?.id
    if (!yearId) throw new AppError('bad_request', 'That date is outside the school’s academic years.')
    const inserted = await scope.tx.execute(sql`
      INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
      VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${yearId}::uuid, ${input.date}::date, ${ends}::date,
              ${input.title.trim()}, 'school')
      ON CONFLICT (school_id, academic_year_id, starts_on, name) DO NOTHING`)
    if (!inserted.rowCount) throw new AppError('conflict', 'That holiday is already on the list.')
    return {
      id,
      title: input.title.trim(),
      date: input.date,
      endDate,
      type: 'holiday',
      audience: 'Whole school',
      source: 'holiday',
      addedHere: true,
      holidayKind: 'school',
    }
  }
  await scope.tx.execute(sql`
    INSERT INTO calendar_events (id, school_id, title, event_type, starts_on, ends_on, audience, created_by)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${input.title.trim()}, ${input.type}, ${input.date}::date,
            ${ends}::date, ${input.audience}, ${userId}::uuid)`)
  return {
    id,
    title: input.title.trim(),
    date: input.date,
    endDate,
    type: input.type,
    audience: input.audience,
    source: 'event',
    addedHere: true,
    holidayKind: null,
  }
}
