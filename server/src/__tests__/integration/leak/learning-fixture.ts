// Rows in the homework and syllabus tables (migration 0021: homework, homework_reads, homework_done, syllabus_plans,
// syllabus_chapters) for a leak-suite school. The API writes them as app_user inside withSchool; the fixture writes
// them as the superuser, like ground truth, since the leak checks only need rows for both schools to try to reach.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadLearningFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const one = async (text: string) => (await admin.query<{ id: string }>(text, [schoolId])).rows[0]!.id
  const sectionId = await one('SELECT id FROM sections WHERE school_id = $1 ORDER BY id LIMIT 1')
  const subjectId = await one('SELECT id FROM subjects WHERE school_id = $1 ORDER BY id LIMIT 1')
  const staffId = await one('SELECT id FROM staff WHERE school_id = $1 ORDER BY id LIMIT 1')
  const studentId = await one('SELECT id FROM students WHERE school_id = $1 ORDER BY id LIMIT 1')
  const guardianId = (
    await admin.query<{ id: string }>(
      'SELECT guardian_id AS id FROM student_guardians WHERE school_id = $1 AND student_id = $2 LIMIT 1',
      [schoolId, studentId],
    )
  ).rows[0]!.id
  const homeworkId = uuidv7()
  await admin.query(
    `INSERT INTO homework (id, school_id, section_id, subject_id, teacher_id, title, description, due_on, posted_on,
                           posted_at)
     VALUES ($1, $2, $3, $4, $5, 'Leak homework', 'Only this school may read it.', '2026-10-05', '2026-10-02', now())`,
    [homeworkId, schoolId, sectionId, subjectId, staffId],
  )
  await admin.query(
    `INSERT INTO homework_reads (school_id, homework_id, student_id, guardian_id, read_at) VALUES ($1, $2, $3, $4, now())`,
    [schoolId, homeworkId, studentId, guardianId],
  )
  await admin.query(
    `INSERT INTO homework_done (school_id, homework_id, student_id, guardian_id, done_at) VALUES ($1, $2, $3, $4, now())`,
    [schoolId, homeworkId, studentId, guardianId],
  )
  const planId = uuidv7()
  await admin.query(
    `INSERT INTO syllabus_plans (id, school_id, section_id, subject_id, teacher_id, last_updated_on)
     VALUES ($1, $2, $3, $4, $5, '2026-10-01')`,
    [planId, schoolId, sectionId, subjectId, staffId],
  )
  await admin.query(
    `INSERT INTO syllabus_chapters (id, school_id, plan_id, position, title, target_start, target_end, progress_pct)
     VALUES ($1, $2, $3, 1, 'Leak chapter', '2026-09-01', '2026-10-31', 40)`,
    [uuidv7(), schoolId, planId],
  )
}
