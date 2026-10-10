// Writing the timetable (Prompt 12; PRD ATT-7). Each function runs inside the request's withSchool transaction (the
// route adds the idempotency record and the audit entry in the same transaction). Saves that read the week and then
// change it take a per-school advisory lock first, so two saves can't both pass the clash check and then collide; the
// database's unique indexes are the last line (mapped to the same 409).
import { sql } from 'drizzle-orm'
import {
  applyCellChanges,
  duplicateCells,
  findClashes,
  settingsProblems,
  weekdayOf,
  type ApiSubjectTeacher,
  type CellKey,
  type CellsBody,
  type Lesson,
  type NewSubstitutionBody,
  type SubjectTeacherBody,
  type TimetableSettingsBody,
} from '@shared/timetable'
import type { SchoolScope } from '../db/school-scope'
import { lockStaffLeave } from '../hr/common'
import { AppError } from '../lib/errors'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import { lockSeries, pgErrorCode, type CurrentYear } from '../people/common'
import { activeTeachers, readSections, readSettings, readSubjects, readWeek, requireSection } from './read'

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "Thu P6": a cell's name in audit entries and messages. */
export const cellName = (c: { day: number; period: number }) => `${DAY[c.day]} P${c.period}`

/**
 * Cover is assigned and sent for today or later. The demo school alone works on its fixed day (10 Sep 2026, in the
 * past), so its demo flows keep working.
 */
export async function refusePastDate(scope: SchoolScope, date: string, clock: Clock): Promise<void> {
  if (date >= clock.todayIST()) return
  const { rows } = await scope.tx.execute<{ is_demo: boolean }>(sql`SELECT is_demo FROM schools`)
  if (rows[0]?.is_demo) return
  throw new AppError('bad_request', 'That date has passed. Choose today or a later date.')
}

/** One timetable write at a time per school. */
export const lockTimetable = (scope: SchoolScope) => lockSeries(scope, 'timetable')

const clashError = (details: unknown) =>
  new AppError('timetable_clash', 'A teacher would be in two classes at the same time.', { details })

/** Runs a write, turning the teacher-clash unique index into the same 409 the rule gives. */
async function guardClash<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (pgErrorCode(error) === '23505') throw clashError([])
    throw error
  }
}

async function requireSubjects(scope: SchoolScope, ids: readonly string[]): Promise<void> {
  const known = new Set((await readSubjects(scope)).map((s) => s.id))
  if (ids.some((id) => !known.has(id))) throw new AppError('not_found', 'There is no such subject.')
}

async function requireTeachers(scope: SchoolScope, ids: readonly string[]): Promise<void> {
  const unique = [...new Set(ids)]
  const active = await activeTeachers(scope, unique)
  if (unique.some((id) => !active.has(id))) {
    throw new AppError('conflict', 'Only teaching staff who are still with the school can take a lesson.')
  }
}

export interface CellsResult {
  /** The sections the save touched. */
  sectionIds: string[]
  before: Lesson[]
  after: Lesson[]
}

/** Writes and clears cells in one save, refusing any clash the save would make. */
export async function saveCells(
  scope: SchoolScope,
  year: CurrentYear,
  body: CellsBody,
  today: string,
): Promise<CellsResult> {
  const { tx } = scope
  if (duplicateCells(body.cells).length) throw new AppError('bad_request', 'A period appears twice in one save.')
  await lockTimetable(scope)
  const sectionIds = [...new Set([...body.cells, ...body.clear].map((c) => c.sectionId))]
  const sections = await readSections(scope, year.id, sectionIds)
  if (sections.length !== sectionIds.length) throw new AppError('not_found', 'There is no such section this year.')
  await requireSubjects(scope, [...new Set(body.cells.map((c) => c.subjectId))])
  await requireTeachers(
    scope,
    body.cells.map((c) => c.teacherId),
  )
  const { settings } = await readSettings(scope, year.id)
  const outside = body.cells.find((c) => c.period > settings.periodsPerDay || !settings.workingDays.includes(c.day))
  if (outside) throw new AppError('bad_request', `${cellName(outside)} is outside the school day in Settings.`)

  const week = await readWeek(scope, year.id)
  const cells: Lesson[] = body.cells.map((c) => ({ ...c, room: c.room ?? null }))
  const next = applyCellChanges(week, { cells, clear: body.clear })
  const touched: CellKey[] = [...body.cells, ...body.clear]
  const clashes = findClashes(next, touched)
  if (clashes.length) throw clashError(clashes)
  // A new lesson must not land on a teacher's cover already assigned for an upcoming date of that weekday.
  if (cells.length) {
    const wanted = cells.map((c) => sql`(${c.teacherId}::uuid, ${c.day}::int, ${c.period}::smallint)`)
    const { rows: covering } = await tx.execute<{ teacher: string; day: number; period: number }>(sql`
      SELECT substitute_id AS teacher, extract(isodow FROM on_date)::int AS day, period FROM substitutions
       WHERE on_date >= ${today}::date
         AND (substitute_id, extract(isodow FROM on_date)::int, period) IN (${sql.join(wanted, sql`, `)})
       LIMIT 1`)
    const hit = covering[0]
    if (hit) {
      throw new AppError(
        'conflict',
        `That teacher is covering a class in ${cellName({ day: Number(hit.day), period: Number(hit.period) })} on an upcoming date. Remove that cover first.`,
      )
    }
  }

  const key = (c: CellKey) => `${c.sectionId}|${c.day}|${c.period}`
  const touchedKeys = new Set(touched.map(key))
  const before = week.filter((l) => touchedKeys.has(key(l)))
  await guardClash(async () => {
    if (touched.length) {
      const refs = touched.map((c) => sql`(${c.sectionId}::uuid, ${c.day}::smallint, ${c.period}::smallint)`)
      await tx.execute(sql`DELETE FROM timetable_slots WHERE (section_id, day, period) IN (${sql.join(refs, sql`, `)})`)
    }
    if (cells.length) {
      const rows = cells.map(
        (c) =>
          sql`(${uuidv7()}::uuid, ${scope.schoolId}::uuid, ${year.id}::uuid, ${c.sectionId}::uuid, ${c.day}, ${c.period},
               ${c.subjectId}::uuid, ${c.teacherId}::uuid, ${c.room ?? null})`,
      )
      await tx.execute(sql`
        INSERT INTO timetable_slots (id, school_id, academic_year_id, section_id, day, period, subject_id, teacher_id, room)
        VALUES ${sql.join(rows, sql`, `)}`)
    }
  })
  return { sectionIds, before, after: cells }
}

/** Sets (or, with teacherId null, removes) who teaches a subject in a section. Returns the value before and after. */
export async function setSubjectTeacher(
  scope: SchoolScope,
  year: CurrentYear,
  body: SubjectTeacherBody,
): Promise<{ before: string | null; after: ApiSubjectTeacher | null }> {
  const { tx } = scope
  await requireSection(scope, year.id, body.sectionId)
  await requireSubjects(scope, [body.subjectId])
  if (body.teacherId) await requireTeachers(scope, [body.teacherId])
  const { rows } = await tx.execute<{ teacher_id: string }>(sql`
    SELECT teacher_id FROM subject_teachers WHERE section_id = ${body.sectionId} AND subject_id = ${body.subjectId}`)
  const before = rows[0]?.teacher_id ?? null
  if (body.teacherId) {
    await tx.execute(sql`
      INSERT INTO subject_teachers (school_id, section_id, subject_id, teacher_id)
      VALUES (${scope.schoolId}, ${body.sectionId}, ${body.subjectId}, ${body.teacherId})
      ON CONFLICT (school_id, section_id, subject_id) DO UPDATE SET teacher_id = excluded.teacher_id`)
    return { before, after: { sectionId: body.sectionId, subjectId: body.subjectId, teacherId: body.teacherId } }
  }
  await tx.execute(
    sql`DELETE FROM subject_teachers WHERE section_id = ${body.sectionId} AND subject_id = ${body.subjectId}`,
  )
  return { before, after: null }
}

/** Saves the builder's settings for the year (400 with the problems when they don't add up). */
export async function saveSettings(
  scope: SchoolScope,
  year: CurrentYear,
  settings: TimetableSettingsBody,
  userId: string,
): Promise<{ before: TimetableSettingsBody; after: TimetableSettingsBody }> {
  const problems = settingsProblems(settings)
  if (problems.length) throw new AppError('bad_request', problems[0]!, { details: problems })
  const { settings: before } = await readSettings(scope, year.id)
  const days = [...settings.workingDays].sort((a, b) => a - b)
  const bells = settings.bells.map(({ period, startTime, endTime }) => ({ period, startTime, endTime }))
  await scope.tx.execute(sql`
    INSERT INTO timetable_settings (school_id, academic_year_id, periods_per_day, bells, lunch_after, lunch_starts,
                                    lunch_ends, working_days, updated_by)
    VALUES (${scope.schoolId}, ${year.id}, ${settings.periodsPerDay}, ${JSON.stringify(bells)}::jsonb,
            ${settings.lunchAfter}, ${settings.lunch.startTime}::time, ${settings.lunch.endTime}::time,
            ${sql.param(days)}::smallint[], ${userId})
    ON CONFLICT (school_id, academic_year_id) DO UPDATE
       SET periods_per_day = excluded.periods_per_day, bells = excluded.bells, lunch_after = excluded.lunch_after,
           lunch_starts = excluded.lunch_starts, lunch_ends = excluded.lunch_ends,
           working_days = excluded.working_days, updated_by = excluded.updated_by`)
  return { before, after: { ...settings, bells, workingDays: days } }
}

export interface AssignResult {
  id: string
  /** The substitute it replaced, if the lesson already had one that day. */
  replaced: string | null
  absentTeacherId: string
  subjectId: string
}

/**
 * Assigns a substitute to one lesson on one date (replacing an earlier one). The substitute must be a teacher who is
 * free then: not teaching that period, not already covering it, and not away that day (being covered themselves, or
 * on approved leave for the whole day: Prompt 28).
 */
export async function assignSubstitute(
  scope: SchoolScope,
  year: CurrentYear,
  body: NewSubstitutionBody,
  ctx: { clock: Clock; userId: string },
): Promise<AssignResult> {
  const { tx } = scope
  const day = weekdayOf(body.date)
  if (day === 0) throw new AppError('bad_request', 'School is closed on Sundays.')
  if (body.date < year.startsOn || body.date > year.endsOn) {
    throw new AppError('bad_request', `Choose a date in the ${year.label} academic year.`)
  }
  await refusePastDate(scope, body.date, ctx.clock)
  await lockTimetable(scope)
  // Prompt 28: the substitute's leave lock, so an approval of their leave for this day and this assignment can't both
  // go through (each checks the other under it). Taken after the timetable's lock; leave never takes the timetable's.
  await lockStaffLeave(scope, body.substituteId)
  await requireSection(scope, year.id, body.sectionId)
  const { rows: lessons } = await tx.execute<{ subject_id: string; teacher_id: string }>(sql`
    SELECT subject_id, teacher_id FROM timetable_slots
     WHERE academic_year_id = ${year.id} AND section_id = ${body.sectionId} AND day = ${day} AND period = ${body.period}`)
  const lesson = lessons[0]
  if (!lesson) throw new AppError('not_found', 'There is no lesson in that period.')
  if (body.substituteId === lesson.teacher_id) {
    throw new AppError('conflict', 'A teacher can’t cover their own lesson.')
  }
  await requireTeachers(scope, [body.substituteId])

  const { rows: busy } = await tx.execute<{ why: string }>(sql`
    SELECT 'teaching' AS why FROM timetable_slots
     WHERE academic_year_id = ${year.id} AND teacher_id = ${body.substituteId} AND day = ${day} AND period = ${body.period}
    UNION ALL
    SELECT 'covering' FROM substitutions
     WHERE on_date = ${body.date}::date AND period = ${body.period} AND substitute_id = ${body.substituteId}
       AND NOT (section_id = ${body.sectionId})
    UNION ALL
    SELECT 'away' FROM substitutions WHERE on_date = ${body.date}::date AND absent_teacher_id = ${body.substituteId}
    UNION ALL
    SELECT 'absent_covers' FROM substitutions WHERE on_date = ${body.date}::date AND substitute_id = ${lesson.teacher_id}`)
  const why = busy[0]?.why
  if (why === 'teaching') throw new AppError('conflict', 'That teacher has their own class in this period.')
  if (why === 'covering')
    throw new AppError('conflict', 'That teacher is already covering another class in this period.')
  if (why === 'away') throw new AppError('conflict', 'That teacher is away that day.')
  // The other way round: the lesson's teacher can't be away that day while covering someone else that day.
  if (why === 'absent_covers') {
    throw new AppError('conflict', 'This lesson’s teacher is covering another class that day. Remove that cover first.')
  }

  // Prompt 28: a teacher on approved leave for the whole day can't cover (half a day's leave still can).
  const { rows: onLeave } = await tx.execute(sql`
    SELECT 1 FROM staff_leave_days
     WHERE staff_id = ${body.substituteId} AND leave_date = ${body.date}::date AND half_days = 2`)
  if (onLeave.length) throw new AppError('conflict', 'That teacher is on approved leave that day.')

  const { rows: existing } = await tx.execute<{ id: string; substitute_id: string }>(sql`
    SELECT id, substitute_id FROM substitutions
     WHERE on_date = ${body.date}::date AND section_id = ${body.sectionId} AND period = ${body.period}`)
  const now = ctx.clock.now()
  const id = existing[0]?.id ?? uuidv7(now.getTime())
  try {
    await tx.execute(sql`
      INSERT INTO substitutions (id, school_id, academic_year_id, on_date, section_id, period, subject_id,
                                 absent_teacher_id, substitute_id, assigned_at, assigned_by)
      VALUES (${id}, ${scope.schoolId}, ${year.id}, ${body.date}::date, ${body.sectionId}, ${body.period},
              ${lesson.subject_id}, ${lesson.teacher_id}, ${body.substituteId}, ${now.toISOString()}::timestamptz,
              ${ctx.userId})
      ON CONFLICT (school_id, on_date, section_id, period) DO UPDATE
         SET subject_id = excluded.subject_id, absent_teacher_id = excluded.absent_teacher_id,
             substitute_id = excluded.substitute_id, assigned_at = excluded.assigned_at,
             assigned_by = excluded.assigned_by, notified_at = NULL`)
  } catch (error) {
    if (pgErrorCode(error) === '23505') {
      throw new AppError('conflict', 'That teacher is already covering another class in this period.')
    }
    throw error
  }
  return {
    id,
    replaced: existing[0]?.substitute_id ?? null,
    absentTeacherId: lesson.teacher_id,
    subjectId: lesson.subject_id,
  }
}

/** Removes a substitution (404 if there is none). Returns what it was. */
export async function removeSubstitute(
  { tx }: SchoolScope,
  id: string,
): Promise<{ date: string; sectionId: string; period: number; substituteId: string }> {
  const { rows } = await tx.execute<{ date: string; section_id: string; period: number; substitute_id: string }>(sql`
    DELETE FROM substitutions WHERE id = ${id}
    RETURNING on_date::text AS date, section_id, period, substitute_id`)
  const row = rows[0]
  if (!row) throw new AppError('not_found', 'There is no such substitution.')
  return { date: row.date, sectionId: row.section_id, period: Number(row.period), substituteId: row.substitute_id }
}

export interface CoverToSend {
  substituteId: string
  name: string
  phone: string | null
  email: string | null
  /** "P6 10-A Mathematics (for Priya Sharma)" */
  lines: string[]
}

/** Marks a date's unsent substitutions as sent, and returns one entry per substitute to tell. */
export async function markNotified(
  scope: SchoolScope,
  date: string,
  now: Date,
): Promise<{ periods: number; people: CoverToSend[] }> {
  const { rows } = await scope.tx.execute<{
    substitute_id: string
    name: string
    phone: string | null
    email: string | null
    period: number
    section: string
    subject: string
    absent: string
  }>(sql`
    WITH sent AS (
      -- Only cover whose substitute can be reached (a phone or an email); the rest stay "not sent".
      UPDATE substitutions sub SET notified_at = ${now.toISOString()}::timestamptz
       WHERE sub.on_date = ${date}::date AND sub.notified_at IS NULL
         AND EXISTS (SELECT 1 FROM staff st WHERE st.school_id = sub.school_id AND st.id = sub.substitute_id
                        AND (st.phone IS NOT NULL OR st.email IS NOT NULL))
      RETURNING substitute_id, absent_teacher_id, section_id, subject_id, period
    )
    SELECT sent.substitute_id, sub.name, sub.phone, sub.email, sent.period,
           c.name || '-' || s.name AS section, subj.name AS subject, away.name AS absent
      FROM sent
      JOIN staff sub ON sub.school_id = ${scope.schoolId} AND sub.id = sent.substitute_id
      JOIN staff away ON away.school_id = ${scope.schoolId} AND away.id = sent.absent_teacher_id
      JOIN sections s ON s.school_id = ${scope.schoolId} AND s.id = sent.section_id
      JOIN classes c ON c.school_id = s.school_id AND c.id = s.class_id
      JOIN subjects subj ON subj.school_id = ${scope.schoolId} AND subj.id = sent.subject_id
     ORDER BY sub.name, sent.period`)
  const people = new Map<string, CoverToSend>()
  for (const r of rows) {
    const person = people.get(r.substitute_id) ?? {
      substituteId: r.substitute_id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      lines: [],
    }
    person.lines.push(`P${r.period} ${r.section} ${r.subject} (for ${r.absent})`)
    people.set(r.substitute_id, person)
  }
  return { periods: rows.length, people: [...people.values()] }
}

/** The lessons of `sectionIds`, keyed "Thu P6", for an audit entry. */
export function cellsForAudit(lessons: readonly Lesson[], sectionId: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const l of lessons.filter((x) => x.sectionId === sectionId)) {
    out[cellName(l)] = { subjectId: l.subjectId, teacherId: l.teacherId, room: l.room ?? null }
  }
  return out
}
