// Reading exams, papers and marks (Prompt 25; ACA-1, ACA-2). Every function takes a SchoolScope, so RLS limits it to the
// session's school. Exams are this year's (the current academic year); a paper's class is its section's students with
// an active enrolment, in roll order, and "entered" counts those with marks or absent.
import { sql } from 'drizzle-orm'
import type {
  ApiExam,
  ApiMark,
  ApiMarkModeration,
  ApiPaper,
  ApiPaperStudent,
  ExamStatus,
  GradingSchemeKey,
  ModerationKind,
  PaperStatus,
} from '@shared/exams'
import { GRADING_SCHEME_KEYS } from '@shared/onboarding-catalog'
import type { SchoolScope } from '../db/school-scope'
import { istLocal } from '../learning/common'

/** The school's grading scheme (school settings, Prompt 8). */
export async function gradingSchemeOf({ tx, schoolId }: SchoolScope): Promise<GradingSchemeKey> {
  const { rows } = await tx.execute<{ grading_scheme: string }>(
    sql`SELECT grading_scheme FROM schools WHERE id = ${schoolId}`,
  )
  const scheme = rows[0]?.grading_scheme
  return (GRADING_SCHEME_KEYS as readonly string[]).includes(scheme ?? '') ? (scheme as GradingSchemeKey) : 'cbse'
}

/** This year (the school's current academic year), or null before one is set up. */
export async function currentYear({ tx }: SchoolScope): Promise<{ id: string; label: string } | null> {
  const { rows } = await tx.execute<{ id: string; label: string }>(
    sql`SELECT id, label FROM academic_years WHERE id = (SELECT app_year_id()) ORDER BY starts_on DESC LIMIT 1`,
  )
  return rows[0] ?? null
}

type PaperRow = {
  id: string
  exam_id: string
  section_id: string
  subject_id: string
  max_marks: number
  paper_on: string
  status: PaperStatus
  submitted_by: string | null
  /** A raw query's timestamptz arrives as text. */
  submitted_at: Date | string | null
  decided_by: string | null
  decided_by_role: 'admin' | 'principal' | null
  decided_at: Date | string | null
  sent_back_by: string | null
  sent_back_at: Date | string | null
  sent_back_reason: string | null
  moderations: number
  entered: number
  total: number
}

const istOrNull = (at: Date | string | null) => (at ? istLocal(new Date(at)) : null)

function toApiPaper(r: PaperRow): ApiPaper {
  return {
    id: r.id,
    examId: r.exam_id,
    sectionId: r.section_id,
    subjectId: r.subject_id,
    maxMarks: r.max_marks,
    date: r.paper_on,
    status: r.status,
    entered: r.entered,
    total: r.total,
    submittedBy: r.submitted_by,
    submittedAt: istOrNull(r.submitted_at),
    decidedBy: r.decided_by,
    decidedByRole: r.decided_by_role,
    decidedAt: istOrNull(r.decided_at),
    sentBackBy: r.sent_back_by,
    sentBackAt: istOrNull(r.sent_back_at),
    sentBackReason: r.sent_back_reason,
    moderations: r.moderations,
  }
}

/** The staff a paper names (who submitted, approved and sent it back), for the response's refs. */
export const paperStaffIds = (p: ApiPaper): string[] =>
  [p.submittedBy, p.decidedBy, p.sentBackBy].filter((id): id is string => Boolean(id))

/** A paper's columns with its class's entered and total counts (`p` is exam_papers). */
const PAPER_COLUMNS = sql`
  p.id, p.exam_id, p.section_id, p.subject_id, p.max_marks, p.paper_on::text AS paper_on, p.status, p.submitted_by,
  p.submitted_at, p.decided_by, p.decided_by_role, p.decided_at, p.sent_back_by, p.sent_back_at, p.sent_back_reason,
  (SELECT count(*)::int FROM mark_moderations mm WHERE mm.school_id = p.school_id AND mm.paper_id = p.id) AS moderations,
  c.entered, c.total`
// The class is the section's active students; for a published paper, the students its report cards were issued to
// (someone who has left the section since still counts, someone who joined after doesn't), when it has cards.
const PAPER_COUNTS = sql`
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS total, count(m.student_id)::int AS entered
      FROM (
        SELECT rc.student_id FROM report_cards rc
         WHERE p.status = 'published' AND rc.school_id = p.school_id AND rc.exam_id = p.exam_id
           AND rc.section_id = p.section_id AND rc.is_current
        UNION ALL
        SELECT en.student_id FROM enrolments en
         WHERE en.school_id = p.school_id AND en.section_id = p.section_id AND en.status = 'active'
           AND NOT (p.status = 'published' AND EXISTS (
                 SELECT 1 FROM report_cards rc2
                  WHERE rc2.school_id = p.school_id AND rc2.exam_id = p.exam_id AND rc2.section_id = p.section_id
                    AND rc2.is_current))
      ) cls
      LEFT JOIN marks m ON m.school_id = p.school_id AND m.paper_id = p.id AND m.student_id = cls.student_id
  ) c ON true`

type ExamRow = {
  id: string
  name: string
  term: string
  status: ExamStatus
  published_on: string | null
}

const toApiExam = (e: ExamRow, papers: ApiPaper[]): ApiExam => ({
  id: e.id,
  name: e.name,
  term: e.term,
  status: e.status,
  publishedOn: e.published_on,
  papers,
})

/**
 * This year's exams, oldest first (by their first paper's date), each with its papers in date then section order.
 * `pairs`: only papers of these class-subjects (a teacher's), and only exams that have one; null for every paper.
 * `onlyExamId`: that exam alone (the answer to a create or an open).
 */
export async function listExams(
  { tx }: SchoolScope,
  pairs: readonly { sectionId: string; subjectId: string }[] | null,
  onlyExamId?: string,
): Promise<ApiExam[]> {
  const { rows: exams } = await tx.execute<ExamRow>(sql`
    SELECT e.id, e.name, e.term, e.status, e.published_on::text AS published_on
      FROM exams e JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
     ${onlyExamId ? sql`WHERE e.id = ${onlyExamId}` : sql``}`)
  if (!exams.length || (pairs && !pairs.length)) return []
  const scoped = pairs
    ? sql`AND (p.section_id, p.subject_id) IN (SELECT * FROM unnest(${sql.param(pairs.map((x) => x.sectionId))}::uuid[],
                                                                 ${sql.param(pairs.map((x) => x.subjectId))}::uuid[]))`
    : sql``
  const { rows: papers } = await tx.execute<PaperRow & { label: string }>(sql`
    SELECT ${PAPER_COLUMNS}, cl.name || '-' || sec.name AS label
      FROM exam_papers p
      JOIN sections sec ON sec.school_id = p.school_id AND sec.id = p.section_id
      JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
      ${PAPER_COUNTS}
     WHERE p.exam_id = ANY(${sql.param(exams.map((e) => e.id))}::uuid[]) ${scoped}
     ORDER BY p.paper_on, label, p.subject_id`)
  const byExam = new Map<string, ApiPaper[]>()
  for (const p of papers) byExam.set(p.exam_id, [...(byExam.get(p.exam_id) ?? []), toApiPaper(p)])
  return exams
    .filter((e) => !pairs || byExam.has(e.id))
    .map((e) => toApiExam(e, byExam.get(e.id) ?? []))
    .sort(
      (a, b) =>
        (a.papers[0]?.date ?? '9999').localeCompare(b.papers[0]?.date ?? '9999') ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    )
}

export interface PaperWithExam {
  paper: ApiPaper
  exam: Omit<ApiExam, 'papers'>
}

/**
 * How a write holds a paper's exam while it works. Every write takes the exam first, then the paper FOR UPDATE, so no
 * two can deadlock: 'share' for a write that leaves every status alone (saving a draft, a moderation edit), 'update'
 * for one that may move the paper's or the exam's status (submit, send back, approve, reopen, publish), which then
 * run one at a time per exam and can settle the exam's own status from all of its papers.
 */
export type ExamLock = 'share' | 'update'

/** Takes the exam's row lock (see ExamLock). False when there is no such exam. */
export async function lockExam({ tx }: SchoolScope, examId: string, mode: ExamLock): Promise<boolean> {
  const { rows } = await tx.execute(
    mode === 'update'
      ? sql`SELECT 1 FROM exams WHERE id = ${examId} FOR UPDATE`
      : sql`SELECT 1 FROM exams WHERE id = ${examId} FOR SHARE`,
  )
  return rows.length > 0
}

/**
 * One paper with its exam (any year: a link to last year's paper still opens), or null. `lock`: its exam first (see
 * ExamLock; true is 'share'), then the paper FOR UPDATE.
 */
export async function findPaper(
  scope: SchoolScope,
  id: string,
  options: { lock?: boolean | ExamLock } = {},
): Promise<PaperWithExam | null> {
  const { tx } = scope
  // Locked first, then counted.
  if (options.lock) {
    const { rows: own } = await tx.execute<{ exam_id: string }>(sql`SELECT exam_id FROM exam_papers WHERE id = ${id}`)
    if (!own[0]) return null
    await lockExam(scope, own[0].exam_id, options.lock === true ? 'share' : options.lock)
    await tx.execute(sql`SELECT 1 FROM exam_papers WHERE id = ${id} FOR UPDATE`)
  }
  const { rows } = await tx.execute<
    PaperRow & { e_id: string; name: string; term: string; exam_status: ExamStatus; published_on: string | null }
  >(sql`
    SELECT ${PAPER_COLUMNS}, e.id AS e_id, e.name, e.term, e.status AS exam_status, e.published_on::text AS published_on
      FROM exam_papers p
      JOIN exams e ON e.school_id = p.school_id AND e.id = p.exam_id
      ${PAPER_COUNTS}
     WHERE p.id = ${id}`)
  const r = rows[0]
  if (!r) return null
  return {
    paper: toApiPaper(r),
    exam: { id: r.e_id, name: r.name, term: r.term, status: r.exam_status, publishedOn: r.published_on },
  }
}

/** The paper's class: its section's students with an active enrolment, in roll order. */
export async function paperRoster({ tx }: SchoolScope, sectionId: string): Promise<ApiPaperStudent[]> {
  const { rows } = await tx.execute<{
    id: string
    admission_no: string
    first_name: string
    last_name: string | null
    roll_no: number | null
  }>(sql`
    SELECT s.id, s.admission_no, s.first_name, s.last_name, en.roll_no
      FROM enrolments en JOIN students s ON s.school_id = en.school_id AND s.id = en.student_id
     WHERE en.section_id = ${sectionId} AND en.status = 'active'
     ORDER BY en.roll_no NULLS LAST, s.first_name, s.id`)
  return rows.map((r) => ({
    id: r.id,
    admissionNo: r.admission_no,
    firstName: r.first_name,
    lastName: r.last_name ?? '',
    rollNo: r.roll_no ?? 0,
  }))
}

/** A paper's marks (students with marks or absent). */
export async function paperMarks({ tx }: SchoolScope, paperId: string): Promise<ApiMark[]> {
  const { rows } = await tx.execute<{ student_id: string; marks: string | null; absent: boolean }>(
    sql`SELECT student_id, marks, absent FROM marks WHERE paper_id = ${paperId} ORDER BY student_id`,
  )
  return rows.map((r) => ({
    studentId: r.student_id,
    marks: r.marks === null ? null : Number(r.marks),
    absent: r.absent,
  }))
}

/** The exam cell's changes to a paper's marks outside marks entry (the trail), oldest first. */
export async function paperModerations({ tx }: SchoolScope, paperId: string): Promise<ApiMarkModeration[]> {
  const { rows } = await tx.execute<{
    id: string
    student_id: string
    kind: ModerationKind
    had_mark: boolean
    old_marks: string | null
    old_absent: boolean | null
    new_marks: string | null
    new_absent: boolean
    reason: string
    by_staff: string | null
    at: Date | string
  }>(sql`
    SELECT id, student_id, kind, had_mark, old_marks, old_absent, new_marks, new_absent, reason, by_staff, at
      FROM mark_moderations WHERE paper_id = ${paperId} ORDER BY seq`)
  return rows.map((r) => ({
    id: r.id,
    studentId: r.student_id,
    kind: r.kind,
    oldMarks: r.old_marks === null ? null : Number(r.old_marks),
    oldAbsent: r.old_absent ?? false,
    newMarks: r.new_marks === null ? null : Number(r.new_marks),
    newAbsent: r.new_absent,
    reason: r.reason,
    byStaffId: r.by_staff,
    at: istLocal(new Date(r.at)),
  }))
}

/** An exam's papers with their counts, by id (the order every multi-paper write locks them in). */
export async function examPapers({ tx }: SchoolScope, examId: string, lock = false): Promise<ApiPaper[]> {
  if (lock) await tx.execute(sql`SELECT 1 FROM exam_papers WHERE exam_id = ${examId} ORDER BY id FOR UPDATE`)
  const { rows } = await tx.execute<PaperRow>(sql`
    SELECT ${PAPER_COLUMNS} FROM exam_papers p ${PAPER_COUNTS} WHERE p.exam_id = ${examId} ORDER BY p.id`)
  return rows.map(toApiPaper)
}

/** An exam by id (any year), or null. */
export async function findExam({ tx }: SchoolScope, examId: string): Promise<Omit<ApiExam, 'papers'> | null> {
  const { rows } = await tx.execute<ExamRow>(
    sql`SELECT id, name, term, status, published_on::text AS published_on FROM exams WHERE id = ${examId}`,
  )
  const e = rows[0]
  return e ? { id: e.id, name: e.name, term: e.term, status: e.status, publishedOn: e.published_on } : null
}
