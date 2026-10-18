// Writes to students, guardians and enrolments (Prompt 9). Each runs inside the route's withSchoolFor transaction,
// with its audit entry, so the change and the entry commit or roll back together. Phones arrive already in E.164
// (the routes' zod schemas convert them).
//
// Since Prompt 34 an admission, a change of section and a change of status each write their dated event in the
// student's lifecycle history (src/lifecycle), and a change of status goes through the lifecycle's own transitions.
import { and, eq, inArray, sql } from 'drizzle-orm'
import { nextInSeries, type GuardianRelation, type StudentGender, type StudentStatus } from '@shared/people'
import { enrolments, guardians, studentGuardians, students } from '../db/core-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import { currentYear, lockSeries, mapConstraintErrors } from './common'
import { sectionThisYear } from './students'
import { recordEvent, type LifecycleActor } from '../lifecycle/events'
import { changeStatus, endClosedPlacesBy } from '../lifecycle/transitions'

const DUPLICATE = {
  admission_no: 'A student with that admission number is already on file.',
  apaar: 'A student with that APAAR ID is already on file.',
  roll: 'That roll number is taken in the section.',
}

export interface NewStudentInput {
  admissionNo?: string
  firstName: string
  lastName?: string
  dob: string
  gender: StudentGender
  house?: string
  apaarId?: string
  sectionId: string
  rollNo?: number
  guardians: {
    name: string
    relation: GuardianRelation
    phone: string
    email?: string
    language: string
    hasWhatsapp: boolean
  }[]
}

/** The series new admission numbers take: "<letters>-<year>-", letters from the school's existing numbers. */
export function admissionPrefix(numbers: readonly string[], startYear: string): string {
  // "APS-2019-1004" → "APS": the school's own letters (the most common), whatever the year in the middle.
  const counts = new Map<string, number>()
  for (const n of numbers) {
    const letters = /^([A-Za-z]+)-\d{4}-\d+$/.exec(n)?.[1]
    if (letters) counts.set(letters, (counts.get(letters) ?? 0) + 1)
  }
  const letters = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'ADM'
  return `${letters}-${startYear}-`
}

/** The next admission number: "<letters>-<this year's start>-<0001>", letters from the school's existing numbers. */
async function nextAdmissionNo(scope: SchoolScope, startYear: string): Promise<string> {
  const { rows } = await scope.tx.execute<{ admission_no: string }>(sql`SELECT admission_no FROM students`)
  const numbers = rows.map((r) => r.admission_no)
  return nextInSeries(numbers, admissionPrefix(numbers, startYear), 4)
}

/** The next free roll number in a section (this year's active enrolments). */
async function nextRollNo(scope: SchoolScope, academicYearId: string, sectionId: string): Promise<number> {
  const { rows } = await scope.tx.execute<{ n: number }>(
    sql`SELECT coalesce(max(roll_no), 0)::int + 1 AS n FROM enrolments
         WHERE academic_year_id = ${academicYearId} AND section_id = ${sectionId} AND status = 'active'`,
  )
  return rows[0]?.n ?? 1
}

/** Creates the student, their guardians and links, and an active enrolment. Returns the new id. */
export async function createStudent(
  scope: SchoolScope,
  clock: Clock,
  input: NewStudentInput,
  actor: LifecycleActor,
): Promise<string> {
  const section = await sectionThisYear(scope, input.sectionId)
  if (!section) throw new AppError('bad_request', 'Choose a section of this academic year.')
  const year = (await currentYear(scope))!
  await lockSeries(scope, 'people.students')
  const admissionNo = input.admissionNo ?? (await nextAdmissionNo(scope, year.startsOn.slice(0, 4)))
  const rollNo = input.rollNo ?? (await nextRollNo(scope, section.academicYearId, section.id))
  const today = clock.todayIST()
  const startsOn = today < year.startsOn ? year.startsOn : today
  const id = uuidv7(clock.now().getTime())
  const enrolmentId = uuidv7(clock.now().getTime())
  const { schoolId, tx } = scope
  await mapConstraintErrors(async () => {
    await tx.insert(students).values({
      id,
      schoolId,
      admissionNo,
      firstName: input.firstName,
      lastName: input.lastName || null,
      dob: input.dob,
      gender: input.gender,
      house: input.house || null,
      apaarId: input.apaarId || null,
    })
    const rows = input.guardians.map((g) => ({
      id: uuidv7(clock.now().getTime()),
      schoolId,
      name: g.name,
      phone: g.phone,
      email: g.email || null,
      language: g.language,
      hasWhatsapp: g.hasWhatsapp,
    }))
    await tx.insert(guardians).values(rows)
    await tx.insert(studentGuardians).values(
      rows.map((g, i) => ({
        schoolId,
        studentId: id,
        guardianId: g.id,
        relation: input.guardians[i]!.relation,
        isPrimary: i === 0,
      })),
    )
    await tx.insert(enrolments).values({
      id: enrolmentId,
      schoolId,
      studentId: id,
      academicYearId: section.academicYearId,
      sectionId: section.id,
      rollNo,
      status: 'active',
      startsOn,
    })
  }, DUPLICATE)
  await recordEvent(
    scope,
    clock,
    {
      studentId: id,
      kind: 'admitted',
      effectiveOn: startsOn,
      fromStatus: null,
      toStatus: 'active',
      yearId: section.academicYearId,
      toEnrolmentId: enrolmentId,
    },
    actor,
  )
  return id
}

export interface StudentChanges {
  firstName?: string
  lastName?: string | null
  dob?: string
  gender?: StudentGender
  house?: string | null
  apaarId?: string | null
  status?: StudentStatus
  rollNo?: number
}

/** The student's editable fields and current roll number, as the audit log compares them. */
export async function studentSnapshot(scope: SchoolScope, id: string): Promise<Record<string, unknown> | null> {
  const year = await currentYear(scope)
  const { rows } = await scope.tx.execute<Record<string, unknown>>(
    sql`SELECT s.first_name AS "firstName", s.last_name AS "lastName", s.dob::text AS dob, s.gender, s.house,
               s.apaar_id AS "apaarId", s.status, e.roll_no AS "rollNo", e.section_id AS "sectionId"
          FROM students s
          LEFT JOIN enrolments e ON e.school_id = s.school_id AND e.student_id = s.id AND e.status = 'active'
               AND e.academic_year_id = ${year?.id ?? null}
         WHERE s.id = ${id}`,
  )
  return rows[0] ?? null
}

/**
 * Applies the changes. A change of status is a lifecycle transition (src/lifecycle/transitions.ts): a student who
 * stops being active has their places in class closed and the event recorded; becoming active again, or a roll number,
 * needs an active enrolment this year (409 otherwise: PUT /students/:id/enrolment places them).
 */
export async function updateStudent(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  changes: StudentChanges,
  actor: LifecycleActor,
) {
  const { tx } = scope
  const { rollNo, status, ...fields } = changes
  const year = await currentYear(scope)
  const active = and(
    eq(enrolments.studentId, id),
    eq(enrolments.academicYearId, year?.id ?? '00000000-0000-0000-0000-000000000000'),
    eq(enrolments.status, 'active'),
  )
  // An active student always has a section this year, and a roll number needs one: place them first.
  if (rollNo !== undefined) {
    const [placed] = year ? await tx.select({ id: enrolments.id }).from(enrolments).where(active) : []
    if (!placed) {
      throw new AppError(
        'conflict',
        'The student has no section this year. Place them in one first (PUT /students/:id/enrolment).',
      )
    }
  }
  await mapConstraintErrors(async () => {
    if (Object.keys(fields).length) await tx.update(students).set(fields).where(eq(students.id, id))
    if (!year) return
    if (rollNo !== undefined) await tx.update(enrolments).set({ rollNo }).where(active)
  }, DUPLICATE)
  if (status !== undefined) await changeStatus(scope, clock, id, status, actor)
}

/** Today, but never before the enrolment's year began (ends_on >= starts_on). */
const endDate = (clock: Clock, yearStart: string) => {
  const today = clock.todayIST()
  return today < yearStart ? yearStart : today
}

/** Moves the student to another section of this year: the old enrolment is closed as transferred, a new one opens. */
export async function changeEnrolment(
  scope: SchoolScope,
  clock: Clock,
  studentId: string,
  input: { sectionId: string; rollNo?: number },
  actor: LifecycleActor,
): Promise<{
  before: { sectionId: string | null; rollNo: number | null }
  after: { sectionId: string; rollNo: number }
}> {
  const section = await sectionThisYear(scope, input.sectionId)
  if (!section) throw new AppError('bad_request', 'Choose a section of this academic year.')
  const year = (await currentYear(scope))!
  await lockSeries(scope, 'people.students')
  const { tx, schoolId } = scope
  const [old] = await tx
    .select({
      id: enrolments.id,
      sectionId: enrolments.sectionId,
      rollNo: enrolments.rollNo,
      startsOn: enrolments.startsOn,
    })
    .from(enrolments)
    .where(
      and(eq(enrolments.studentId, studentId), eq(enrolments.academicYearId, year.id), eq(enrolments.status, 'active')),
    )
  const before = { sectionId: old?.sectionId ?? null, rollNo: old?.rollNo ?? null }
  if (old && old.sectionId === section.id && (input.rollNo === undefined || input.rollNo === old.rollNo)) {
    return { before, after: { sectionId: section.id, rollNo: old.rollNo ?? 0 } }
  }
  const today = endDate(clock, year.startsOn)
  const rollNo = input.rollNo ?? (await nextRollNo(scope, year.id, section.id))
  const newId = uuidv7(clock.now().getTime())
  // A place closed earlier today by a withdrawal ends tomorrow: it stops here, where the new one begins.
  await endClosedPlacesBy(scope, studentId, today)
  await mapConstraintErrors(async () => {
    if (old) {
      // Closed today; a same-day correction keeps the row's own start (ends_on >= starts_on).
      const endsOn = today < old.startsOn ? old.startsOn : today
      await tx.update(enrolments).set({ status: 'transferred', endsOn }).where(eq(enrolments.id, old.id))
    }
    await tx.insert(enrolments).values({
      id: newId,
      schoolId,
      studentId,
      academicYearId: year.id,
      sectionId: section.id,
      rollNo,
      status: 'active',
      startsOn: today,
    })
  }, DUPLICATE)
  // Only a student who is at the school has a history to add to (placing someone who left is a reinstatement's job).
  const [student] = await tx.select({ status: students.status }).from(students).where(eq(students.id, studentId))
  if (student?.status === 'active') {
    await recordEvent(
      scope,
      clock,
      {
        studentId,
        kind: 'section_changed',
        effectiveOn: today,
        fromStatus: 'active',
        toStatus: 'active',
        yearId: year.id,
        fromEnrolmentId: old?.id ?? null,
        toEnrolmentId: newId,
      },
      actor,
    )
  }
  return { before, after: { sectionId: section.id, rollNo } }
}

/** The guardian's fields and links (students, with their sections this year), or null. */
export async function guardianWithLinks(scope: SchoolScope, id: string) {
  const year = await currentYear(scope)
  const { rows } = await scope.tx.execute<{
    name: string
    phone: string
    email: string | null
    language: string
    has_whatsapp: boolean
    student_id: string | null
    relation: GuardianRelation | null
    section_id: string | null
  }>(
    sql`SELECT g.name, g.phone, g.email, g.language, g.has_whatsapp, sg.student_id, sg.relation, e.section_id
          FROM guardians g
          LEFT JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
          LEFT JOIN enrolments e ON e.school_id = sg.school_id AND e.student_id = sg.student_id AND e.status = 'active'
               AND e.academic_year_id = ${year?.id ?? null}
         WHERE g.id = ${id}`,
  )
  const first = rows[0]
  if (!first) return null
  return {
    fields: {
      name: first.name,
      phone: first.phone,
      email: first.email,
      language: first.language,
      hasWhatsapp: first.has_whatsapp,
    },
    links: rows
      .filter((r) => r.student_id)
      .map((r) => ({ studentId: r.student_id!, sectionId: r.section_id, relation: r.relation! })),
  }
}

export async function updateGuardian(
  scope: SchoolScope,
  id: string,
  changes: {
    name?: string
    phone?: string
    email?: string | null
    language?: string
    hasWhatsapp?: boolean
    relation?: GuardianRelation
  },
  /** The children whose link `relation` changes: only those in the caller's scope. */
  studentIds: readonly string[],
) {
  const { relation, ...fields } = changes
  await mapConstraintErrors(async () => {
    if (Object.keys(fields).length) await scope.tx.update(guardians).set(fields).where(eq(guardians.id, id))
    if (relation && studentIds.length) {
      await scope.tx
        .update(studentGuardians)
        .set({ relation })
        .where(and(eq(studentGuardians.guardianId, id), inArray(studentGuardians.studentId, [...studentIds])))
    }
  }, {})
}
