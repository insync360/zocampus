// Homework (Prompt 24; COM-8): reading a class's or a child's homework with its figures, posting it (the parents' bell
// items in the same transaction; the push after), a parent opening it ("seen by") and ticking it done.
//
// "Seen by N of M": M is the class (active students enrolled in the section this year), N the students of the class
// at least one of whose parents has opened it (homework_reads keeps one row per guardian per child, written once), so
// a family counts once however many parents open it, however often.
import { sql } from 'drizzle-orm'
import { homeworkLink, type ApiHomework, type HomeworkCreateBody } from '@shared/learning'
import { pushLanguageOf } from '@shared/notifications'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { SchoolScope } from '../db/school-scope'
import { encodeCursor } from '../http/cursor'
import { uuidv7 } from '../lib/uuid'
import { istLocal, postedAtFor, type SchoolDay } from './common'

export type HomeworkRow = {
  id: string
  section_id: string
  subject_id: string
  teacher_id: string
  title: string
  description: string
  due_on: string
  posted_on: string
  posted_at: Date | string
  attachment_name: string | null
  attachment_key: string | null
  attachment_type: string | null
  attachment_size: number | null
}

const COLUMNS = sql`h.id, h.section_id, h.subject_id, h.teacher_id, h.title, h.description, h.due_on::text AS due_on,
  h.posted_on::text AS posted_on, h.posted_at, h.attachment_name, h.attachment_key, h.attachment_type, h.attachment_size`

/** A page of a homework list: newest first, keyset on (posted_at, id). */
export interface HomeworkPage {
  limit: number
  cursor?: { time: string; id: string }
}

type PageKey = { page_time: string }
/** posted_at as Postgres's exact text (microseconds), so a page resumes exactly (http/cursor.ts). */
const PAGE_KEY = sql`to_char(h.posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_time`
const after = (page: HomeworkPage) =>
  page.cursor ? sql`AND (h.posted_at, h.id) < (${page.cursor.time}::timestamptz, ${page.cursor.id}::uuid)` : sql``

function cut<T extends PageKey & { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit)
  const last = items[items.length - 1]
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.page_time, last.id) : null }
}

export function toApiHomework(row: HomeworkRow): ApiHomework {
  return {
    id: row.id,
    sectionId: row.section_id,
    subjectId: row.subject_id,
    teacherId: row.teacher_id,
    title: row.title,
    description: row.description,
    dueDate: row.due_on,
    postedAt: istLocal(new Date(row.posted_at)),
    attachment: row.attachment_name
      ? {
          fileName: row.attachment_name,
          contentType: row.attachment_type,
          sizeBytes: row.attachment_size,
          hasFile: row.attachment_key !== null,
        }
      : null,
  }
}

export async function getHomeworkRow({ tx }: SchoolScope, id: string): Promise<HomeworkRow | null> {
  const { rows } = await tx.execute<HomeworkRow>(sql`SELECT ${COLUMNS} FROM homework h WHERE h.id = ${id}`)
  return rows[0] ?? null
}

/** A section's active students this year (the class "seen by" counts against). */
export async function classSize({ tx }: SchoolScope, sectionId: string): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(DISTINCT e.student_id)::int AS n
      FROM enrolments e
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
      JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id AND s.status = 'active'
     WHERE e.section_id = ${sectionId} AND e.status = 'active'`)
  return rows[0]?.n ?? 0
}

/**
 * A section's homework, newest first, with the staff's figures: seen by (families of the class who opened it), the
 * class size, and the students whose parents ticked it done.
 */
export async function sectionHomework(
  scope: SchoolScope,
  sectionId: string,
  subjectId: string | undefined,
  page: HomeworkPage,
): Promise<{ homework: ApiHomework[]; nextCursor: string | null }> {
  const { rows } = await scope.tx.execute<HomeworkRow & PageKey & { seen: number; done_ids: string[] | null }>(sql`
    WITH class AS (
      SELECT DISTINCT e.student_id
        FROM enrolments e
        JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
        JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id AND s.status = 'active'
       WHERE e.section_id = ${sectionId} AND e.status = 'active'
    )
    SELECT ${COLUMNS}, ${PAGE_KEY},
           (SELECT count(DISTINCT r.student_id)::int FROM homework_reads r
             WHERE r.homework_id = h.id AND r.student_id IN (SELECT student_id FROM class)) AS seen,
           (SELECT array_agg(d.student_id ORDER BY d.student_id) FROM homework_done d
             WHERE d.homework_id = h.id AND d.student_id IN (SELECT student_id FROM class)) AS done_ids
      FROM homework h
     WHERE h.section_id = ${sectionId} ${subjectId ? sql`AND h.subject_id = ${subjectId}` : sql``} ${after(page)}
     ORDER BY h.posted_at DESC, h.id DESC
     LIMIT ${page.limit + 1}`)
  const total = await classSize(scope, sectionId)
  const { items, nextCursor } = cut(rows, page.limit)
  return {
    homework: items.map((r) => ({ ...toApiHomework(r), seen: r.seen, total, doneStudentIds: r.done_ids ?? [] })),
    nextCursor,
  }
}

/** The student's section this year (active enrolment), or null. */
export async function studentSection({ tx }: SchoolScope, studentId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ section_id: string }>(sql`
    SELECT e.section_id FROM enrolments e
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
      JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id AND s.status = 'active'
     WHERE e.student_id = ${studentId} AND e.status = 'active'
     LIMIT 1`)
  return rows[0]?.section_id ?? null
}

/** Whether the student is this school's (row-level security hides every other school's). */
export async function studentExists({ tx }: SchoolScope, studentId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`SELECT 1 FROM students WHERE id = ${studentId}`)
  return rows.length > 0
}

/** A child's homework (their section's), newest first, each with whether the child's parents ticked it done. */
export async function childHomework(
  scope: SchoolScope,
  studentId: string,
  sectionId: string,
  page: HomeworkPage,
): Promise<{ homework: ApiHomework[]; nextCursor: string | null }> {
  const { rows } = await scope.tx.execute<HomeworkRow & PageKey & { done: boolean }>(sql`
    SELECT ${COLUMNS}, ${PAGE_KEY},
           EXISTS (SELECT 1 FROM homework_done d WHERE d.homework_id = h.id AND d.student_id = ${studentId}) AS done
      FROM homework h
     WHERE h.section_id = ${sectionId} ${after(page)}
     ORDER BY h.posted_at DESC, h.id DESC
     LIMIT ${page.limit + 1}`)
  const { items, nextCursor } = cut(rows, page.limit)
  return { homework: items.map((r) => ({ ...toApiHomework(r), done: r.done })), nextCursor }
}

/** The guardian records of this student behind the caller's phone (a parent's account is found by phone). */
export async function guardiansOfChild(
  { tx }: SchoolScope,
  studentId: string,
  phone: string | null,
): Promise<string[]> {
  if (!phone) return []
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT g.id FROM guardians g
      JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
     WHERE sg.student_id = ${studentId} AND g.phone = ${phone}
     ORDER BY sg.is_primary DESC, g.id`)
  return rows.map((r) => r.id)
}

export interface CreatedHomework {
  row: HomeworkRow
  /** The bell items written for the class's parents (pushed after the commit). */
  notified: number
}

/**
 * Posts homework (the caller checked the teacher teaches the class-subject) and, in the same transaction, a bell item
 * (notice.homework, dedupe homework:<id>) for each parent account of the class's active students: one per person,
 * however many of their children are in the class (two guardian records sharing a phone are one parent).
 */
export async function createHomework(
  scope: SchoolScope,
  input: HomeworkCreateBody & { teacherId: string; createdBy: string },
  file: { key: string; name: string; type: string; size: number } | null,
  day: SchoolDay,
  now: Date,
): Promise<CreatedHomework> {
  const id = uuidv7(now.getTime())
  const postedAt = postedAtFor(day, now)
  const { rows } = await scope.tx.execute<HomeworkRow>(sql`
    INSERT INTO homework AS h (id, school_id, section_id, subject_id, teacher_id, title, description, due_on, posted_on,
                               posted_at, attachment_name, attachment_key, attachment_type, attachment_size, created_by)
    VALUES (${id}, ${scope.schoolId}, ${input.sectionId}, ${input.subjectId}, ${input.teacherId}, ${input.title},
            ${input.description ?? ''}, ${input.dueDate}::date, ${day.today}::date, ${postedAt.toISOString()}::timestamptz,
            ${file?.name ?? null}, ${file?.key ?? null}, ${file?.type ?? null}, ${file?.size ?? null}, ${input.createdBy})
    RETURNING ${COLUMNS}`)
  const row = rows[0]!

  // The class's parents: each active student's guardians, by phone; the primary guardian's language for the push.
  const { rows: links } = await scope.tx.execute<{ student_id: string; phone: string; language: string }>(sql`
    SELECT s.id AS student_id, g.phone, g.language
      FROM enrolments e
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
      JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id AND s.status = 'active'
      JOIN student_guardians sg ON sg.school_id = s.school_id AND sg.student_id = s.id
      JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
     WHERE e.section_id = ${input.sectionId} AND e.status = 'active'
     ORDER BY s.id, sg.is_primary DESC, g.id`)
  const accounts = await parentAccountsByPhone(scope, [...new Set(links.map((l) => l.phone))])
  const usersByPhone = new Map<string, string[]>()
  for (const a of accounts) usersByPhone.set(a.phone, [...(usersByPhone.get(a.phone) ?? []), a.userId])
  const people = new Map<string, { userId: string; studentId: string; language: string }>()
  for (const link of links) {
    for (const userId of usersByPhone.get(link.phone) ?? []) {
      if (!people.has(userId)) people.set(userId, { userId, studentId: link.student_id, language: link.language })
    }
  }
  const subject = await scope.tx.execute<{ name: string; short_name: string | null }>(
    sql`SELECT name, short_name FROM subjects WHERE id = ${input.subjectId}`,
  )
  const subjectName = subject.rows[0]?.short_name ?? subject.rows[0]?.name ?? ''
  const at = now.toISOString()
  const items = [...people.values()].map(
    (p) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${p.userId}::uuid, 'notice.homework',
                ${JSON.stringify({ title: row.title, subject: subjectName })}::jsonb,
                ${JSON.stringify({ homeworkId: row.id, studentId: p.studentId })}::jsonb,
                ${homeworkLink(p.studentId, row.id)}, 'aca', ${pushLanguageOf(p.language)}, ${`homework:${row.id}`},
                ${at}::timestamptz)`,
  )
  let notified = 0
  if (items.length) {
    const inserted = await scope.tx.execute(sql`
      INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                                 dedupe_key, created_at)
      VALUES ${sql.join(items, sql`, `)}
      ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
    notified = inserted.rowCount ?? 0
  }
  return { row, notified }
}

/** The homework's bell items not pushed yet (the push job's work). */
export async function unpushedHomeworkItems({ tx }: SchoolScope, homeworkId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT id FROM notifications WHERE dedupe_key = ${`homework:${homeworkId}`} AND pushed_at IS NULL`)
  return rows.map((r) => r.id)
}

/**
 * A parent opened the homework for a child: one row per guardian record of theirs for that child (written once; a
 * repeat changes nothing). Returns whether this was the first time.
 */
export async function markSeen(
  { tx, schoolId }: SchoolScope,
  homeworkId: string,
  studentId: string,
  guardianIds: readonly string[],
  now: Date,
): Promise<{ first: boolean; seenAt: string }> {
  const at = now.toISOString()
  const values = guardianIds.map(
    (g) => sql`(${schoolId}::uuid, ${homeworkId}::uuid, ${studentId}::uuid, ${g}::uuid, ${at}::timestamptz)`,
  )
  const inserted = await tx.execute(sql`
    INSERT INTO homework_reads (school_id, homework_id, student_id, guardian_id, read_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT DO NOTHING`)
  const { rows } = await tx.execute<{ read_at: Date | string }>(sql`
    SELECT min(read_at) AS read_at FROM homework_reads WHERE homework_id = ${homeworkId} AND student_id = ${studentId}
       AND guardian_id = ANY(${sql.param([...guardianIds])}::uuid[])`)
  return { first: (inserted.rowCount ?? 0) > 0, seenAt: new Date(rows[0]?.read_at ?? at).toISOString() }
}

/** The parent's tick for one child. Returns whether it was done before (null: no change needed was made). */
export async function setDone(
  { tx, schoolId }: SchoolScope,
  homeworkId: string,
  studentId: string,
  done: boolean,
  guardianId: string | null,
  now: Date,
): Promise<{ before: boolean }> {
  // Serialised per child and homework, so two taps at once can't disagree about "before".
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`homework-done:${homeworkId}:${studentId}`}))`)
  const existing = await tx.execute<{ yes: number }>(
    sql`SELECT 1 AS yes FROM homework_done WHERE homework_id = ${homeworkId} AND student_id = ${studentId}`,
  )
  const before = existing.rows.length > 0
  if (done && !before) {
    await tx.execute(sql`
      INSERT INTO homework_done (school_id, homework_id, student_id, guardian_id, done_at)
      VALUES (${schoolId}, ${homeworkId}, ${studentId}, ${guardianId}, ${now.toISOString()}::timestamptz)`)
  } else if (!done && before) {
    await tx.execute(sql`DELETE FROM homework_done WHERE homework_id = ${homeworkId} AND student_id = ${studentId}`)
  }
  return { before }
}
