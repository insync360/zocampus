// Reading results (Prompt 26; ACA-5): a student's published results, the exam cell's analysis, and the class teacher's
// notes for a card. Every figure a family or the analysis sees comes from the frozen cards (report_cards), never from
// the marks table, so nothing unpublished and nothing corrected-but-not-reissued can show.
import { sql } from 'drizzle-orm'
import type { ISODate } from '@shared/types/common'
import {
  analyse,
  scoreOf,
  type CoScholasticEntry,
  type ExamAnalysis,
  type ReportCardNote,
  type ResultExam,
} from '@shared/report-cards'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { coScholasticOf, examCards } from './cards'
import { findExam } from './read'

/** A student with the class they are in this year (null: not enrolled now), or null when there is no such student. */
export async function resultStudent(
  { tx }: SchoolScope,
  studentId: string,
): Promise<{ id: string; sectionId: string | null } | null> {
  const { rows } = await tx.execute<{ id: string; section_id: string | null }>(sql`
    SELECT st.id, e.section_id
      FROM students st
      LEFT JOIN LATERAL (
        SELECT en.section_id FROM enrolments en
          JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id AND y.id = (SELECT app_year_id())
         WHERE en.school_id = st.school_id AND en.student_id = st.id AND en.status = 'active'
         ORDER BY en.starts_on DESC LIMIT 1
      ) e ON true
     WHERE st.id = ${studentId}`)
  const r = rows[0]
  return r ? { id: r.id, sectionId: r.section_id } : null
}

interface ExamPaperRow extends Record<string, unknown> {
  exam_id: string
  name: string
  term: string
  status: string
  published_on: ISODate | null
  subject_id: string
  max_marks: number
  paper_on: ISODate
}

/**
 * This year's exams that have papers for a class, each with that class's papers in date order: the published ones (by
 * the day they went out) and the ones still to come (marks entry or moderation; a draft exam is still being set up and
 * isn't listed). Only names, dates and max marks: nothing about a paper's progress.
 */
export async function sectionExams(
  { tx }: SchoolScope,
  sectionId: string,
): Promise<{ published: ResultExam[]; pending: ResultExam[] }> {
  const { rows } = await tx.execute<ExamPaperRow>(sql`
    SELECT e.id AS exam_id, e.name, e.term, e.status, e.published_on::text AS published_on, p.subject_id, p.max_marks,
           p.paper_on::text AS paper_on
      FROM exam_papers p
      JOIN exams e ON e.school_id = p.school_id AND e.id = p.exam_id
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE p.section_id = ${sectionId} AND e.status <> 'draft'
     ORDER BY p.paper_on, p.subject_id`)
  const byExam = new Map<string, ResultExam & { status: string }>()
  for (const r of rows) {
    const exam = byExam.get(r.exam_id) ?? {
      id: r.exam_id,
      name: r.name,
      term: r.term,
      from: r.paper_on,
      to: r.paper_on,
      publishedOn: r.published_on,
      papers: [],
      status: r.status,
    }
    exam.papers.push({ subjectId: r.subject_id, maxMarks: r.max_marks, date: r.paper_on })
    if (r.paper_on > exam.to) exam.to = r.paper_on
    byExam.set(r.exam_id, exam)
  }
  const strip = ({ status: _status, ...exam }: ResultExam & { status: string }): ResultExam => {
    void _status
    return exam
  }
  const all = [...byExam.values()].sort((a, b) => a.from.localeCompare(b.from) || a.id.localeCompare(b.id))
  return {
    published: all.filter((e) => e.status === 'published').map(strip),
    pending: all.filter((e) => e.status !== 'published').map(strip),
  }
}

/** The published exam before this one that shares a class with it (Unit Test 1 for the Mid-term), or null. */
async function previousPublished({ tx }: SchoolScope, examId: string): Promise<{ id: string; name: string } | null> {
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`
    WITH first_paper AS (
      SELECT p.exam_id, min(p.paper_on) AS first_on FROM exam_papers p GROUP BY p.exam_id
    )
    SELECT e.id, e.name
      FROM exams e
      JOIN first_paper f ON f.exam_id = e.id
      JOIN exams cur ON cur.id = ${examId} AND cur.academic_year_id = e.academic_year_id
      JOIN first_paper curf ON curf.exam_id = cur.id
     WHERE e.status = 'published' AND e.id <> cur.id AND (f.first_on, e.id) < (curf.first_on, cur.id)
       AND EXISTS (SELECT 1 FROM exam_papers a JOIN exam_papers b ON b.school_id = a.school_id AND b.section_id = a.section_id
                    WHERE a.exam_id = e.id AND b.exam_id = cur.id)
     ORDER BY f.first_on DESC, e.id DESC
     LIMIT 1`)
  return rows[0] ?? null
}

/** The analysis of a published exam, from its frozen cards; null when there is no such exam. 409 before publishing. */
export async function examAnalysis(
  scope: SchoolScope,
  examId: string,
): Promise<Omit<ExamAnalysis, 'refs' | 'gradingScheme'> | null> {
  const exam = await findExam(scope, examId)
  if (!exam) return null
  if (exam.status !== 'published') {
    throw new AppError('conflict', 'The analysis is ready once these results are published.')
  }
  const cards = await examCards(scope, examId)
  const previous = await previousPublished(scope, examId)
  const previousCards = previous ? await examCards(scope, previous.id) : []
  return {
    examId,
    ...analyse(cards),
    previous: previous
      ? {
          examId: previous.id,
          name: previous.name,
          scores: previousCards.map(scoreOf).map((s) => ({ studentId: s.studentId, pct: s.pct, complete: s.complete })),
        }
      : null,
  }
}

/** The class teacher's notes for a student's card in an exam (empty when none were written). */
export async function getNote({ tx }: SchoolScope, examId: string, studentId: string): Promise<ReportCardNote> {
  const { rows } = await tx.execute<{ remark: string; co_scholastic: unknown }>(sql`
    SELECT remark, co_scholastic FROM report_card_notes WHERE exam_id = ${examId} AND student_id = ${studentId}`)
  return { studentId, remark: rows[0]?.remark ?? '', coScholastic: coScholasticOf(rows[0]?.co_scholastic) }
}

/** Saves the notes (only the parts given). Returns them before and after, for the audit. */
export async function saveNote(
  scope: SchoolScope,
  examId: string,
  studentId: string,
  input: { remark?: string; coScholastic?: CoScholasticEntry[] },
  by: string,
): Promise<{ before: ReportCardNote; after: ReportCardNote }> {
  const before = await getNote(scope, examId, studentId)
  const next = {
    remark: input.remark ?? before.remark,
    coScholastic: input.coScholastic ?? before.coScholastic,
  }
  await scope.tx.execute(sql`
    INSERT INTO report_card_notes (school_id, exam_id, student_id, remark, co_scholastic, updated_by)
    VALUES (${scope.schoolId}, ${examId}, ${studentId}, ${next.remark}, ${JSON.stringify(next.coScholastic)}::jsonb, ${by})
    ON CONFLICT (school_id, exam_id, student_id)
    DO UPDATE SET remark = EXCLUDED.remark, co_scholastic = EXCLUDED.co_scholastic, updated_by = EXCLUDED.updated_by`)
  return { before, after: { studentId, ...next } }
}

/** Whether the exam has a paper for this class. */
export async function examHasSection({ tx }: SchoolScope, examId: string, sectionId: string): Promise<boolean> {
  const { rows } = await tx.execute(
    sql`SELECT 1 FROM exam_papers WHERE exam_id = ${examId} AND section_id = ${sectionId} LIMIT 1`,
  )
  return rows.length > 0
}
