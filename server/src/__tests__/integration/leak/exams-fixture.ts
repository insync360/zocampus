// Rows in the exam tables (migration 0023: exams, exam_papers, marks, past_marks; 0026: mark_moderations,
// report_card_notes, report_cards) for a leak-suite school. The API writes them as app_user inside withSchool; the
// fixture writes them as the superuser, like ground truth, since the leak checks only need rows for both schools to try
// to reach. The database guards these tables for every role (0026), so the fixture gets its trail row the only way
// there is: a second paper is submitted and one of its marks changed with a moderation context.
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

  // 0026. The trail: a submitted paper (another subject of the same class), one mark changed in moderation.
  const otherSubjectId = (
    await admin.query<{ id: string }>('SELECT id FROM subjects WHERE school_id = $1 AND id <> $2 ORDER BY id LIMIT 1', [
      schoolId,
      subjectId,
    ])
  ).rows[0]!.id
  const moderatedPaperId = uuidv7()
  await admin.query(
    `INSERT INTO exam_papers (id, school_id, exam_id, section_id, subject_id, max_marks, paper_on)
     VALUES ($1, $2, $3, $4, $5, 80, '2026-10-06')`,
    [moderatedPaperId, schoolId, examId, sectionId, otherSubjectId],
  )
  await admin.query(`INSERT INTO marks (school_id, paper_id, student_id, marks) VALUES ($1, $2, $3, 40)`, [
    schoolId,
    moderatedPaperId,
    studentId,
  ])
  await admin.query(`UPDATE exam_papers SET status = 'submitted', submitted_at = now() WHERE id = $1`, [
    moderatedPaperId,
  ])
  const client = await admin.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT set_config('app.marks_moderation', $1, true)`, [
      JSON.stringify({ userId: uuidv7(), staffId: null, reason: 'Leak fixture' }),
    ])
    await client.query(`UPDATE marks SET marks = 41 WHERE paper_id = $1 AND student_id = $2`, [
      moderatedPaperId,
      studentId,
    ])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  await admin.query(
    `INSERT INTO report_card_notes (school_id, exam_id, student_id, remark) VALUES ($1, $2, $3, 'Leak remark')`,
    [schoolId, examId, studentId],
  )
  await admin.query(
    `INSERT INTO report_cards (id, school_id, exam_id, student_id, section_id, data, issued_at)
     VALUES ($1, $2, $3, $4, $5, '{"total": 42}'::jsonb, now())`,
    [uuidv7(), schoolId, examId, studentId, sectionId],
  )
}
