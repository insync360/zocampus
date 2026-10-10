// Rows in the exam tables (migration 0023: exams, exam_papers, marks, past_marks) for a leak-suite school. The API writes
// them as app_user inside withSchool; the fixture writes them as the superuser, like ground truth, since the leak checks
// only need rows for both schools to try to reach.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadExamsFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const one = async (text: string) => (await admin.query<{ id: string }>(text, [schoolId])).rows[0]!.id
  const yearId = await one('SELECT id FROM academic_years WHERE school_id = $1 ORDER BY is_current DESC, id LIMIT 1')
  const sectionId = await one('SELECT id FROM sections WHERE school_id = $1 ORDER BY id LIMIT 1')
  const subjectId = await one('SELECT id FROM subjects WHERE school_id = $1 ORDER BY id LIMIT 1')
  const studentId = await one('SELECT id FROM students WHERE school_id = $1 ORDER BY id LIMIT 1')
  const examId = uuidv7()
  await admin.query(
    `INSERT INTO exams (id, school_id, academic_year_id, name, term, status)
     VALUES ($1, $2, $3, 'Leak exam', 'Term 1', 'marks_entry')`,
    [examId, schoolId, yearId],
  )
  const paperId = uuidv7()
  await admin.query(
    `INSERT INTO exam_papers (id, school_id, exam_id, section_id, subject_id, max_marks, paper_on)
     VALUES ($1, $2, $3, $4, $5, 80, '2026-10-05')`,
    [paperId, schoolId, examId, sectionId, subjectId],
  )
  await admin.query(`INSERT INTO marks (school_id, paper_id, student_id, marks) VALUES ($1, $2, $3, 42)`, [
    schoolId,
    paperId,
    studentId,
  ])
  await admin.query(
    `INSERT INTO past_marks (id, school_id, student_id, academic_year, exam_name, subject_id, marks, max_marks)
     VALUES ($1, $2, $3, '2025-26', 'Annual examination', $4, 61, 80)`,
    [uuidv7(), schoolId, studentId, subjectId],
  )
}
