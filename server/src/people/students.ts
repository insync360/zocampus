// Students, their guardians and enrolments (Prompt 9; PRD CORE-2). Repositories take a SchoolScope (withSchool), so
// RLS limits every statement to the session's school; the routes decide who may see what (scope, field rules).
//
// A list is three statements whatever the page size: the page (with the total), the page's guardians, and the page's
// latest office-note dates. No per-row queries.
import { sql, type SQL } from 'drizzle-orm'
import type {
  ApiGuardian,
  ApiSection,
  ApiStudent,
  GuardianRelation,
  Page,
  StudentGender,
  StudentSort,
  StudentStatus,
  SortOrder,
} from '@shared/people'
import type { SchoolScope } from '../db/school-scope'
import { currentYear, uuidArray, likeEscape, sectionRef, type CurrentYear } from './common'

/** What a list may show: everything, or only some sections or children (authorizeList). */
export type StudentFilterScope =
  { all: true } | { sectionIds: readonly string[] } | { childIds: readonly string[] } | { none: true }

export interface StudentListOptions {
  q?: string
  sectionId?: string
  className?: string
  status: StudentStatus | 'all'
  sort: StudentSort
  order: SortOrder
  page: number
  limit: number
  /** Search guardian phone digits too (roles with guardian_phones only). */
  searchPhones: boolean
  scope: StudentFilterScope
}

interface StudentRow extends Record<string, unknown> {
  id: string
  admission_no: string
  first_name: string
  last_name: string | null
  dob: string
  gender: StudentGender
  house: string | null
  apaar_id: string | null
  status: StudentStatus
  created_at: Date | string
  enrolment_id: string | null
  section_id: string | null
  roll_no: number | null
  enrolment_starts_on: string | null
  class_name: string | null
  section_name: string | null
}

const ORDER: Record<StudentSort, SQL[]> = {
  name: [sql`s.first_name`, sql`s.last_name`],
  admissionNo: [sql`s.admission_no`],
  class: [sql`cl.sort_order`, sql`cl.name`, sql`sec.name`, sql`e.roll_no`],
  rollNo: [sql`e.roll_no`],
  createdAt: [sql`s.created_at`],
}

/**
 * Students with their place in class in the year the request works in. This year: the active enrolment (at most one).
 * An archived year (Prompt 34), whose enrolments the rollover closed: the place each student held when the year
 * ended (their last one that year), so the year's class lists read as they stood.
 */
function fromStudents(year: Pick<CurrentYear, 'id' | 'archived'> | null): SQL {
  const places = !year
    ? sql`LEFT JOIN enrolments e ON false`
    : year.archived
      ? sql`LEFT JOIN LATERAL (
          SELECT en.* FROM enrolments en
           WHERE en.school_id = s.school_id AND en.student_id = s.id AND en.academic_year_id = ${year.id}
           ORDER BY en.starts_on DESC, en.created_at DESC, en.id DESC LIMIT 1) e ON true`
      : sql`LEFT JOIN enrolments e ON e.school_id = s.school_id AND e.student_id = s.id AND e.status = 'active'
          AND e.academic_year_id = ${year.id}`
  return sql`FROM students s
    ${places}
    LEFT JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
    LEFT JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id`
}

const SELECT_STUDENT = sql`SELECT s.id, s.admission_no, s.first_name, s.last_name, s.dob::text AS dob, s.gender, s.house,
    s.apaar_id, s.status, s.created_at, e.id AS enrolment_id, e.section_id, e.roll_no,
    e.starts_on::text AS enrolment_starts_on, cl.name AS class_name, sec.name AS section_name`

function scopeCondition(scope: StudentFilterScope): SQL {
  if ('all' in scope) return sql`true`
  if ('none' in scope) return sql`false`
  if ('sectionIds' in scope) {
    return scope.sectionIds.length ? sql`e.section_id = ANY(${uuidArray([...scope.sectionIds])})` : sql`false`
  }
  return scope.childIds.length ? sql`s.id = ANY(${uuidArray([...scope.childIds])})` : sql`false`
}

export async function listStudents(scope: SchoolScope, options: StudentListOptions): Promise<Page<ApiStudent>> {
  const year = await currentYear(scope)
  const where: SQL[] = [scopeCondition(options.scope)]
  // An archived year's list is everyone who had a class that year, whatever became of them since: "active" there
  // means "in a class then", not the student's status today.
  if (year?.archived && options.status === 'active') where.push(sql`e.id IS NOT NULL`)
  else if (options.status !== 'all') where.push(sql`s.status = ${options.status}`)
  if (options.sectionId) where.push(sql`e.section_id = ${options.sectionId}`)
  if (options.className) where.push(sql`cl.name = ${options.className}`)
  const q = options.q?.trim()
  if (q) {
    const pattern = `%${likeEscape(q)}%`
    const digits = q.replace(/\D/g, '')
    const phone = options.searchPhones && digits.length >= 3 ? sql`OR g.phone LIKE ${`%${digits}%`}` : sql``
    where.push(sql`(
      (s.first_name || ' ' || coalesce(s.last_name, '')) ILIKE ${pattern}
      OR s.admission_no ILIKE ${pattern}
      OR EXISTS (
        SELECT 1 FROM student_guardians sg
          JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
         WHERE sg.school_id = s.school_id AND sg.student_id = s.id AND (g.name ILIKE ${pattern} ${phone})
      )
    )`)
  }
  const condition = sql.join(where, sql` AND `)
  const direction = options.order === 'desc' ? sql`DESC NULLS LAST` : sql`ASC NULLS LAST`
  const orderBy = sql.join([...ORDER[options.sort].map((column) => sql`${column} ${direction}`), sql`s.id`], sql`, `)
  const from = fromStudents(year)
  const { rows: totals } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n ${from} WHERE ${condition}`,
  )
  const { rows } = await scope.tx.execute<StudentRow>(
    sql`${SELECT_STUDENT} ${from} WHERE ${condition} ORDER BY ${orderBy}
        LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`,
  )
  return { items: await toApiStudents(scope, rows), total: totals[0]?.n ?? 0, page: options.page, limit: options.limit }
}

/** One student (any status), or null. */
export async function getStudent(scope: SchoolScope, id: string): Promise<ApiStudent | null> {
  const year = await currentYear(scope)
  const { rows } = await scope.tx.execute<StudentRow>(
    sql`${SELECT_STUDENT} ${fromStudents(year)} WHERE s.id = ${id}`,
  )
  const [student] = await toApiStudents(scope, rows)
  return student ?? null
}

/** What scope checks need about a student: their section this year (null when not placed). Null when missing. */
export async function studentRef(scope: SchoolScope, id: string): Promise<{ sectionId: string | null } | null> {
  const year = await currentYear(scope)
  const { rows } = await scope.tx.execute<{ section_id: string | null }>(
    sql`SELECT e.section_id ${fromStudents(year)} WHERE s.id = ${id}`,
  )
  return rows[0] ? { sectionId: rows[0].section_id } : null
}

async function toApiStudents(scope: SchoolScope, rows: StudentRow[]): Promise<ApiStudent[]> {
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const { rows: links } = await scope.tx.execute<{
    student_id: string
    id: string
    name: string
    relation: GuardianRelation
    is_primary: boolean
    phone: string
    email: string | null
    language: string
    has_whatsapp: boolean
  }>(
    sql`SELECT sg.student_id, g.id, g.name, sg.relation, sg.is_primary, g.phone, g.email, g.language, g.has_whatsapp
          FROM student_guardians sg
          JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
         WHERE sg.student_id = ANY(${uuidArray(ids)})
         ORDER BY sg.is_primary DESC, g.name, g.id`,
  )
  const { rows: notes } = await scope.tx.execute<{ student_id: string; last: string }>(
    sql`SELECT student_id, max(note_date)::text AS last FROM student_notes
         WHERE student_id = ANY(${uuidArray(ids)}) GROUP BY student_id`,
  )
  const lastNote = new Map(notes.map((n) => [n.student_id, n.last]))
  const guardiansOf = new Map<string, ApiGuardian[]>()
  for (const g of links) {
    const list = guardiansOf.get(g.student_id) ?? []
    list.push({
      id: g.id,
      name: g.name,
      relation: g.relation,
      isPrimary: g.is_primary,
      phone: g.phone,
      email: g.email,
      language: g.language,
      hasWhatsapp: g.has_whatsapp,
    })
    guardiansOf.set(g.student_id, list)
  }
  return rows.map((r) => ({
    id: r.id,
    admissionNo: r.admission_no,
    firstName: r.first_name,
    lastName: r.last_name,
    dob: r.dob,
    gender: r.gender,
    house: r.house,
    apaarId: r.apaar_id,
    status: r.status,
    enrolment:
      r.enrolment_id && r.section_id && r.class_name !== null && r.section_name !== null
        ? {
            id: r.enrolment_id,
            sectionId: r.section_id,
            section: sectionRef(r.section_id, r.class_name, r.section_name),
            rollNo: r.roll_no,
            startsOn: r.enrolment_starts_on!,
          }
        : null,
    guardians: guardiansOf.get(r.id) ?? [],
    lastNoteOn: lastNote.get(r.id) ?? null,
    createdAt: new Date(r.created_at).toISOString(),
  }))
}

/** This year's sections, in school order, limited to the caller's scope. */
export async function listSections(scope: SchoolScope, filter: StudentFilterScope): Promise<ApiSection[]> {
  const year = await currentYear(scope)
  if (!year) return []
  const condition =
    'all' in filter
      ? sql`true`
      : 'none' in filter
        ? sql`false`
        : 'sectionIds' in filter
          ? filter.sectionIds.length
            ? sql`sec.id = ANY(${uuidArray([...filter.sectionIds])})`
            : sql`false`
          : filter.childIds.length
            ? sql`sec.id IN (SELECT e.section_id FROM enrolments e WHERE e.status = 'active'
                   AND e.academic_year_id = ${year.id} AND e.student_id = ANY(${uuidArray([...filter.childIds])}))`
            : sql`false`
  const { rows } = await scope.tx.execute<{
    id: string
    class_name: string
    section_name: string
    academic_year_id: string
    room: string | null
    class_teacher_id: string | null
    sort_order: number
  }>(
    sql`SELECT sec.id, cl.name AS class_name, sec.name AS section_name, sec.academic_year_id, sec.room,
               sec.class_teacher_id, cl.sort_order
          FROM sections sec JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
         WHERE sec.academic_year_id = ${year.id} AND ${condition}
         ORDER BY cl.sort_order, cl.name, sec.name`,
  )
  return rows.map((r) => ({
    ...sectionRef(r.id, r.class_name, r.section_name),
    academicYearId: r.academic_year_id,
    room: r.room,
    classTeacherId: r.class_teacher_id,
    classSortOrder: r.sort_order,
  }))
}

/** A section of the current year, or null. */
export async function sectionThisYear(
  scope: SchoolScope,
  sectionId: string,
): Promise<{ id: string; academicYearId: string } | null> {
  const year = await currentYear(scope)
  if (!year) return null
  const { rows } = await scope.tx.execute<{ id: string }>(
    sql`SELECT id FROM sections WHERE id = ${sectionId} AND academic_year_id = ${year.id}`,
  )
  return rows[0] ? { id: rows[0].id, academicYearId: year.id } : null
}
