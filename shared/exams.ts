// Exams and marks entry (Prompt 25; PRD ACA-1, ACA-2, ACA-3): the contract between the API and the app, and the pure
// rules both sides use, so the teacher's screen, the server's checks and the exam cell's counts always agree.
//
//   exam        a named test for the year ("Mid-term Examination", "Term 1") across some sections, with a status:
//               draft (being set up) → marks_entry (teachers enter marks) → moderation → published (Prompt 26)
//   paper       one section × one subject of an exam: its max marks, date and status:
//               draft → submitted (the teacher locked it for moderation) → moderated / approved (Prompt 26) → published
//   mark        one student's marks on a paper (whole or half marks from 0 to max), or absent. A blank is no row.
//
// The exam cell's stage of a paper (paperStage): published with its exam; moderated once approved; "submitted" when
// the teacher submitted it OR every student has marks or is absent (so the demo's Mid-term opens at 17 of 24); a draft
// when some marks are in; otherwise not started.
//
// Grades come from the school's grading scheme (school settings, Prompt 8: CBSE 8-point, ICSE A–F, state board), with
// the bands in shared/onboarding-catalog.ts.
import type { ISODate } from './types/common'
import type { StatusKey } from './types/status'
import type { LearningRefs } from './learning'
import { GRADING_SCHEMES, gradeFor, type GradingSchemeKey } from './onboarding-catalog'
import { normalizeHeader } from './import-rules'

export type { GradingSchemeKey }

// ── Statuses ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const EXAM_STATUSES = ['draft', 'marks_entry', 'moderation', 'published'] as const
export type ExamStatus = (typeof EXAM_STATUSES)[number]

/** A paper's own status (exam_papers.status). Prompt 25 writes draft, submitted and published (seeded exams). */
export const PAPER_STATUSES = ['draft', 'submitted', 'moderated', 'approved', 'published'] as const
export type PaperStatus = (typeof PAPER_STATUSES)[number]

/** The exam cell's view of a paper (the app's PaperStatus). */
export type PaperStage = 'not_started' | 'draft' | 'submitted' | 'moderated' | 'published'

/** Marks a teacher can still change: the exam takes marks and her paper is a draft. */
export function paperOpenForEntry(examStatus: ExamStatus, paperStatus: PaperStatus): boolean {
  return examStatus === 'marks_entry' && paperStatus === 'draft'
}

/** Where a paper stands for the exam cell (see the header). `entered` counts students with marks or absent. */
export function paperStage(
  examStatus: ExamStatus,
  paperStatus: PaperStatus,
  entered: number,
  total: number,
): PaperStage {
  if (examStatus === 'published' || paperStatus === 'published') return 'published'
  if (paperStatus === 'moderated' || paperStatus === 'approved') return 'moderated'
  if (paperStatus === 'submitted' || (total > 0 && entered === total)) return 'submitted'
  return entered > 0 ? 'draft' : 'not_started'
}

// ── Marks ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The largest max marks a paper may have (Create exam allows 1 to 200). */
export const MAX_PAPER_MARKS = 200
export const MAX_EXAM_NAME = 80
export const MAX_EXAM_TERM = 40
/** The most sections and subjects an exam may have, and students a save may send. */
export const MAX_EXAM_SECTIONS = 100
export const MAX_EXAM_SUBJECTS = 20
export const MAX_MARK_ROWS = 200

export type MarkProblemCode = 'not_a_mark' | 'over_max' | 'absent_with_marks' | 'not_in_class' | 'repeated' | 'blank'

/** What is wrong with a mark (null when it can be saved): whole or half marks from 0 to max. */
export function markProblem(marks: number, max: number): 'not_a_mark' | 'over_max' | null {
  if (!Number.isFinite(marks) || marks < 0 || !Number.isInteger(marks * 2)) return 'not_a_mark'
  return marks > max ? 'over_max' : null
}

/** The English wording of a mark's problem (the server's errors; the app words its own in the active language). */
export function markProblemMessage(code: MarkProblemCode, max: number, value?: number | null): string {
  switch (code) {
    case 'not_a_mark':
      return `Enter whole or half marks from 0 to ${max}.`
    case 'over_max':
      return `${value ?? 'The marks'} ${value == null ? 'are' : 'is'} above the maximum of ${max}.`
    case 'absent_with_marks':
      return 'A student marked absent has no marks.'
    case 'not_in_class':
      return 'This student is not in the class.'
    case 'repeated':
      return 'This student is sent more than once.'
    case 'blank':
      return 'No marks yet. Enter the marks, or mark the student absent.'
  }
}

/** A cell typed or pasted as text: blank, absent ("AB", "A", "Absent"), whole or half marks, or not a mark. */
export type MarkCell =
  | { state: 'empty' }
  | { state: 'absent' }
  | { state: 'ok'; value: number }
  | { state: 'error'; code: 'not_a_mark' | 'over_max'; value: number | null }

export const ABSENT_TEXT = /^(ab|a|abs|absent)$/i

export function parseMarkCell(raw: string, max: number): MarkCell {
  const text = raw.trim()
  if (!text) return { state: 'empty' }
  if (ABSENT_TEXT.test(text)) return { state: 'absent' }
  if (!/^\d+(\.\d+)?$/.test(text)) return { state: 'error', code: 'not_a_mark', value: null }
  const value = Number(text)
  const problem = markProblem(value, max)
  return problem ? { state: 'error', code: problem, value } : { state: 'ok', value }
}

// ── Grades ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The grade for marks out of max under the school's scheme. */
export function gradeForMarks(scheme: GradingSchemeKey, marks: number, max: number): string {
  return gradeFor(scheme, max > 0 ? (marks / max) * 100 : 0)
}

/**
 * The grade pill's colour for any scheme: a band starting at 70% or more is good, at 40% or more attention, below that
 * action. For CBSE this is the app's gradeVariant exactly (A1–B1 good, B2–C2 attention, D and E action).
 */
export function gradeVariantFor(scheme: GradingSchemeKey, grade: string): StatusKey {
  const band = GRADING_SCHEMES[scheme].bands.find((b) => b.grade === grade)
  if (!band) return 'neutral'
  return band.minPct >= 70 ? 'good' : band.minPct >= 40 ? 'warn' : 'bad'
}

// ── The marks sheet (Import from Excel on the teacher's screen) ─────────────────────────────────────────────────────

/** A sheet uploaded to preview: at most this big (a class's marks are a few kilobytes). */
export const MAX_MARKS_SHEET_BYTES = 512 * 1024
/** The most rows a marks sheet may have (one class's marks). */
export const MAX_MARKS_SHEET_ROWS = 500

const ROLL_HEADERS = new Set(['roll', 'rollno', 'rollnumber', 'rno', 'rollnum'])
const NAME_HEADERS = new Set(['name', 'studentname', 'student', 'nameofstudent', 'fullname', 'studentfullname'])
const MARK_HEADERS = new Set(['marks', 'mark', 'score', 'marksobtained', 'obtained', 'total'])

export type MarksSheetErrorCode = 'not_found' | 'over_max' | 'not_a_mark' | 'blank' | 'duplicate'

/** One row of the uploaded sheet, matched against the class. */
export interface MarksSheetRow {
  /** The row number in the file (the header is row 1). */
  rowNo: number
  rollNo: number | null
  name: string
  /** The marks cell as written. */
  marksText: string
  marks: number | null
  absent: boolean
  /** The class's student this row is (null: no student with this roll and name). */
  studentId: string | null
  error: MarksSheetErrorCode | null
}

export interface MarksSheetStudent {
  id: string
  rollNo: number
  firstName: string
  lastName: string
}

/**
 * A name for comparing: letters, vowel signs and digits of any script, lower case (Latin accents, spaces and dots
 * aside), so a Devanagari or Kannada name is compared as written.
 */
const nameKey = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '')

/** Which columns hold the roll, the name and the marks (by their headers), or why the sheet can't be read. */
export function marksSheetColumns(
  headers: readonly string[],
): { roll: number; name: number | null; marks: number } | { problem: string } {
  const normalized = headers.map(normalizeHeader)
  const roll = normalized.findIndex((h) => ROLL_HEADERS.has(h))
  const name = normalized.findIndex((h) => NAME_HEADERS.has(h))
  const marks = normalized.findIndex((h) => MARK_HEADERS.has(h) || h.startsWith('marks'))
  if (roll < 0 || marks < 0)
    return { problem: 'The sheet needs a "Roll no" column and a "Marks" column in its first row.' }
  return { roll, name: name >= 0 ? name : null, marks }
}

/**
 * The sheet's rows matched to the class: a row is a student when its roll is in the class and, if the sheet has
 * names, the name is that student's (case, spaces and dots aside); otherwise "Roll 17 not found". Marks are checked
 * against the paper's max; "AB" means absent; a roll that appears twice is flagged on every row with it.
 */
export function matchMarksSheet(
  rows: readonly { rowNo: number; cells: readonly string[] }[],
  columns: { roll: number; name: number | null; marks: number },
  roster: readonly MarksSheetStudent[],
  max: number,
): MarksSheetRow[] {
  // A student with no roll number (0) is never matched by a sheet row: the teacher types those marks.
  const byRoll = new Map(roster.filter((s) => s.rollNo > 0).map((s) => [s.rollNo, s]))
  const out = rows
    .filter((row) => row.cells.some((cell) => cell.trim() !== ''))
    .map((row): MarksSheetRow => {
      const rollText = (row.cells[columns.roll] ?? '').trim()
      const rollNo = /^\d{1,4}(\.0+)?$/.test(rollText) ? Number(rollText) : null
      const name = columns.name === null ? '' : (row.cells[columns.name] ?? '').trim().replace(/\s+/g, ' ')
      const marksText = (row.cells[columns.marks] ?? '').trim()
      const student = rollNo === null ? undefined : byRoll.get(rollNo)
      // A name with nothing to compare (only punctuation) can't confirm the roll, so it doesn't match.
      const sameName =
        !name ||
        (student && nameKey(name) !== '' && nameKey(name) === nameKey(`${student.firstName} ${student.lastName}`))
      const studentId = student && sameName ? student.id : null
      const cell = parseMarkCell(marksText, max)
      const base = { rowNo: row.rowNo, rollNo, name, marksText, studentId }
      if (!studentId)
        return { ...base, marks: cell.state === 'ok' ? cell.value : null, absent: false, error: 'not_found' }
      switch (cell.state) {
        case 'empty':
          return { ...base, marks: null, absent: false, error: 'blank' }
        case 'absent':
          return { ...base, marks: null, absent: true, error: null }
        case 'ok':
          return { ...base, marks: cell.value, absent: false, error: null }
        default:
          return { ...base, marks: cell.value, absent: false, error: cell.code }
      }
    })
  const seen = new Map<string, number>()
  for (const r of out) if (r.studentId) seen.set(r.studentId, (seen.get(r.studentId) ?? 0) + 1)
  for (const r of out) if (r.studentId && (seen.get(r.studentId) ?? 0) > 1) r.error = 'duplicate'
  return out
}

/** The English wording of a sheet row's problem. */
export function marksSheetMessage(row: MarksSheetRow, max: number): string {
  const roll = row.rollNo ?? (row.marksText || '?')
  switch (row.error) {
    case 'not_found':
      return `Roll ${row.rollNo ?? '(blank)'} not found`
    case 'over_max':
      return `Marks ${row.marks} exceed max ${max}`
    case 'not_a_mark':
      return `${row.marksText} is not a mark from 0 to ${max}`
    case 'blank':
      return `No marks for roll ${roll}`
    case 'duplicate':
      return `Roll ${roll} appears more than once`
    default:
      return ''
  }
}

// ── Contract ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiPaper {
  id: string
  examId: string
  sectionId: string
  subjectId: string
  maxMarks: number
  date: ISODate
  status: PaperStatus
  /** Students with marks or marked absent, and the class's students. */
  entered: number
  total: number
  /** The staff member who submitted it, and when (IST, "2026-09-10T13:10"). */
  submittedBy: string | null
  submittedAt: string | null
}

export interface ApiExam {
  id: string
  name: string
  term: string
  status: ExamStatus
  /** The day results went to parents (published exams). */
  publishedOn: ISODate | null
  /** The papers in the caller's scope (a teacher: the class-subjects she teaches), by date then section. */
  papers: ApiPaper[]
}

/** GET /exams: this year's exams, oldest first (by their first paper). */
export interface ExamList {
  exams: ApiExam[]
  refs: LearningRefs
  gradingScheme: GradingSchemeKey
  /** The school's day (the demo school's fixed day). */
  today: ISODate
}

export interface ApiPaperStudent {
  id: string
  admissionNo: string
  firstName: string
  lastName: string
  rollNo: number
}

export interface ApiMark {
  studentId: string
  /** Null when absent. */
  marks: number | null
  absent: boolean
}

/** GET /exam-papers/:id/marks, and the answer to every write on a paper. */
export interface PaperMarks {
  exam: Omit<ApiExam, 'papers'>
  paper: ApiPaper
  /** The class, in roll order. */
  students: ApiPaperStudent[]
  /** Students with marks or absent (a blank has no entry). */
  marks: ApiMark[]
  gradingScheme: GradingSchemeKey
  refs: LearningRefs
}

/** One row a save sends: marks, absent, or blank (marks null and not absent: clears the row). */
export interface MarkRowInput {
  studentId: string
  marks: number | null
  absent: boolean
}

/** PUT /exam-papers/:id/marks (a draft, any rows) and POST /exam-papers/:id/submit (the final rows, then lock). */
export interface SaveMarksBody {
  rows: MarkRowInput[]
}

/** A row the server refused (details of a 400 marks_invalid). */
export interface MarkRowProblem {
  studentId: string
  code: MarkProblemCode
  message: string
}

/** POST /exams (the exam cell). The exam starts as a draft; papers are every section × subject. */
export interface CreateExamBody {
  name: string
  term: string
  sectionIds: string[]
  subjects: { subjectId: string; maxMarks: number; date: ISODate }[]
}

/** POST /exam-papers/:id/import-preview: the file, base64. */
export interface MarksSheetBody {
  fileName: string
  contentBase64: string
}

export interface MarksSheetPreview {
  fileName: string
  rows: MarksSheetRow[]
  /** Rows that will fill a mark, and rows that need fixing. */
  ready: number
  problems: number
}
