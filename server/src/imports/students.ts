// Students + guardians imports (Prompt 10): the school's records the rules check against, and the commit that writes
// the new students, their guardians, the links and this year's enrolments, in bulk, inside the commit's transaction.
import { sql } from 'drizzle-orm'
import { nextInSeries } from '@shared/people'
import type { ImportRowResult, StudentImportContext, StudentImportRecord } from '@shared/import-rules'
import { enrolments, guardians, studentGuardians, students } from '../db/core-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { currentYear, type CurrentYear } from '../people/common'
import { admissionPrefix } from '../people/student-writes'
import type { CreatedRecord } from './batches'
import { chunked, counter } from './util'

export interface StudentContext extends StudentImportContext {
  year: CurrentYear
}

/** This year's sections and the school's students, roll numbers and guardians, as the rules take them. */
export async function studentContext(scope: SchoolScope, today: string): Promise<StudentContext> {
  const year = await currentYear(scope)
  if (!year) throw new AppError('conflict', 'Set up the academic year and its sections before importing students.')
  const { tx } = scope
  const sections = await tx.execute<{ id: string; class_name: string; section_name: string }>(
    sql`SELECT sec.id, cl.name AS class_name, sec.name AS section_name
          FROM sections sec JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
         WHERE sec.academic_year_id = ${year.id}`,
  )
  const people = await tx.execute<{
    id: string
    admission_no: string
    first_name: string
    last_name: string | null
    dob: string
    apaar_id: string | null
  }>(sql`SELECT id, admission_no, first_name, last_name, dob::text AS dob, apaar_id FROM students`)
  const rolls = await tx.execute<{ section_id: string; roll_no: number }>(
    sql`SELECT section_id, roll_no FROM enrolments
         WHERE academic_year_id = ${year.id} AND status = 'active' AND roll_no IS NOT NULL`,
  )
  const parents = await tx.execute<{ id: string; name: string; phone: string }>(
    sql`SELECT id, name, phone FROM guardians`,
  )
  return {
    year,
    today,
    sections: sections.rows.map((s) => ({ id: s.id, className: s.class_name, sectionName: s.section_name })),
    students: people.rows.map((s) => ({
      id: s.id,
      admissionNo: s.admission_no,
      firstName: s.first_name,
      lastName: s.last_name,
      dob: s.dob,
      apaarId: s.apaar_id,
    })),
    rolls: rolls.rows.map((r) => ({ sectionId: r.section_id, rollNo: Number(r.roll_no) })),
    guardians: parents.rows,
  }
}

/**
 * Writes the rows' students: admission numbers left blank take the next in the school's series, roll numbers left
 * blank the next free one in the section; each guardian is created once (siblings share them) unless already on file.
 * The caller holds the people.students series lock and has re-checked the rows against `ctx` in this transaction.
 */
export async function commitStudents(
  scope: SchoolScope,
  rows: readonly ImportRowResult<StudentImportRecord>[],
  ctx: StudentContext,
  options: { today: string; nowMs: number; onProgress?: (done: number, total: number) => Promise<void> },
): Promise<{ created: Record<string, number>; records: CreatedRecord[] }> {
  const { schoolId, tx } = scope
  const { year } = ctx
  const startsOn = options.today < year.startsOn ? year.startsOn : options.today

  const numbers = [
    ...ctx.students.map((s) => s.admissionNo),
    ...rows.flatMap((r) => (r.record!.admissionNo ? [r.record!.admissionNo] : [])),
  ]
  const prefix = admissionPrefix(numbers, year.startsOn.slice(0, 4))
  const nextAdmission = counter(nextInSeries(numbers, prefix, 4), prefix)

  // The highest roll number per section, counting the file's own, so a blank one never takes a number in use.
  const highest = new Map<string, number>()
  const bump = (section: string, roll: number) => highest.set(section, Math.max(highest.get(section) ?? 0, roll))
  for (const r of ctx.rolls) bump(r.sectionId, r.rollNo)
  for (const r of rows) if (r.record!.rollNo) bump(r.record!.sectionId, r.record!.rollNo)

  const records: CreatedRecord[] = []
  const guardianIds = new Map<string, string>()
  const newGuardians: (typeof guardians.$inferInsert)[] = []
  const studentRows: (typeof students.$inferInsert)[] = []
  const links: (typeof studentGuardians.$inferInsert)[] = []
  const enrolmentRows: (typeof enrolments.$inferInsert)[] = []

  for (const row of rows) {
    const record = row.record!
    const id = uuidv7(options.nowMs)
    let rollNo = record.rollNo
    if (!rollNo) {
      rollNo = (highest.get(record.sectionId) ?? 0) + 1
      highest.set(record.sectionId, rollNo)
    }
    studentRows.push({
      id,
      schoolId,
      admissionNo: record.admissionNo ?? nextAdmission(),
      firstName: record.firstName,
      lastName: record.lastName,
      dob: record.dob,
      gender: record.gender,
      house: record.house,
      apaarId: record.apaarId,
    })
    records.push({ rowNo: row.rowNo, table: 'students', id })
    for (const g of record.guardians) {
      let guardianId = g.existingId ?? guardianIds.get(g.key)
      if (!guardianId) {
        guardianId = uuidv7(options.nowMs)
        newGuardians.push({
          id: guardianId,
          schoolId,
          name: g.name,
          phone: g.phone,
          email: g.email,
          language: g.language,
          hasWhatsapp: false,
        })
        records.push({ rowNo: row.rowNo, table: 'guardians', id: guardianId })
      }
      guardianIds.set(g.key, guardianId)
      links.push({ schoolId, studentId: id, guardianId, relation: g.relation, isPrimary: g.isPrimary })
      records.push({ rowNo: row.rowNo, table: 'student_guardians', id, relatedId: guardianId })
    }
    const enrolmentId = uuidv7(options.nowMs)
    enrolmentRows.push({
      id: enrolmentId,
      schoolId,
      studentId: id,
      academicYearId: year.id,
      sectionId: record.sectionId,
      rollNo,
      status: 'active',
      startsOn,
    })
    records.push({ rowNo: row.rowNo, table: 'enrolments', id: enrolmentId })
  }

  const total = studentRows.length
  for (const chunk of chunked(newGuardians, 1_000)) await tx.insert(guardians).values(chunk)
  let done = 0
  for (const chunk of chunked(studentRows, 1_000)) {
    await tx.insert(students).values(chunk)
    done += chunk.length
    await options.onProgress?.(Math.floor(done / 2), total)
  }
  for (const chunk of chunked(links, 1_000)) await tx.insert(studentGuardians).values(chunk)
  done = 0
  for (const chunk of chunked(enrolmentRows, 1_000)) {
    await tx.insert(enrolments).values(chunk)
    done += chunk.length
    await options.onProgress?.(Math.floor(total / 2 + done / 2), total)
  }
  return {
    created: { students: total, guardians: newGuardians.length, enrolments: enrolmentRows.length },
    records,
  }
}
