// Reading the timetable (Prompt 12; PRD ATT-7). Every function takes a SchoolScope, so it runs inside withSchool and
// RLS keeps it to the session's school. Lessons belong to the current academic year. A fixed number of statements per
// call whatever the school's size (no per-row queries).
import { sql, type SQL } from 'drizzle-orm'
import {
  DEFAULT_TIMETABLE_SETTINGS,
  type ApiSubjectTeacher,
  type ApiSubstitution,
  type ApiTimetableSlot,
  type Bell,
  type Lesson,
  type TimetableDay,
  type TimetableSection,
  type TimetableSettingsBody,
  type TimetableSubject,
  type TimetableTeacher,
} from '@shared/timetable'
import type { SchoolScope } from '../db/school-scope'
import { currentYear, uuidArray, type CurrentYear } from '../people/common'
import { AppError } from '../lib/errors'

/** The current academic year; a school without one has no timetable to read or write yet. */
export async function requireYear(scope: SchoolScope): Promise<CurrentYear> {
  const year = await currentYear(scope)
  if (!year) throw new AppError('conflict', 'Set up the academic year first.')
  return year
}

const hhmm = (t: string) => t.slice(0, 5)

/** An interface as a plain row type (pg rows are records). */
type Row<T> = { [K in keyof T]: T[K] }

/** The builder's settings for the year, or the defaults when none are saved. */
export async function readSettings(
  { tx }: SchoolScope,
  yearId: string,
): Promise<{ settings: TimetableSettingsBody; saved: boolean }> {
  const { rows } = await tx.execute<{
    periods_per_day: number
    bells: Bell[]
    lunch_after: number
    lunch_starts: string
    lunch_ends: string
    working_days: number[]
  }>(sql`SELECT periods_per_day, bells, lunch_after, lunch_starts::text, lunch_ends::text, working_days
           FROM timetable_settings WHERE academic_year_id = ${yearId}`)
  const row = rows[0]
  if (!row) return { settings: structuredClone(DEFAULT_TIMETABLE_SETTINGS), saved: false }
  return {
    saved: true,
    settings: {
      periodsPerDay: row.periods_per_day,
      bells: row.bells.map((b) => ({ period: b.period, startTime: b.startTime, endTime: b.endTime })),
      lunchAfter: row.lunch_after,
      lunch: { startTime: hhmm(row.lunch_starts), endTime: hhmm(row.lunch_ends) },
      workingDays: row.working_days.map(Number).sort((a, b) => a - b) as TimetableDay[],
    },
  }
}

/** The school's bell schedule (bell_periods), or the builder's timings when the school has none. */
export async function readBells({ tx }: SchoolScope, fallback: () => Promise<Bell[]>): Promise<Bell[]> {
  const { rows } = await tx.execute<{ period: number; starts_at: string; ends_at: string }>(
    sql`SELECT period, starts_at::text, ends_at::text FROM bell_periods ORDER BY period`,
  )
  if (!rows.length) return fallback()
  return rows.map((r) => ({ period: r.period, startTime: hhmm(r.starts_at), endTime: hhmm(r.ends_at) }))
}

/** Bells for the year: the school's schedule, else the builder's settings. */
export async function bellsFor(scope: SchoolScope, yearId: string): Promise<Bell[]> {
  return readBells(scope, async () => (await readSettings(scope, yearId)).settings.bells)
}

type SlotRow = Omit<ApiTimetableSlot, 'startTime' | 'endTime'>

const SLOT_COLUMNS = sql`t.id, t.section_id AS "sectionId", t.day, t.period, t.subject_id AS "subjectId",
  t.teacher_id AS "teacherId", coalesce(t.room, s.room) AS room`
const SLOT_FROM = sql`timetable_slots t JOIN sections s ON s.school_id = t.school_id AND s.id = t.section_id`

/** Lessons of the year matching `where` (columns of timetable_slots as `t`), with their times from `bells`. */
export async function readSlots(
  { tx }: SchoolScope,
  yearId: string,
  bells: readonly Bell[],
  where: SQL = sql`true`,
): Promise<ApiTimetableSlot[]> {
  const { rows } = await tx.execute<SlotRow>(sql`
    SELECT ${SLOT_COLUMNS} FROM ${SLOT_FROM}
     WHERE t.academic_year_id = ${yearId} AND ${where}
     ORDER BY t.section_id, t.day, t.period`)
  return withTimes(rows, bells)
}

function withTimes(rows: SlotRow[], bells: readonly Bell[]): ApiTimetableSlot[] {
  const byPeriod = new Map(bells.map((b) => [b.period, b] as const))
  return rows.map((r) => ({
    ...r,
    day: Number(r.day) as TimetableDay,
    period: Number(r.period),
    startTime: byPeriod.get(Number(r.period))?.startTime ?? '',
    endTime: byPeriod.get(Number(r.period))?.endTime ?? '',
  }))
}

/** The year's week as plain lessons (for the clash and free-teacher rules). */
export async function readWeek({ tx }: SchoolScope, yearId: string): Promise<(Lesson & { id: string })[]> {
  const { rows } = await tx.execute<Row<Lesson & { id: string }>>(sql`
    SELECT id, section_id AS "sectionId", day, period, subject_id AS "subjectId", teacher_id AS "teacherId", room
      FROM timetable_slots WHERE academic_year_id = ${yearId}`)
  return rows.map((r) => ({ ...r, day: Number(r.day), period: Number(r.period) }))
}

/** Subject teachers of the year's sections (optionally one section's). */
export async function readSubjectTeachers(
  { tx }: SchoolScope,
  yearId: string,
  sectionId?: string,
): Promise<ApiSubjectTeacher[]> {
  const { rows } = await tx.execute<Row<ApiSubjectTeacher>>(sql`
    SELECT m.section_id AS "sectionId", m.subject_id AS "subjectId", m.teacher_id AS "teacherId"
      FROM subject_teachers m
      JOIN sections s ON s.school_id = m.school_id AND s.id = m.section_id
     WHERE s.academic_year_id = ${yearId} ${sectionId ? sql`AND m.section_id = ${sectionId}` : sql``}
     ORDER BY m.section_id, m.subject_id`)
  return rows
}

const SUBSTITUTION_COLUMNS = sql`id, on_date::text AS date, section_id AS "sectionId", period,
  subject_id AS "subjectId", absent_teacher_id AS "absentTeacherId", substitute_id AS "substituteId",
  to_char(assigned_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS "assignedAt", notified_at IS NOT NULL AS notified`

/** Substitutions from `from` to `to` (inclusive), matching `where`. */
export async function readSubstitutions(
  { tx }: SchoolScope,
  from: string,
  to: string,
  where: SQL = sql`true`,
): Promise<ApiSubstitution[]> {
  const { rows } = await tx.execute<Row<ApiSubstitution>>(sql`
    SELECT ${SUBSTITUTION_COLUMNS} FROM substitutions
     WHERE on_date BETWEEN ${from}::date AND ${to}::date AND ${where}
     ORDER BY on_date, period, section_id`)
  return rows.map((r) => ({ ...r, period: Number(r.period) }))
}

export async function readSubstitution({ tx }: SchoolScope, id: string): Promise<ApiSubstitution | null> {
  const { rows } = await tx.execute<Row<ApiSubstitution>>(
    sql`SELECT ${SUBSTITUTION_COLUMNS} FROM substitutions WHERE id = ${id}`,
  )
  const row = rows[0]
  return row ? { ...row, period: Number(row.period) } : null
}

/** The year's sections (all, or the listed ones), by class order then name. */
export async function readSections(
  { tx }: SchoolScope,
  yearId: string,
  ids?: readonly string[],
): Promise<TimetableSection[]> {
  if (ids && !ids.length) return []
  const { rows } = await tx.execute<Row<TimetableSection>>(sql`
    SELECT s.id, c.name AS "className", s.name AS "sectionName", s.room, s.class_teacher_id AS "classTeacherId"
      FROM sections s JOIN classes c ON c.school_id = s.school_id AND c.id = s.class_id
     WHERE s.academic_year_id = ${yearId} ${ids ? sql`AND s.id = ANY(${uuidArray(ids)})` : sql``}
     ORDER BY c.sort_order, c.name, s.name`)
  return rows
}

export async function readSubjects({ tx }: SchoolScope): Promise<TimetableSubject[]> {
  const { rows } = await tx.execute<Row<TimetableSubject>>(
    sql`SELECT id, name, code, short_name AS "shortName" FROM subjects ORDER BY name`,
  )
  return rows
}

/**
 * Teachers with their subjects this year (subject-teacher mappings and lessons). `ids` lists particular people (anyone
 * named on a lesson or a substitution, even if they have left); without it, every teaching staff member who hasn't
 * left.
 */
export async function readTeachers(
  { tx }: SchoolScope,
  yearId: string,
  ids?: readonly string[],
): Promise<TimetableTeacher[]> {
  if (ids && !ids.length) return []
  const who = ids ? sql`st.id = ANY(${uuidArray(ids)})` : sql`st.staff_type = 'teaching' AND st.status <> 'left'`
  const { rows } = await tx.execute<Omit<TimetableTeacher, 'subjectIds'> & { subjectIds: string[] | null }>(sql`
    WITH taught AS (
      SELECT m.teacher_id, m.subject_id
        FROM subject_teachers m JOIN sections s ON s.school_id = m.school_id AND s.id = m.section_id
       WHERE s.academic_year_id = ${yearId}
      UNION
      SELECT l.teacher_id, l.subject_id FROM timetable_slots l WHERE l.academic_year_id = ${yearId}
    )
    SELECT st.id, st.employee_id AS "employeeId", st.name, st.designation,
           (SELECT array_agg(t.subject_id ORDER BY t.subject_id) FROM taught t WHERE t.teacher_id = st.id) AS "subjectIds"
      FROM staff st
     WHERE ${who}
     ORDER BY st.name`)
  return rows.map((r) => ({ ...r, subjectIds: r.subjectIds ?? [] }))
}

/** Whether a section is one of this year's (404 otherwise). */
export async function requireSection(scope: SchoolScope, yearId: string, sectionId: string): Promise<TimetableSection> {
  const [section] = await readSections(scope, yearId, [sectionId])
  if (!section) throw new AppError('not_found', 'There is no such section this year.')
  return section
}

/** The active teaching staff among `ids` (people who can be timetabled or cover). */
export async function activeTeachers({ tx }: SchoolScope, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT id FROM staff WHERE id = ANY(${uuidArray(ids)}) AND staff_type = 'teaching' AND status <> 'left'`)
  return new Set(rows.map((r) => r.id))
}
