// Students as the fee screens name them (Prompt 18): name, admission number, this year's section and roll. One query
// for any number of students (no N+1 for a queue or a register).
import { sql } from 'drizzle-orm'
import type { ApiFeeStudent } from '@shared/fee-concessions'
import type { SchoolScope } from '../db/school-scope'

export async function feeStudents(
  { tx }: SchoolScope,
  studentIds: readonly string[],
  yearId: string,
): Promise<Map<string, ApiFeeStudent>> {
  const ids = [...new Set(studentIds)]
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<{
    id: string
    first_name: string
    last_name: string | null
    admission_no: string
    section_label: string | null
    roll_no: number | null
  }>(sql`
    SELECT s.id, s.first_name, s.last_name, s.admission_no, e.section_label, e.roll_no
      FROM students s
      LEFT JOIN LATERAL (
        SELECT c.name || '-' || sec.name AS section_label, en.roll_no
          FROM enrolments en JOIN sections sec ON sec.id = en.section_id JOIN classes c ON c.id = sec.class_id
         WHERE en.student_id = s.id AND en.academic_year_id = ${yearId}
         ORDER BY (en.status = 'active') DESC, en.starts_on DESC LIMIT 1
      ) e ON true
     WHERE s.id = ANY(${sql.param(ids)}::uuid[])`)
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        name: [r.first_name, r.last_name].filter(Boolean).join(' '),
        admissionNo: r.admission_no,
        sectionLabel: r.section_label,
        rollNo: r.roll_no,
      },
    ]),
  )
}

/** A student the map doesn't have (deleted under a reset mid-read): never an empty name on screen. */
export const unknownStudent = (id: string): ApiFeeStudent => ({
  id,
  name: 'Student',
  admissionNo: '',
  sectionLabel: null,
  rollNo: null,
})
