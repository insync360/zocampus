// Writing exams and marks (Prompt 25; ACA-1, ACA-2, ACA-3). The routes check who may (server/src/routes/exams.ts);
// these check what may: a paper takes marks only while its exam is in marks entry and the paper is a draft (a submitted
// paper is locked here, whoever asks), every mark is whole or half marks from 0 to the paper's max, every student is in
// the paper's class, and a submit needs every student's marks or absent. Each runs inside the route's transaction with
// the paper locked (findPaper with lock), so a save and a submit on the same paper never interleave.
import { sql } from 'drizzle-orm'
import {
  markProblem,
  markProblemMessage,
  paperOpenForEntry,
  sameMark,
  type CreateExamBody,
  type MarkConflict,
  type MarkRowInput,
  type MarkRowProblem,
  type MarkValue,
  type ApiPaperStudent,
} from '@shared/exams'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { pgErrorCode } from '../people/common'
import { currentYear, type PaperWithExam } from './read'
import type { ResolvedPaper } from './subjects'

/** A mark as the audit shows it: the marks, "AB", or null for a blank. */
export type AuditMark = number | 'AB' | null
export const auditOf = (m: { marks: number | null; absent: boolean } | undefined | null): AuditMark =>
  !m ? null : m.absent ? 'AB' : m.marks

/** A paper's saved marks by student. */
export async function savedMarks({ tx }: SchoolScope, paperId: string): Promise<Map<string, MarkValue>> {
  const { rows } = await tx.execute<{ student_id: string; marks: string | null; absent: boolean }>(
    sql`SELECT student_id, marks, absent FROM marks WHERE paper_id = ${paperId}`,
  )
  return new Map(
    rows.map((r) => [r.student_id, { marks: r.marks === null ? null : Number(r.marks), absent: r.absent }] as const),
  )
}

/**
 * 409 marks_changed when a row was written over a mark that is no longer what its sender saw (`expected`; null: no
 * mark). Nothing is written: the sender loads the paper again and decides on what is there now.
 */
export function assertExpected(
  rows: readonly { studentId: string; expected?: MarkValue | null }[],
  now: ReadonlyMap<string, MarkValue>,
): void {
  const conflicts: MarkConflict[] = []
  for (const row of rows) {
    if (row.expected === undefined) continue
    const actual = now.get(row.studentId) ?? null
    if (!sameMark(row.expected, actual)) conflicts.push({ studentId: row.studentId, expected: row.expected, actual })
  }
  if (!conflicts.length) return
  const n = conflicts.length
  throw new AppError(
    'marks_changed',
    `${n} ${n === 1 ? 'mark has' : 'marks have'} changed since you opened this paper. Check the marks again, then save.`,
    { details: conflicts },
  )
}

/** 409 unless the paper takes marks now. */
export function assertOpen(found: PaperWithExam): void {
  if (paperOpenForEntry(found.exam.status, found.paper.status)) return
  const message =
    found.paper.status === 'submitted'
      ? 'These marks were submitted for moderation, so they are locked.'
      : found.paper.status === 'moderated' || found.paper.status === 'approved'
        ? 'These marks were approved, so they are locked.'
        : found.paper.status !== 'draft' || found.exam.status === 'published'
          ? 'These marks are locked.'
          : found.exam.status === 'draft'
            ? 'Marks entry for this exam has not opened yet.'
            : 'This exam is not taking marks now.'
  throw new AppError('paper_locked', message)
}

/** Every row's problems against the paper (empty when all can be saved). */
export function rowProblems(
  rows: readonly MarkRowInput[],
  roster: readonly ApiPaperStudent[],
  max: number,
): MarkRowProblem[] {
  const inClass = new Set(roster.map((s) => s.id))
  const seen = new Set<string>()
  const problems: MarkRowProblem[] = []
  const add = (studentId: string, code: MarkRowProblem['code'], value?: number | null) =>
    problems.push({ studentId, code, message: markProblemMessage(code, max, value) })
  for (const row of rows) {
    if (seen.has(row.studentId)) add(row.studentId, 'repeated')
    seen.add(row.studentId)
    if (!inClass.has(row.studentId)) add(row.studentId, 'not_in_class')
    else if (row.absent && row.marks !== null) add(row.studentId, 'absent_with_marks')
    else if (row.marks !== null) {
      const problem = markProblem(row.marks, max)
      if (problem) add(row.studentId, problem, row.marks)
    }
  }
  return problems
}

export function refuse(problems: MarkRowProblem[]): never {
  const n = problems.length
  throw new AppError(
    'marks_invalid',
    `${n} ${n === 1 ? 'mark needs' : 'marks need'} fixing: ${problems[0]!.message}${n > 1 ? ' …' : ''}`,
    { details: problems },
  )
}

/**
 * Saves rows of a paper's marks: a mark or absent is written (or left alone when unchanged), a blank row (no marks,
 * not absent) clears the student's mark. Only the rows sent change, so a draft can be saved any number of times and
 * any part at a time. Returns what changed, by student, for the audit.
 */
export async function saveRows(
  scope: SchoolScope,
  found: PaperWithExam,
  roster: readonly ApiPaperStudent[],
  rows: readonly MarkRowInput[],
  enteredBy: string,
  options: { blanksOnly?: boolean } = {},
): Promise<{ before: Record<string, AuditMark>; after: Record<string, AuditMark> }> {
  const { tx, schoolId } = scope
  const problems = rowProblems(rows, roster, found.paper.maxMarks)
  if (problems.length) refuse(problems)
  const now = await savedMarks(scope, found.paper.id)
  // A sender that names what it saw (the exam cell's panel) never overwrites anything else.
  assertExpected(rows, now)
  // Whose each saved mark is, when the caller may only fill blanks: its own entries it may still correct.
  const own = new Set<string>()
  if (options.blanksOnly) {
    const { rows: mine } = await tx.execute<{ student_id: string }>(
      sql`SELECT student_id FROM marks WHERE paper_id = ${found.paper.id} AND entered_by = ${enteredBy}`,
    )
    for (const r of mine) own.add(r.student_id)
  }
  const before: Record<string, AuditMark> = {}
  const after: Record<string, AuditMark> = {}
  const clear: string[] = []
  const write: MarkRowInput[] = []
  for (const row of rows) {
    const was = now.get(row.studentId)
    const blank = row.marks === null && !row.absent
    const same = blank ? !was : was !== undefined && was.absent === row.absent && was.marks === row.marks
    if (same) continue
    // The exam cell completes a paper the teacher still has; a mark someone else entered is the teacher's until the
    // paper is submitted, after which changing it is a moderation edit with a reason and a trail. (A mark the caller
    // entered itself it may still correct: a typo in its own fill-in.)
    if (options.blanksOnly && was && !own.has(row.studentId)) {
      throw new AppError(
        'conflict',
        'A mark already entered on this paper is the teacher’s until it is submitted. Fill the blanks here; change a mark once the paper is submitted, with a reason.',
        { details: { studentId: row.studentId } },
      )
    }
    before[row.studentId] = auditOf(was)
    after[row.studentId] = blank ? null : auditOf(row)
    if (blank) clear.push(row.studentId)
    else write.push(row)
  }
  if (clear.length) {
    await tx.execute(
      sql`DELETE FROM marks WHERE paper_id = ${found.paper.id} AND student_id = ANY(${sql.param(clear)}::uuid[])`,
    )
  }
  if (write.length) {
    await tx.execute(sql`
      INSERT INTO marks (school_id, paper_id, student_id, marks, absent, entered_by)
      SELECT ${schoolId}, ${found.paper.id}, r.student_id, r.marks, r.absent, ${enteredBy}
        FROM unnest(${sql.param(write.map((r) => r.studentId))}::uuid[],
                    ${sql.param(write.map((r) => (r.absent ? null : r.marks)))}::numeric[],
                    ${sql.param(write.map((r) => r.absent))}::boolean[]) AS r(student_id, marks, absent)
      ON CONFLICT (school_id, paper_id, student_id)
      DO UPDATE SET marks = EXCLUDED.marks, absent = EXCLUDED.absent, entered_by = EXCLUDED.entered_by`)
  }
  return { before, after }
}

/** The students of the class with no marks and not absent (a submit needs none). */
export async function blankStudents(
  { tx }: SchoolScope,
  paperId: string,
  roster: readonly ApiPaperStudent[],
): Promise<string[]> {
  const { rows } = await tx.execute<{ student_id: string }>(
    sql`SELECT student_id FROM marks WHERE paper_id = ${paperId}`,
  )
  const entered = new Set(rows.map((r) => r.student_id))
  return roster.filter((s) => !entered.has(s.id)).map((s) => s.id)
}

/**
 * Locks the paper for moderation: submitted, by whom and when. A note from an earlier send-back is cleared (the
 * teacher has answered it).
 */
export async function markSubmitted(
  { tx }: SchoolScope,
  paperId: string,
  by: { staffId: string | null; userId: string; at: Date },
): Promise<void> {
  const { rowCount } = await tx.execute(sql`
    UPDATE exam_papers SET status = 'submitted', submitted_by = ${by.staffId}, submitted_by_user = ${by.userId},
                           submitted_at = ${by.at}, sent_back_by = NULL, sent_back_by_user = NULL,
                           sent_back_at = NULL, sent_back_reason = NULL, changed_in_moderation = false
     WHERE id = ${paperId} AND status = 'draft'`)
  if (!rowCount) throw new AppError('paper_locked', 'These marks were submitted for moderation, so they are locked.')
}

// ── Exams ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Create exam: a draft exam for this year with a paper for every chosen section × subject (typed subjects already
 * resolved to ids: ./subjects.ts). Sections must be this
 * year's; dates from the school's day to the end of the year, on a school day (not a Sunday or a holiday on the
 * school's list); the name not already used this year.
 */
export async function createExam(
  scope: SchoolScope,
  input: Omit<CreateExamBody, 'subjects'> & { subjects: ResolvedPaper[] },
  options: { today: string; createdBy: string; nowMs: number },
): Promise<string> {
  const { tx, schoolId } = scope
  const year = await currentYear(scope)
  if (!year) throw new AppError('conflict', 'Set up the current academic year before creating exams.')
  const { rows: yearRow } = await tx.execute<{ ends_on: string }>(
    sql`SELECT ends_on::text AS ends_on FROM academic_years WHERE id = ${year.id}`,
  )
  const endsOn = yearRow[0]!.ends_on
  const { rows: sections } = await tx.execute<{ id: string }>(sql`
    SELECT id FROM sections WHERE academic_year_id = ${year.id} AND id = ANY(${sql.param(input.sectionIds)}::uuid[])`)
  if (sections.length !== input.sectionIds.length) {
    throw new AppError('bad_request', 'Choose classes from this year’s sections.')
  }
  const subjectIds = input.subjects.map((s) => s.subjectId)
  const { rows: subjects } = await tx.execute<{ id: string }>(
    sql`SELECT id FROM subjects WHERE id = ANY(${sql.param(subjectIds)}::uuid[])`,
  )
  if (subjects.length !== subjectIds.length) throw new AppError('bad_request', 'Choose subjects the school teaches.')
  const dates = [...new Set(input.subjects.map((s) => s.date))]
  const { rows: holidays } = await tx.execute<{ day: string; name: string }>(sql`
    SELECT d::date::text AS day, h.name FROM holidays h
      CROSS JOIN LATERAL generate_series(h.starts_on, h.ends_on, interval '1 day') AS d
     WHERE h.academic_year_id = ${year.id} AND d::date = ANY(${sql.param(dates)}::date[])`)
  const closed = new Map(holidays.map((h) => [h.day, h.name]))
  for (const s of input.subjects) {
    if (s.date < options.today) throw new AppError('bad_request', `Choose dates from ${options.today}.`)
    if (s.date > endsOn) throw new AppError('bad_request', `Choose dates in ${year.label} (until ${endsOn}).`)
    if (new Date(`${s.date}T00:00:00Z`).getUTCDay() === 0) {
      throw new AppError('bad_request', `School is closed on ${s.date} (Sunday).`)
    }
    if (closed.has(s.date)) throw new AppError('bad_request', `School is closed on ${s.date} (${closed.get(s.date)}).`)
  }
  const examId = uuidv7(options.nowMs)
  try {
    await tx.execute(sql`
      INSERT INTO exams (id, school_id, academic_year_id, name, term, status, created_by)
      VALUES (${examId}, ${schoolId}, ${year.id}, ${input.name}, ${input.term}, 'draft', ${options.createdBy})`)
  } catch (error) {
    if (pgErrorCode(error) === '23505')
      throw new AppError('conflict', 'An exam with this name already exists this year.')
    throw error
  }
  const papers = input.sectionIds.flatMap((sectionId) =>
    input.subjects.map((s) => ({ id: uuidv7(options.nowMs), sectionId, ...s })),
  )
  await tx.execute(sql`
    INSERT INTO exam_papers (id, school_id, exam_id, section_id, subject_id, max_marks, paper_on)
    SELECT p.id, ${schoolId}, ${examId}, p.section_id, p.subject_id, p.max_marks, p.paper_on
      FROM unnest(${sql.param(papers.map((p) => p.id))}::uuid[], ${sql.param(papers.map((p) => p.sectionId))}::uuid[],
                  ${sql.param(papers.map((p) => p.subjectId))}::uuid[], ${sql.param(papers.map((p) => p.maxMarks))}::smallint[],
                  ${sql.param(papers.map((p) => p.date))}::date[]) AS p(id, section_id, subject_id, max_marks, paper_on)`)
  return examId
}

/** Open marks entry: a draft exam starts taking marks. Returns the status it had. */
export async function openMarksEntry({ tx }: SchoolScope, examId: string): Promise<'draft' | null> {
  const { rows } = await tx.execute<{ status: string }>(sql`SELECT status FROM exams WHERE id = ${examId} FOR UPDATE`)
  if (!rows[0]) return null
  if (rows[0].status !== 'draft') {
    throw new AppError('conflict', 'Marks entry is already open for this exam (or it has moved on).')
  }
  await tx.execute(sql`UPDATE exams SET status = 'marks_entry' WHERE id = ${examId}`)
  return 'draft'
}
