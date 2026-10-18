// The students a dashboard list or a report names (Prompt 27): active students with their section this year, roll
// number and first guardian, read in one statement whatever the size (keyset-paged for the exports).
import { sql, type SQL } from 'drizzle-orm'
import type { ApiReportStudent } from '@shared/dashboards'
import type { SchoolScope } from '../db/school-scope'
import type { ListScope } from '../http/permission'

export interface DirectoryFilter {
  /** What the caller may see (authorizeList): the whole school, a teacher's sections or a parent's children. */
  scope: ListScope
  sectionId?: string
  className?: string
  /** Only these students. */
  studentIds?: readonly string[]
  /** Only students with no APAAR id. */
  missingApaar?: boolean
}

export interface DirectoryRow extends ApiReportStudent {
  apaarId: string | null
}

const uuids = (ids: readonly string[]): SQL => sql`${sql.param([...ids])}::uuid[]`

function conditions(filter: DirectoryFilter): SQL {
  const where: SQL[] = [sql`s.status = 'active'`]
  const { scope } = filter
  if ('sectionIds' in scope) where.push(sql`e.section_id = ANY(${uuids(scope.sectionIds)})`)
  else if ('childIds' in scope) where.push(sql`s.id = ANY(${uuids(scope.childIds)})`)
  // A role with only its own staff record sees no students.
  else if (!('all' in scope)) where.push(sql`FALSE`)
  if (filter.sectionId) where.push(sql`e.section_id = ${filter.sectionId}`)
  if (filter.className) where.push(sql`e.class_name = ${filter.className}`)
  if (filter.studentIds) where.push(sql`s.id = ANY(${uuids(filter.studentIds)})`)
  if (filter.missingApaar) where.push(sql`(s.apaar_id IS NULL OR btrim(s.apaar_id) = '')`)
  return sql.join(where, sql` AND `)
}

/** Students joined to their section this year (the active enrolment) and their first guardian (primary first). */
const FROM = sql`
  FROM students s
  LEFT JOIN LATERAL (
    SELECT en.section_id, en.roll_no, sec.name AS section_name, c.name AS class_name, c.sort_order
      FROM enrolments en
      JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id AND y.id = (SELECT app_year_id())
      JOIN sections sec ON sec.school_id = en.school_id AND sec.id = en.section_id
      JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
     WHERE en.school_id = s.school_id AND en.student_id = s.id AND en.status = 'active'
     ORDER BY en.starts_on DESC LIMIT 1
  ) e ON true
  LEFT JOIN LATERAL (
    SELECT g.name, g.phone
      FROM student_guardians sg
      JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
     WHERE sg.school_id = s.school_id AND sg.student_id = s.id
     ORDER BY sg.is_primary DESC, g.name, g.id LIMIT 1
  ) g ON true`

type Row = {
  id: string
  admission_no: string
  first_name: string
  last_name: string | null
  apaar_id: string | null
  section_id: string | null
  section_name: string | null
  class_name: string | null
  roll_no: number | null
  guardian_name: string | null
  guardian_phone: string | null
}

const toRow = (r: Row): DirectoryRow => ({
  id: r.id,
  admissionNo: r.admission_no,
  name: [r.first_name, r.last_name].filter(Boolean).join(' '),
  sectionId: r.section_id,
  sectionLabel: r.class_name && r.section_name ? `${r.class_name}-${r.section_name}` : null,
  className: r.class_name,
  rollNo: r.roll_no,
  guardianName: r.guardian_name,
  guardianPhone: r.guardian_phone,
  apaarId: r.apaar_id,
})

/** How many students a filter matches. */
export async function countDirectory({ tx }: SchoolScope, filter: DirectoryFilter): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n ${FROM} WHERE ${conditions(filter)}`)
  return rows[0]?.n ?? 0
}

/**
 * A page of students in class, section and roll order (then id, so the order is total and pages never overlap). A
 * school's students are a few thousand at most, so an export's pages are read by offset.
 */
export async function directoryPage(
  { tx }: SchoolScope,
  filter: DirectoryFilter,
  limit: number,
  offset = 0,
): Promise<DirectoryRow[]> {
  const { rows } = await tx.execute<Row>(sql`
    SELECT s.id, s.admission_no, s.first_name, s.last_name, s.apaar_id, e.section_id, e.section_name, e.class_name,
           e.roll_no, g.name AS guardian_name, g.phone AS guardian_phone
      ${FROM}
     WHERE ${conditions(filter)}
     ORDER BY e.sort_order NULLS LAST, e.class_name NULLS LAST, e.section_name NULLS LAST, e.roll_no NULLS LAST,
              s.first_name, s.id
     LIMIT ${limit} OFFSET ${offset}`)
  return rows.map(toRow)
}

/** The ids of the students a filter matches, in the directory's order (an export lists them once, then pages by id). */
export async function directoryIds({ tx }: SchoolScope, filter: DirectoryFilter, limit: number): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT s.id ${FROM}
     WHERE ${conditions(filter)}
     ORDER BY e.sort_order NULLS LAST, e.class_name NULLS LAST, e.section_name NULLS LAST, e.roll_no NULLS LAST,
              s.first_name, s.id
     LIMIT ${limit}`)
  return rows.map((r) => r.id)
}

/** The ids and admission numbers of the students in a scope (for the per-student figures). */
export async function scopedStudents(
  { tx }: SchoolScope,
  scope: ListScope,
): Promise<{ id: string; admissionNo: string }[]> {
  const { rows } = await tx.execute<{ id: string; admission_no: string }>(sql`
    SELECT s.id, s.admission_no ${'all' in scope ? sql`FROM students s` : FROM}
     WHERE ${conditions({ scope })} ORDER BY s.id`)
  return rows.map((r) => ({ id: r.id, admissionNo: r.admission_no }))
}

/** Staff on the rolls on a day (someone who has left counts up to their last working day). */
export async function staffOnRolls({ tx }: SchoolScope, date: string): Promise<{ id: string; employeeId: string }[]> {
  const { rows } = await tx.execute<{ id: string; employee_id: string }>(sql`
    SELECT id, employee_id FROM staff WHERE status <> 'left' OR last_working_day >= ${date}::date ORDER BY id`)
  return rows.map((r) => ({ id: r.id, employeeId: r.employee_id }))
}
