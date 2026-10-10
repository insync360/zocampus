// Report cards (Prompt 26; ACA-4, ACA-5): building a class's cards from the marks, freezing them, and reading the frozen
// ones back. The maths is shared/report-cards.ts (classResults, attendanceSummary); this file gathers what it needs in
// a fixed number of statements whatever the size of the exam, and writes the result as JSON.
//
//   buildCards    every student of the exam's classes (or some of them), from the marks as they are now: the result,
//                 the school's letterhead, guardians, class teacher and principal, attendance from the start of the
//                 year to `asOf`, and the class teacher's notes. Nothing is written: publishing freezes its answer, the
//                 exam cell's preview shows it, and "outdated" compares it with the frozen card.
//   freezeCards   writes them as the next version (publishing: 1), retiring the version before.
//   the reads     only ever the frozen rows, and for a student's own results only cards of a published exam.
import { sql } from 'drizzle-orm'
import type { GradingSchemeKey } from '@shared/exams'
import {
  attendanceSummary,
  classResults,
  resultFingerprint,
  type ApiReportCard,
  type CoScholasticEntry,
  type ReportCardData,
  type ResultMark,
} from '@shared/report-cards'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'
import { istLocal } from '../learning/common'
import { uuidArray } from '../people/common'
import { gradingSchemeOf } from './read'

/** One student's card, with the class it belongs to. */
export interface BuiltCard {
  studentId: string
  sectionId: string
  data: ReportCardData
}

export interface CardExam {
  id: string
  name: string
  term: string
  publishedOn: string | null
}

const CHUNK = 200

interface SectionInfo extends Record<string, unknown> {
  id: string
  class_name: string
  section_name: string
  class_teacher: string | null
}

/**
 * The cards of the exam's classes from the marks as they are now (see the header). `sectionIds` limits the work to
 * those classes; `studentIds` only the answer (a rank needs the whole class either way). `frozenClass`: for a
 * published exam, the class is the students its cards were issued to (with the roll numbers on them), not whoever is
 * in the section today, so a student who has since joined or left changes nobody's rank and a card is compared, and
 * reissued, against the classmates it was ranked among.
 */
export async function buildCards(
  scope: SchoolScope,
  exam: CardExam,
  options: { asOf: string; sectionIds?: readonly string[]; studentIds?: readonly string[]; frozenClass?: boolean },
): Promise<BuiltCard[]> {
  const { tx, schoolId } = scope
  const scheme: GradingSchemeKey = await gradingSchemeOf(scope)
  const { rows: head } = await tx.execute<{
    name: string
    address: string | null
    board: string | null
    year: string
    year_starts: string
  }>(sql`
    SELECT s.name, s.address, s.board, y.label AS year, y.starts_on::text AS year_starts
      FROM exams e
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id
      JOIN schools s ON s.id = e.school_id
     WHERE e.id = ${exam.id} AND s.id = ${schoolId}`)
  const school = head[0]
  if (!school) return []

  const inSections = options.sectionIds ? sql`AND p.section_id = ANY(${uuidArray(options.sectionIds)})` : sql``
  const { rows: papers } = await tx.execute<{
    section_id: string
    subject_id: string
    max_marks: number
    name: string
    code: string
  }>(sql`
    SELECT p.section_id, p.subject_id, p.max_marks, sub.name, sub.code
      FROM exam_papers p JOIN subjects sub ON sub.school_id = p.school_id AND sub.id = p.subject_id
     WHERE p.exam_id = ${exam.id} ${inSections}
     ORDER BY p.paper_on, sub.code, p.id`)
  const sectionIds = [...new Set(papers.map((p) => p.section_id))]
  if (!sectionIds.length) return []

  const { rows: sections } = await tx.execute<SectionInfo>(sql`
    SELECT sec.id, cl.name AS class_name, sec.name AS section_name, st.name AS class_teacher
      FROM sections sec
      JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
      LEFT JOIN staff st ON st.school_id = sec.school_id AND st.id = sec.class_teacher_id
     WHERE sec.id = ANY(${uuidArray(sectionIds)})`)
  const sectionOf = new Map(sections.map((s) => [s.id, s]))

  // The class, as the papers count it: the section's students with an active enrolment, in roll order.
  const { rows: roster } = await tx.execute<{
    section_id: string
    id: string
    admission_no: string
    first_name: string
    last_name: string | null
    dob: string | null
    roll_no: number | null
  }>(
    options.frozenClass
      ? sql`
    SELECT c.section_id, s.id, s.admission_no, s.first_name, s.last_name, s.dob::text AS dob,
           (c.data #>> '{student,rollNo}')::int AS roll_no
      FROM report_cards c JOIN students s ON s.school_id = c.school_id AND s.id = c.student_id
     WHERE c.exam_id = ${exam.id} AND c.is_current AND c.section_id = ANY(${uuidArray(sectionIds)})
     ORDER BY c.section_id, roll_no NULLS LAST, s.first_name, s.id`
      : sql`
    SELECT en.section_id, s.id, s.admission_no, s.first_name, s.last_name, s.dob::text AS dob, en.roll_no
      FROM enrolments en JOIN students s ON s.school_id = en.school_id AND s.id = en.student_id
     WHERE en.section_id = ANY(${uuidArray(sectionIds)}) AND en.status = 'active'
     ORDER BY en.section_id, en.roll_no NULLS LAST, s.first_name, s.id`,
  )
  const studentIds = roster.map((r) => r.id)
  if (!studentIds.length) return []

  const { rows: marks } = await tx.execute<{
    section_id: string
    subject_id: string
    student_id: string
    marks: string | null
    absent: boolean
  }>(sql`
    SELECT p.section_id, p.subject_id, m.student_id, m.marks, m.absent
      FROM marks m JOIN exam_papers p ON p.school_id = m.school_id AND p.id = m.paper_id
     WHERE p.exam_id = ${exam.id} ${inSections}`)
  // A mark counts for the class the paper is for: a student who changed class keeps no marks from the old one's papers.
  const markOf = new Map<string, ResultMark>(
    marks.map((m) => [
      `${m.section_id}|${m.student_id}|${m.subject_id}`,
      { marks: m.marks === null ? null : Number(m.marks), absent: m.absent },
    ]),
  )

  const { rows: guardians } = await tx.execute<{ student_id: string; relation: string; name: string }>(sql`
    SELECT sg.student_id, sg.relation, g.name
      FROM student_guardians sg JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
     WHERE sg.student_id = ANY(${uuidArray(studentIds)})
     ORDER BY sg.student_id, sg.is_primary DESC, g.name, g.id`)
  const guardianOf = new Map<string, string>()
  for (const g of guardians) {
    const key = `${g.student_id}|${g.relation}`
    if (!guardianOf.has(key)) guardianOf.set(key, g.name)
  }

  const { rows: heads } = await tx.execute<{ name: string }>(sql`
    SELECT name FROM staff WHERE lower(btrim(designation)) = 'principal' AND status = 'active' ORDER BY name, id LIMIT 1`)
  const principal = heads[0]?.name ?? null

  // Attendance from the start of the year to `asOf`, in the daily view (a day is its latest register).
  const { rows: days } = await tx.execute<{
    student_id: string
    working: number
    attended: number
    first_day: string
    last_day: string
  }>(sql`
    SELECT d.student_id, count(*)::int AS working,
           sum(CASE d.status WHEN 'present' THEN 1 WHEN 'late' THEN 1 WHEN 'halfday' THEN 0.5 ELSE 0 END)::float8 AS attended,
           min(d.register_date)::text AS first_day, max(d.register_date)::text AS last_day
      FROM (
        SELECT DISTINCT ON (m.student_id, r.register_date) m.student_id, r.register_date, m.status
          FROM attendance_marks m
          JOIN attendance_registers r ON r.school_id = m.school_id AND r.id = m.register_id
         WHERE m.student_id = ANY(${uuidArray(studentIds)})
           AND r.register_date BETWEEN ${school.year_starts}::date AND ${options.asOf}::date
         ORDER BY m.student_id, r.register_date, r.period DESC NULLS LAST
      ) d
     GROUP BY d.student_id`)
  const attendanceOf = new Map(days.map((d) => [d.student_id, d]))

  const { rows: notes } = await tx.execute<{ student_id: string; remark: string; co_scholastic: unknown }>(sql`
    SELECT student_id, remark, co_scholastic FROM report_card_notes
     WHERE exam_id = ${exam.id} AND student_id = ANY(${uuidArray(studentIds)})`)
  const noteOf = new Map(notes.map((n) => [n.student_id, n]))

  const wanted = options.studentIds ? new Set(options.studentIds) : null
  const out: BuiltCard[] = []
  for (const sectionId of sectionIds) {
    const section = sectionOf.get(sectionId)
    if (!section) continue
    const own = roster.filter((r) => r.section_id === sectionId)
    const sectionPapers = papers
      .filter((p) => p.section_id === sectionId)
      .map((p) => ({ subjectId: p.subject_id, name: p.name, code: p.code, maxMarks: p.max_marks }))
    const results = classResults(
      scheme,
      sectionPapers,
      own.map((r) => r.id),
      (studentId, subjectId) => markOf.get(`${sectionId}|${studentId}|${subjectId}`),
    )
    for (const student of own) {
      if (wanted && !wanted.has(student.id)) continue
      const attendance = attendanceOf.get(student.id)
      const note = noteOf.get(student.id)
      out.push({
        studentId: student.id,
        sectionId,
        data: {
          ...results.get(student.id)!,
          school: {
            name: school.name,
            address: school.address ?? '',
            board: school.board ?? '',
            logoUrl: null,
            academicYear: school.year,
          },
          exam: { id: exam.id, name: exam.name, term: exam.term, publishedOn: exam.publishedOn },
          student: {
            id: student.id,
            admissionNo: student.admission_no,
            firstName: student.first_name,
            lastName: student.last_name ?? '',
            dob: student.dob,
            rollNo: student.roll_no,
            sectionId,
            className: section.class_name,
            sectionName: section.section_name,
          },
          guardians: {
            father: guardianOf.get(`${student.id}|father`) ?? null,
            mother: guardianOf.get(`${student.id}|mother`) ?? null,
          },
          classTeacher: section.class_teacher,
          principal,
          gradingScheme: scheme,
          attendance: attendanceSummary(
            attendance?.attended ?? 0,
            attendance?.working ?? 0,
            attendance?.first_day ?? null,
            attendance?.last_day ?? null,
          ),
          coScholastic: coScholasticOf(note?.co_scholastic),
          remark: note?.remark ?? '',
        },
      })
    }
  }
  return out
}

/** Stored co-scholastic grades as the card prints them (anything malformed is left out). */
export function coScholasticOf(value: unknown): CoScholasticEntry[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((v) => {
    const entry = v as { area?: unknown; grade?: unknown } | null
    return entry && typeof entry.area === 'string' && typeof entry.grade === 'string'
      ? [{ area: entry.area, grade: entry.grade }]
      : []
  })
}

/**
 * Freezes cards as `version` (1 when the exam is published; the next for a reissue, whose reason is kept), retiring
 * the version before. Returns how many were written.
 */
export async function freezeCards(
  { tx, schoolId }: SchoolScope,
  examId: string,
  cards: readonly BuiltCard[],
  options: { issuedAt: Date; issuedBy: string | null; reason?: string | null; nowMs: number },
): Promise<number> {
  if (!cards.length) return 0
  const reason = options.reason ?? null
  const at = options.issuedAt.toISOString()
  const ids = cards.map((c) => c.studentId)
  const { rows: latest } = await tx.execute<{ student_id: string; version: number }>(sql`
    SELECT student_id, max(version)::int AS version FROM report_cards
     WHERE exam_id = ${examId} AND student_id = ANY(${uuidArray(ids)}) GROUP BY student_id`)
  const versionOf = new Map(latest.map((r) => [r.student_id, r.version]))
  if (latest.length) {
    await tx.execute(sql`
      UPDATE report_cards SET is_current = false, superseded_at = ${at}::timestamptz
       WHERE exam_id = ${examId} AND student_id = ANY(${uuidArray(latest.map((r) => r.student_id))}) AND is_current`)
  }
  for (let i = 0; i < cards.length; i += CHUNK) {
    const values = cards.slice(i, i + CHUNK).map(
      (c) => sql`(${uuidv7(options.nowMs)}::uuid, ${schoolId}::uuid, ${examId}::uuid, ${c.studentId}::uuid,
                  ${c.sectionId}::uuid, ${(versionOf.get(c.studentId) ?? 0) + 1}::smallint, true,
                  ${JSON.stringify(c.data)}::jsonb, ${at}::timestamptz, ${options.issuedBy}::uuid,
                  ${versionOf.has(c.studentId) ? reason : null})`,
    )
    await tx.execute(sql`
      INSERT INTO report_cards (id, school_id, exam_id, student_id, section_id, version, is_current, data, issued_at,
                                issued_by, reason)
      VALUES ${sql.join(values, sql`, `)}`)
  }
  return cards.length
}

interface CardRow extends Record<string, unknown> {
  exam_id: string
  student_id: string
  section_id: string
  version: number
  data: ReportCardData
  issued_at: Date | string
}

const toApiCard = (r: CardRow): ApiReportCard => ({
  ...r.data,
  version: r.version,
  issuedAt: istLocal(new Date(r.issued_at)),
})

const byRoll = (a: ApiReportCard, b: ApiReportCard) =>
  (a.student.rollNo ?? 9_999) - (b.student.rollNo ?? 9_999) ||
  a.student.firstName.localeCompare(b.student.firstName) ||
  a.student.id.localeCompare(b.student.id)

/** A class's current cards for an exam, in roll order. */
export async function sectionCards({ tx }: SchoolScope, examId: string, sectionId: string): Promise<ApiReportCard[]> {
  const { rows } = await tx.execute<CardRow>(sql`
    SELECT exam_id, student_id, section_id, version, data, issued_at FROM report_cards
     WHERE exam_id = ${examId} AND section_id = ${sectionId} AND is_current`)
  return rows.map(toApiCard).sort(byRoll)
}

/** Every current card of an exam (the analysis). */
export async function examCards({ tx }: SchoolScope, examId: string): Promise<ApiReportCard[]> {
  const { rows } = await tx.execute<CardRow>(sql`
    SELECT exam_id, student_id, section_id, version, data, issued_at FROM report_cards
     WHERE exam_id = ${examId} AND is_current`)
  return rows.map(toApiCard)
}

/**
 * A student's current cards, for published exams only (the join is the guarantee: a card can't be read before its exam
 * is published, whatever wrote it), oldest exam first.
 */
export async function studentCards(
  { tx }: SchoolScope,
  studentId: string,
  yearId: string,
): Promise<{ examId: string; sectionId: string; card: ApiReportCard }[]> {
  const { rows } = await tx.execute<CardRow>(sql`
    SELECT c.exam_id, c.student_id, c.section_id, c.version, c.data, c.issued_at
      FROM report_cards c
      JOIN exams e ON e.school_id = c.school_id AND e.id = c.exam_id AND e.status = 'published'
     WHERE c.student_id = ${studentId} AND c.is_current AND e.academic_year_id = ${yearId}
     ORDER BY e.published_on, c.issued_at, c.exam_id`)
  return rows.map((r) => ({ examId: r.exam_id, sectionId: r.section_id, card: toApiCard(r) }))
}

/** Marks each card whose result would be different if it were built from the marks now (a correction since). */
export function withOutdated(cards: readonly ApiReportCard[], live: readonly BuiltCard[]): ApiReportCard[] {
  const now = new Map(live.map((c) => [c.studentId, resultFingerprint(c.data)]))
  return cards.map((card) => {
    const fresh = now.get(card.student.id)
    return { ...card, outdated: fresh !== undefined && fresh !== resultFingerprint(card) }
  })
}

/**
 * A published paper's class: the students of its section whose report card was issued for the exam, in roll order.
 * A correction is made on that class (a student who has left the section since still has a card to correct).
 */
export async function frozenRoster(
  { tx }: SchoolScope,
  examId: string,
  sectionId: string,
): Promise<{ id: string; admissionNo: string; firstName: string; lastName: string; rollNo: number }[]> {
  const { rows } = await tx.execute<{
    id: string
    admission_no: string
    first_name: string
    last_name: string | null
    roll_no: number | null
  }>(sql`
    SELECT s.id, s.admission_no, s.first_name, s.last_name, (c.data #>> '{student,rollNo}')::int AS roll_no
      FROM report_cards c JOIN students s ON s.school_id = c.school_id AND s.id = c.student_id
     WHERE c.exam_id = ${examId} AND c.section_id = ${sectionId} AND c.is_current
     ORDER BY roll_no NULLS LAST, s.first_name, s.id`)
  return rows.map((r) => ({
    id: r.id,
    admissionNo: r.admission_no,
    firstName: r.first_name,
    lastName: r.last_name ?? '',
    rollNo: r.roll_no ?? 0,
  }))
}
