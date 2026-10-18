// Transfer certificates (Prompt 34; PRD CORE-5): issued to a student who has left, numbered from the school's gapless
// 'tc' series, with what the certificate says frozen in the row, so a reprint is the same document whatever changes
// later. Every function takes a SchoolScope.
//
// Issuing is one transaction: the leaving it certifies (the student's latest withdrawal or graduation; one
// certificate each: asking again answers with the one already issued), what is still owed (refused unless the office
// says to issue anyway), the facts read from the school's records, then the number, last, from number_series under
// SELECT ... FOR UPDATE: the row stays locked until commit, so two certificates never get one number and one that
// fails after taking a number rolls the increment back (the same rule as receipts, src/fees/counter.ts).
import { sql } from 'drizzle-orm'
import { DEFAULT_NUMBER_FORMATS, formatSeriesNumber } from '@shared/onboarding'
import { rupeesOfPaise } from '@shared/fee-ledger'
import {
  DEFAULT_CONDUCT,
  WITHDRAWAL_REASON_LABEL,
  type ApiCertificate,
  type TransferCertificateData,
  type WithdrawalReason,
} from '@shared/student-lifecycle'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import type { LifecycleActor } from './events'

/** The next number of the school's transfer-certificate series for a financial year, taken for this transaction. */
async function takeCertificateNumber(
  { tx, schoolId }: SchoolScope,
  financialYear: string,
): Promise<{ seq: number; no: string }> {
  // The first certificate of a financial year opens its series (concurrent openers: one inserts, the rest find it).
  await tx.execute(sql`
    INSERT INTO number_series (id, school_id, kind, financial_year, next_value)
    VALUES (${uuidv7()}, ${schoolId}, 'tc', ${financialYear}, 1)
    ON CONFLICT (school_id, kind, financial_year) DO NOTHING`)
  const { rows } = await tx.execute<{ id: string; next_value: string }>(sql`
    SELECT id, next_value FROM number_series
     WHERE school_id = ${schoolId} AND kind = 'tc' AND financial_year = ${financialYear} FOR UPDATE`)
  const series = rows[0]
  if (!series) throw new Error('takeCertificateNumber: the series row is missing after its insert')
  await tx.execute(sql`UPDATE number_series SET next_value = next_value + 1 WHERE id = ${series.id}`)
  const { rows: formats } = await tx.execute<{ format: string | null }>(
    sql`SELECT number_formats ->> 'tc' AS format FROM schools WHERE id = ${schoolId}`,
  )
  const seq = Number(series.next_value)
  return { seq, no: formatSeriesNumber(formats[0]?.format ?? DEFAULT_NUMBER_FORMATS.tc, financialYear, seq) }
}

interface CertificateRow extends Record<string, unknown> {
  id: string
  student_id: string
  certificate_no: string
  issued_on: string
  issued_by_name: string
  data: TransferCertificateData
}

const toApi = (r: CertificateRow): ApiCertificate => ({
  id: r.id,
  kind: 'transfer',
  certificateNo: r.certificate_no,
  studentId: r.student_id,
  issuedOn: r.issued_on,
  issuedByName: r.issued_by_name,
  data: r.data,
})

/** A certificate by id, or null. */
export async function readCertificate({ tx }: SchoolScope, id: string): Promise<ApiCertificate | null> {
  const { rows } = await tx.execute<CertificateRow>(sql`
    SELECT id, student_id, certificate_no, issued_on::text AS issued_on, issued_by_name, data
      FROM student_certificates WHERE id = ${id}`)
  return rows[0] ? toApi(rows[0]) : null
}

/** What the student still owes: the sum of their fee accounts' ledgers in every year that isn't archived. */
export async function studentDuesPaise({ tx }: SchoolScope, studentId: string): Promise<number> {
  const { rows } = await tx.execute<{ balance: string | null }>(sql`
    SELECT sum(l.amount_paise) AS balance
      FROM fee_accounts a
      JOIN academic_years y ON y.school_id = a.school_id AND y.id = a.academic_year_id AND y.archived_at IS NULL
      JOIN ledger_entries l ON l.school_id = a.school_id AND l.account_id = a.id
     WHERE a.student_id = ${studentId}`)
  return Number(rows[0]?.balance ?? 0)
}

export interface IssueInput {
  conduct?: string
  remarks?: string
  allowDues?: boolean
}

/**
 * Issues the student's transfer certificate, or answers with the one already issued for this leaving (`issued`
 * false: nothing was written and no number was taken).
 */
export async function issueTransferCertificate(
  scope: SchoolScope,
  clock: Clock,
  studentId: string,
  input: IssueInput,
  actor: LifecycleActor,
): Promise<{ certificate: ApiCertificate; issued: boolean }> {
  const { tx, schoolId } = scope
  // The student's row, locked: a reinstatement or a second request can't run between the checks and the insert.
  const { rows: students } = await tx.execute<{
    status: string
    admission_no: string
    first_name: string
    last_name: string | null
    dob: string
    gender: 'M' | 'F' | 'O'
    apaar_id: string | null
  }>(sql`
    SELECT status, admission_no, first_name, last_name, dob::text AS dob, gender, apaar_id
      FROM students WHERE id = ${studentId} FOR UPDATE`)
  const student = students[0]
  if (!student) throw new AppError('not_found', 'No such student.')
  if (student.status === 'active') {
    throw new AppError(
      'conflict',
      'A transfer certificate is for a student who has left. Withdraw the student first.',
      { details: { reason: 'still_active' } },
    )
  }
  const { rows: events } = await tx.execute<{
    id: string
    kind: 'withdrawn' | 'graduated'
    effective_on: string
    reason_code: WithdrawalReason | null
    from_enrolment_id: string | null
  }>(sql`
    SELECT id, kind, effective_on::text AS effective_on, reason_code, from_enrolment_id
      FROM student_lifecycle_events
     WHERE student_id = ${studentId} AND kind IN ('withdrawn', 'graduated')
     ORDER BY event_no DESC LIMIT 1`)
  const leaving = events[0]
  if (!leaving) throw new AppError('conflict', 'There is no record of this student leaving the school.')

  const { rows: existing } = await tx.execute<CertificateRow>(sql`
    SELECT id, student_id, certificate_no, issued_on::text AS issued_on, issued_by_name, data
      FROM student_certificates WHERE lifecycle_event_id = ${leaving.id} AND kind = 'transfer'`)
  if (existing[0]) return { certificate: toApi(existing[0]), issued: false }

  const duesPaise = Math.max(0, await studentDuesPaise(scope, studentId))
  if (duesPaise > 0 && !input.allowDues) {
    throw new AppError(
      'conflict',
      `${rupeesOfPaise(duesPaise)} is still due on this student’s fee account. Collect it, or issue the certificate anyway.`,
      { details: { reason: 'dues', duesPaise } },
    )
  }

  const { rows: schools } = await tx.execute<{
    name: string
    address: string | null
    city: string | null
    state: string | null
    board: string | null
  }>(sql`SELECT name, address, city, state, board FROM schools WHERE id = ${schoolId}`)
  const { rows: guardians } = await tx.execute<{ name: string; relation: string }>(sql`
    SELECT g.name, sg.relation FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = ${studentId} ORDER BY sg.is_primary DESC, g.name, g.id`)
  const { rows: places } = await tx.execute<{
    id: string
    year_id: string
    year_label: string
    class_name: string
    section_name: string
    starts_on: string
  }>(sql`
    SELECT en.id, y.id AS year_id, y.label AS year_label, c.name AS class_name, sec.name AS section_name,
           en.starts_on::text AS starts_on
      FROM enrolments en
      JOIN academic_years y ON y.id = en.academic_year_id
      JOIN sections sec ON sec.id = en.section_id
      JOIN classes c ON c.id = sec.class_id
     WHERE en.student_id = ${studentId}
     ORDER BY en.starts_on, en.created_at, en.id`)
  const first = places[0] ?? null
  // The class they left from: the place the leaving closed; else the latest one on record.
  const last = places.find((p) => p.id === leaving.from_enrolment_id) ?? places[places.length - 1] ?? null
  const { rows: attendance } = last
    ? await tx.execute<{ present: number; marked: number }>(sql`
        SELECT count(*) FILTER (WHERE m.status IN ('present', 'late', 'halfday'))::int AS present, count(*)::int AS marked
          FROM attendance_marks m
          JOIN attendance_registers r ON r.id = m.register_id AND r.period IS NULL
          JOIN sections sec ON sec.id = r.section_id AND sec.academic_year_id = ${last.year_id}
         WHERE m.student_id = ${studentId}`)
    : { rows: [] }
  const nameOf = (relation: string) => guardians.find((g) => g.relation === relation)?.name ?? null
  const data: TransferCertificateData = {
    school: {
      name: schools[0]?.name ?? '',
      address: schools[0]?.address ?? null,
      city: schools[0]?.city ?? null,
      state: schools[0]?.state ?? null,
      board: schools[0]?.board ?? null,
    },
    student: {
      name: [student.first_name, student.last_name ?? ''].join(' ').trim(),
      admissionNo: student.admission_no,
      dob: student.dob,
      gender: student.gender,
      apaarId: student.apaar_id,
      fatherName: nameOf('father'),
      motherName: nameOf('mother'),
      guardianName: nameOf('guardian'),
    },
    admittedOn: first?.starts_on ?? null,
    admittedClass: first ? `${first.class_name}-${first.section_name}` : null,
    lastClass: last ? `${last.class_name}-${last.section_name}` : null,
    lastYear: last?.year_label ?? null,
    leftOn: leaving.effective_on,
    reason:
      leaving.kind === 'graduated'
        ? 'Completed the course of study'
        : WITHDRAWAL_REASON_LABEL[leaving.reason_code ?? 'other'],
    result: leaving.kind === 'graduated' && last ? `Completed Class ${last.class_name}` : null,
    attendance: attendance[0] && attendance[0].marked > 0 ? attendance[0] : null,
    duesPaise,
    conduct: input.conduct?.trim() || DEFAULT_CONDUCT,
    remarks: input.remarks?.trim() || null,
  }

  const today = clock.todayIST()
  const financialYear = clock.academicYearOf(today)
  // The number last: nothing after this can fail except the insert it is for.
  const number = await takeCertificateNumber(scope, financialYear)
  const id = uuidv7(clock.now().getTime())
  await tx.execute(sql`
    INSERT INTO student_certificates (id, school_id, student_id, kind, financial_year, seq, certificate_no,
                                      lifecycle_event_id, issued_on, data, issued_by, issued_by_name)
    VALUES (${id}::uuid, ${schoolId}::uuid, ${studentId}::uuid, 'transfer', ${financialYear}, ${number.seq},
            ${number.no}, ${leaving.id}::uuid, ${today}::date, ${JSON.stringify(data)}::jsonb, ${actor.userId}::uuid,
            ${actor.name})`)
  return {
    certificate: {
      id,
      kind: 'transfer',
      certificateNo: number.no,
      studentId,
      issuedOn: today,
      issuedByName: actor.name,
      data,
    },
    issued: true,
  }
}
