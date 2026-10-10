// Moderation (Prompt 26; ACA-3): what happens to a paper between the teacher's submit and publishing. The routes check
// who may (server/src/routes/exam-moderation.ts); these check what may, against the state machine in shared/exams.ts
// (PAPER_TRANSITIONS), and each runs inside the route's transaction with the exam and then the paper locked (findPaper
// with lock 'update'), so an approve and a send-back of the same paper never both win: the second one sees the status
// the first one left and is refused.
//
//   moderateMarks   the exam cell changes marks on a submitted paper (a moderation edit) or a published one (a
//                   correction). Every row names the mark it was made on; a mark that is no longer that is refused
//                   (409 marks_changed) and nothing is written. The database records each change itself (migration
//                   0026's marks_guard writes mark_moderations: who, when, old, new and the reason), and refuses the
//                   write without that context, so a teacher's mark is never overwritten silently.
//   approvePaper    submitted → approved, or moderated when a mark was changed in moderation since it was submitted
//   sendBackPaper   submitted → draft: the teacher's again (the submitter is cleared, the reason kept for her)
//   reopenPaper     approved or moderated → submitted: the approval is withdrawn, so the paper can be changed or sent
//                   back before results are out
//   syncExamStatus  marks_entry ⇄ moderation, from the exam's papers (it holds the exam FOR UPDATE)
import { sql } from 'drizzle-orm'
import {
  examStatusFor,
  markProblem,
  moderationKind,
  nextPaperStatus,
  sameMark,
  type ApiPaperStudent,
  type ExamStatus,
  type MarkRowProblem,
  type ModerationKind,
  type ModerationRowInput,
  type PaperAction,
  type PaperStatus,
} from '@shared/exams'
import { markProblemMessage } from '@shared/exams'
import type { SchoolScope } from '../db/school-scope'
import { AppError, pgCodeOf } from '../lib/errors'
import type { PaperWithExam } from './read'
import { assertExpected, auditOf, refuse, savedMarks, type AuditMark } from './write'

/** Who is acting on a paper, and when (the school's clock: the demo school's fixed day). */
export interface PaperActor {
  userId: string
  staffId: string | null
  at: Date
}

const STATUS_WORDS: Record<PaperStatus, string> = {
  draft: 'still a draft (the teacher has not submitted it)',
  submitted: 'submitted and waiting for approval',
  moderated: 'already approved',
  approved: 'already approved',
  published: 'published',
}

/** The status `action` leaves the paper in; 409 transition_not_allowed when the paper isn't where the action starts. */
export function transitionOf(found: PaperWithExam, action: PaperAction, changedInModeration = false): PaperStatus {
  const next =
    found.exam.status === 'published' ? null : nextPaperStatus(action, found.paper.status, { changedInModeration })
  if (next) return next
  const what = {
    submit: 'submitted',
    send_back: 'sent back',
    approve: 'approved',
    reopen: 'reopened',
    publish: 'published',
  }
  throw new AppError(
    'transition_not_allowed',
    found.exam.status === 'published'
      ? `This paper can’t be ${what[action]}: its results are published.`
      : `This paper can’t be ${what[action]}: it is ${STATUS_WORDS[found.paper.status]}.`,
    { details: { status: found.paper.status, examStatus: found.exam.status } },
  )
}

/**
 * Settles the exam's own status from its papers: `moderation` once none is a draft, `marks_entry` otherwise. The caller
 * holds the exam FOR UPDATE (lock 'update'), so it sees every paper as committed. Returns the change, if any.
 */
export async function syncExamStatus(
  { tx }: SchoolScope,
  examId: string,
): Promise<{ before: ExamStatus; after: ExamStatus } | null> {
  const { rows } = await tx.execute<{ status: ExamStatus; papers: PaperStatus[] | null }>(sql`
    SELECT e.status, (SELECT array_agg(p.status) FROM exam_papers p WHERE p.school_id = e.school_id AND p.exam_id = e.id)
           AS papers
      FROM exams e WHERE e.id = ${examId}`)
  const exam = rows[0]
  if (!exam) return null
  const after = examStatusFor(exam.status, exam.papers ?? [])
  if (after === exam.status) return null
  await tx.execute(sql`UPDATE exams SET status = ${after} WHERE id = ${examId}`)
  return { before: exam.status, after }
}

export interface ModerationResult {
  kind: ModerationKind
  before: Record<string, AuditMark>
  after: Record<string, AuditMark>
}

/**
 * The exam cell's changes to a locked paper's marks (see the header). Rows that change nothing are left out; when
 * nothing changes, nothing is written and the result has no entries.
 */
export async function moderateMarks(
  scope: SchoolScope,
  found: PaperWithExam,
  roster: readonly ApiPaperStudent[],
  rows: readonly ModerationRowInput[],
  reason: string,
  actor: PaperActor,
): Promise<ModerationResult> {
  const { tx, schoolId } = scope
  const kind = moderationKind(found.exam.status, found.paper.status)
  if (!kind) {
    throw new AppError(
      'paper_locked',
      found.paper.status === 'draft'
        ? 'This paper is still with the teacher. Enter its marks through marks entry.'
        : 'This paper is approved. Reopen it before changing a mark.',
    )
  }
  const max = found.paper.maxMarks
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
    // A locked paper has no blanks to make: a mark stays marks or absent.
    else if (!row.absent && row.marks === null) add(row.studentId, 'blank')
    else if (row.marks !== null) {
      const problem = markProblem(row.marks, max)
      if (problem) add(row.studentId, problem, row.marks)
    }
  }
  if (problems.length) refuse(problems)

  const now = await savedMarks(scope, found.paper.id)
  assertExpected(rows, now)
  const changes = rows.filter((row) => !sameMark(row, now.get(row.studentId) ?? null))
  const before: Record<string, AuditMark> = {}
  const after: Record<string, AuditMark> = {}
  if (!changes.length) return { kind, before, after }
  for (const row of changes) {
    before[row.studentId] = auditOf(now.get(row.studentId))
    after[row.studentId] = auditOf(row)
  }
  // The context marks_guard needs to let the write through, and what it records with each change. Transaction-local,
  // and cleared straight after: nothing else in this transaction writes a locked mark.
  const context = JSON.stringify({
    userId: actor.userId,
    staffId: actor.staffId,
    reason,
    at: actor.at.toISOString(),
  })
  await tx.execute(sql`SELECT set_config('app.marks_moderation', ${context}, true)`)
  // A mark that exists is updated and one that doesn't is inserted, as two statements: each row then passes the
  // guard once, and its trail row carries the right old value.
  const rowsOf = (list: readonly ModerationRowInput[]) => sql`
    unnest(${sql.param(list.map((r) => r.studentId))}::uuid[],
           ${sql.param(list.map((r) => (r.absent ? null : r.marks)))}::numeric[],
           ${sql.param(list.map((r) => r.absent))}::boolean[]) AS r(student_id, marks, absent)`
  const existing = changes.filter((row) => now.has(row.studentId))
  const added = changes.filter((row) => !now.has(row.studentId))
  if (existing.length) {
    await tx.execute(sql`
      UPDATE marks m SET marks = r.marks, absent = r.absent, entered_by = ${actor.userId}
        FROM ${rowsOf(existing)}
       WHERE m.paper_id = ${found.paper.id} AND m.student_id = r.student_id`)
  }
  if (added.length) {
    await tx.execute(sql`
      INSERT INTO marks (school_id, paper_id, student_id, marks, absent, entered_by)
      SELECT ${schoolId}, ${found.paper.id}, r.student_id, r.marks, r.absent, ${actor.userId} FROM ${rowsOf(added)}`)
  }
  await tx.execute(sql`SELECT set_config('app.marks_moderation', '', true)`)
  if (kind === 'moderation') {
    await tx.execute(sql`UPDATE exam_papers SET changed_in_moderation = true WHERE id = ${found.paper.id}`)
  }
  return { kind, before, after }
}

/** The students of the class with no marks and not absent, as the rows of a 400 marks_invalid. */
export function blankProblems(blanks: readonly string[], max: number): never {
  const n = blanks.length
  throw new AppError(
    'marks_invalid',
    `${n} ${n === 1 ? 'student has' : 'students have'} no marks. Enter their marks or mark them absent, then approve.`,
    { details: blanks.map((studentId) => ({ studentId, code: 'blank', message: markProblemMessage('blank', max) })) },
  )
}

/**
 * Approves a submitted paper: `moderated` when a mark was changed in moderation since it was submitted, `approved`
 * otherwise. Every student of the class needs marks or absent (one who joined after the teacher submitted has none:
 * the exam cell enters it first). Returns the status it now has.
 */
export async function approvePaper(
  scope: SchoolScope,
  found: PaperWithExam,
  blanks: readonly string[],
  actor: PaperActor & { role: 'admin' | 'principal' },
): Promise<PaperStatus> {
  const { rows } = await scope.tx.execute<{ changed: boolean }>(
    sql`SELECT changed_in_moderation AS changed FROM exam_papers WHERE id = ${found.paper.id}`,
  )
  const next = transitionOf(found, 'approve', rows[0]?.changed ?? false)
  if (blanks.length) blankProblems(blanks, found.paper.maxMarks)
  const { rowCount } = await scope.tx.execute(sql`
    UPDATE exam_papers SET status = ${next}, decided_by = ${actor.staffId}, decided_by_user = ${actor.userId},
                           decided_by_role = ${actor.role}, decided_at = ${actor.at}
     WHERE id = ${found.paper.id} AND status = 'submitted'`)
  if (!rowCount) throw new AppError('transition_not_allowed', 'This paper is no longer waiting for approval.')
  return next
}

/** Sends a submitted paper back to the teacher: a draft again, with no submitter, and the reason for her. */
export async function sendBackPaper(
  scope: SchoolScope,
  found: PaperWithExam,
  reason: string | null,
  actor: PaperActor,
): Promise<void> {
  transitionOf(found, 'send_back')
  const { rowCount } = await scope.tx.execute(sql`
    UPDATE exam_papers SET status = 'draft', submitted_by = NULL, submitted_by_user = NULL, submitted_at = NULL,
                           changed_in_moderation = false, sent_back_by = ${actor.staffId},
                           sent_back_by_user = ${actor.userId}, sent_back_at = ${actor.at}, sent_back_reason = ${reason}
     WHERE id = ${found.paper.id} AND status = 'submitted'`)
  if (!rowCount) throw new AppError('transition_not_allowed', 'This paper is no longer waiting for approval.')
  await syncExamStatus(scope, found.exam.id)
}

/** Withdraws an approval: the paper is submitted again (who approved it is cleared; the audit log keeps it). */
export async function reopenPaper(scope: SchoolScope, found: PaperWithExam): Promise<void> {
  transitionOf(found, 'reopen')
  const { rowCount } = await scope.tx.execute(sql`
    UPDATE exam_papers SET status = 'submitted', decided_by = NULL, decided_by_user = NULL, decided_by_role = NULL,
                           decided_at = NULL
     WHERE id = ${found.paper.id} AND status IN ('moderated', 'approved')`)
  if (!rowCount) throw new AppError('transition_not_allowed', 'This paper is not approved any more.')
}

/**
 * The database's own refusals (migration 0026's triggers), as the API's: a status change outside the state machine
 * (EX001, EX002) and a write to a locked mark (EX003). The functions above check first and say why; this is for the
 * write that got past them (a bug, or a race the locks should have stopped), so it is a 409, never a 500.
 */
export async function mapGuardErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const code = pgCodeOf(error)
    if (code === 'EX001' || code === 'EX002') {
      throw new AppError('transition_not_allowed', 'That isn’t allowed for this paper or exam as it stands now.')
    }
    if (code === 'EX003') throw new AppError('paper_locked', 'These marks are locked.')
    throw error
  }
}
