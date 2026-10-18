// Last year's marks (Prompt 25; PRD CORE-4) as an import kind on Prompt 10's tooling: one past_marks row per student,
// earlier year, exam and subject. The rules are shared/past-marks-rules.ts. Undone like students and staff: the generic
// undo (src/imports/undo.ts) deletes the rows the batch created, unless one has been changed since (updated_at).
import { sql } from 'drizzle-orm'
import type { ImportRowResult } from '@shared/import-rules'
import type { PastMarksContext, PastMarksRecord } from '@shared/past-marks-rules'
import { pastMarks } from '../db/exams-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import type { CreatedRecord } from './batches'
import { chunked } from './util'

/** Every student, the school's subjects, this year's label, and the past marks already on file. */
export async function pastMarksContext(scope: SchoolScope): Promise<PastMarksContext> {
  const { tx } = scope
  const { rows: years } = await tx.execute<{ label: string }>(
    sql`SELECT label FROM academic_years WHERE id = (SELECT app_year_id()) ORDER BY starts_on DESC LIMIT 1`,
  )
  const year = years[0]
  if (!year) throw new AppError('conflict', 'Set up the current academic year before importing last year’s marks.')
  const { rows: students } = await tx.execute<{ id: string; admission_no: string; name: string }>(sql`
    SELECT id, admission_no, btrim(first_name || ' ' || coalesce(last_name, '')) AS name FROM students`)
  const { rows: subjects } = await tx.execute<{ id: string; code: string; name: string; short_name: string | null }>(
    sql`SELECT id, code, name, short_name FROM subjects`,
  )
  const { rows: existing } = await tx.execute<{
    student_id: string
    academic_year: string
    exam_name: string
    subject_id: string
    marks: string | null
    absent: boolean
    max_marks: number
  }>(sql`SELECT student_id, academic_year, exam_name, subject_id, marks, absent, max_marks FROM past_marks`)
  return {
    currentYear: year.label,
    students: students.map((s) => ({ id: s.id, admissionNo: s.admission_no, name: s.name })),
    subjects: subjects.map((s) => ({ id: s.id, code: s.code, name: s.name, shortName: s.short_name })),
    existing: existing.map((e) => ({
      studentId: e.student_id,
      academicYear: e.academic_year,
      exam: e.exam_name,
      subjectId: e.subject_id,
      marks: e.marks === null ? null : Number(e.marks),
      absent: e.absent,
      maxMarks: e.max_marks,
    })),
  }
}

/** Writes one past_marks row per new row. The caller holds the series lock and has re-checked the rows. */
export async function commitPastMarks(
  scope: SchoolScope,
  rows: readonly ImportRowResult<PastMarksRecord>[],
  options: { nowMs: number; onProgress?: (done: number, total: number) => Promise<void> },
): Promise<{ created: Record<string, number>; records: CreatedRecord[] }> {
  const { tx, schoolId } = scope
  const records: CreatedRecord[] = []
  const values = rows.map((row) => {
    const r = row.record!
    const id = uuidv7(options.nowMs)
    records.push({ rowNo: row.rowNo, table: 'past_marks', id })
    return {
      id,
      schoolId,
      studentId: r.studentId,
      academicYear: r.academicYear,
      examName: r.exam,
      subjectId: r.subjectId,
      marks: r.marks === null ? null : String(r.marks),
      absent: r.absent,
      maxMarks: r.maxMarks,
      className: r.className,
    }
  })
  let done = 0
  for (const chunk of chunked(values, 1_000)) {
    await tx.insert(pastMarks).values(chunk)
    done += chunk.length
    await options.onProgress?.(done, values.length)
  }
  // Keyed by the kind, as the dialog reads it ("120 last year’s marks imported").
  return { created: { marks: values.length }, records }
}
