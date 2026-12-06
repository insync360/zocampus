// Exams, marks entry and moderation (Prompts 25 and 26; PRD ACA-1..4): the contract between the API and the app, and
// the pure rules both sides use, so the teacher's screen, the server's checks and the exam cell's counts always agree.
//
//   exam        a named test for the year ("Mid-term Examination", "Term 1") across some sections, with a status:
//               draft (being set up) → marks_entry (teachers enter marks) ⇄ moderation (no paper is a draft any more;
//               it goes back to marks_entry when a paper is sent back) → published (results are out; never undone)
//   paper       one section × one subject of an exam: its max marks, date and status (PAPER_TRANSITIONS below):
//               draft → submitted (locked for the teacher) → approved, or moderated when a mark was changed in
//               moderation → published with its exam. A submitted paper can be sent back (→ draft); an approved one
//               reopened (→ submitted).
//   mark        one student's marks on a paper (whole or half marks from 0 to max), or absent. A blank is no row. The
//               exam cell's changes name the value they were made on, so it never overwrites a mark it did not see.
//
// The exam cell's stage of a paper (paperStage): published with its exam; moderated once approved (either way);
// submitted when the teacher (or the exam cell) submitted it; a draft when some marks are in; otherwise not started.
// Prompt 25 also showed a complete draft as "submitted"; since Prompt 26 only a submitted paper can be approved, so the
// matrix says what the paper's own status says.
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

/** A paper's own status (exam_papers.status). */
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
  if (paperStatus === 'submitted') return 'submitted'
  // A complete draft is still a draft until someone submits it (`total` stays for the callers' counts).
  void total
  return entered > 0 ? 'draft' : 'not_started'
}

// ── The paper's state machine (Prompt 26; ACA-3, ACA-4) ─────────────────────────────────────────────────────────────

/** What moves a paper from one status to another. */
export const PAPER_ACTIONS = ['submit', 'send_back', 'approve', 'reopen', 'publish'] as const
export type PaperAction = (typeof PAPER_ACTIONS)[number]

/**
 * The statuses each action starts from. Everything else is refused (migration 0026's trigger refuses it in the
 * database too). `approve` ends in `moderated` when a mark was changed in moderation since the paper was last
 * submitted, otherwise in `approved`: both count as approved for publishing.
 */
export const PAPER_TRANSITIONS: Record<PaperAction, readonly PaperStatus[]> = {
  submit: ['draft'],
  send_back: ['submitted'],
  approve: ['submitted'],
  reopen: ['moderated', 'approved'],
  publish: ['moderated', 'approved'],
}

/** The status the action leaves the paper in, or null when the action isn't allowed from `from`. */
export function nextPaperStatus(
  action: PaperAction,
  from: PaperStatus,
  options: { changedInModeration?: boolean } = {},
): PaperStatus | null {
  if (!PAPER_TRANSITIONS[action].includes(from)) return null
  switch (action) {
    case 'submit':
      return 'submitted'
    case 'send_back':
      return 'draft'
    case 'approve':
      return options.changedInModeration ? 'moderated' : 'approved'
    case 'reopen':
      return 'submitted'
    case 'publish':
      return 'published'
  }
}

/** A paper someone approved (as it was, or after moderation): what publishing needs of every paper. */
export const isApprovedPaper = (status: PaperStatus): boolean => status === 'moderated' || status === 'approved'

/**
 * The exam's status from its papers, while it is between marks entry and publishing: `moderation` once no paper is a
 * draft (and it has papers), `marks_entry` otherwise. A draft or published exam stays as it is.
 */
export function examStatusFor(current: ExamStatus, papers: readonly PaperStatus[]): ExamStatus {
  if (current === 'draft' || current === 'published') return current
  return papers.length > 0 && papers.every((p) => p !== 'draft') ? 'moderation' : 'marks_entry'
}

export type ModerationKind = 'moderation' | 'correction'

/**
 * Whether the exam cell may change a mark on this paper outside marks entry, and what the change is: a `moderation`
 * edit on a submitted paper, a `correction` on a published one (the frozen report cards stay as issued). An approved
 * paper is reopened first; a draft takes marks through marks entry.
 */
export function moderationKind(examStatus: ExamStatus, paperStatus: PaperStatus): ModerationKind | null {
  if (paperStatus === 'submitted' && (examStatus === 'marks_entry' || examStatus === 'moderation')) return 'moderation'
  if (paperStatus === 'published' && examStatus === 'published') return 'correction'
  return null
}

/** Why an exam can't be published yet. */
export type PublishBlocker =
  | { code: 'exam_status'; status: ExamStatus }
  | { code: 'no_papers' }
  | { code: 'paper_not_approved'; paperId: string; status: PaperStatus }
  | { code: 'paper_incomplete'; paperId: string; blanks: number }
  /** Found when the cards were built: a student of a class (one who joined as results went out) with a paper blank. */
  | { code: 'student_incomplete'; studentId: string }

/**
 * Publishing is all-or-nothing: every paper approved, with marks or absent for every student of its class. Empty
 * when the exam can be published.
 */
export function publishBlockers(
  examStatus: ExamStatus,
  papers: readonly { id: string; status: PaperStatus; entered: number; total: number }[],
): PublishBlocker[] {
  if (examStatus !== 'marks_entry' && examStatus !== 'moderation') return [{ code: 'exam_status', status: examStatus }]
  if (!papers.length) return [{ code: 'no_papers' }]
  const out: PublishBlocker[] = []
  for (const p of papers) {
    if (!isApprovedPaper(p.status)) out.push({ code: 'paper_not_approved', paperId: p.id, status: p.status })
    else if (p.entered < p.total) out.push({ code: 'paper_incomplete', paperId: p.id, blanks: p.total - p.entered })
  }
  return out
}

/** The longest reason for a moderation edit, a correction, a send-back or a reissue, and the shortest that says something. */
export const MAX_MODERATION_REASON = 300
export const MIN_MODERATION_REASON = 3
/** The most papers one "Approve all" names. */
export const MAX_APPROVE_ALL = 500

// ── Marks ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The largest max marks a paper may have (Create exam allows 1 to 1000; marks are stored as numeric(5, 1) from 0039). */
export const MAX_PAPER_MARKS = 1000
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

// ── Class figures (moved from the web's marks grading.ts so the app's submit confirmation shows the same) ─────────

export const round1 = (n: number) => Math.round(n * 10) / 10

export interface MarksStats {
  average: number | null
  highest?: { value: number; names: string[] }
  lowest?: { value: number; names: string[] }
  /** Students with marks */
  present: number
  absent: number
  total: number
}

export function computeStats(scored: { name: string; value: number }[], absent: number, total: number): MarksStats {
  if (!scored.length) return { average: null, present: 0, absent, total }
  const values = scored.map((x) => x.value)
  const hi = Math.max(...values)
  const lo = Math.min(...values)
  return {
    average: values.reduce((a, v) => a + v, 0) / values.length,
    highest: { value: hi, names: scored.filter((x) => x.value === hi).map((x) => x.name) },
    lowest: { value: lo, names: scored.filter((x) => x.value === lo).map((x) => x.name) },
    present: scored.length,
    absent,
    total,
  }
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
  /**
   * Who approved it (their staff record, when they have one), as the exam cell ('admin') or the principal, and when.
   * Null until it is approved, and again once it is reopened or sent back.
   */
  decidedBy: string | null
  decidedByRole: 'admin' | 'principal' | null
  decidedAt: string | null
  /** The last time it was sent back to the teacher: by whom, when and why. Cleared when it is submitted again. */
  sentBackBy: string | null
  sentBackAt: string | null
  sentBackReason: string | null
  /** Marks the exam cell changed outside marks entry (moderation edits and corrections), all told. */
  moderations: number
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

/** A mark's value: marks, or absent. `null` where one is expected means "no mark" (a blank). */
export interface MarkValue {
  marks: number | null
  absent: boolean
}

export const sameMark = (a: MarkValue | null | undefined, b: MarkValue | null | undefined): boolean =>
  !a || !b ? !a && !b : a.absent === b.absent && (a.absent || a.marks === b.marks)

/** One change the exam cell made to a mark outside marks entry (the trail the teacher and the exam cell both see). */
export interface ApiMarkModeration {
  id: string
  studentId: string
  kind: ModerationKind
  /** What the mark was: null with `oldAbsent` false is "no mark" (the student had none). */
  oldMarks: number | null
  oldAbsent: boolean
  newMarks: number | null
  newAbsent: boolean
  reason: string
  /** The staff record of whoever changed it (null: an account with no staff record). */
  byStaffId: string | null
  /** IST, "2026-09-10T13:10". */
  at: string
}

/** GET /exam-papers/:id/marks, and the answer to every write on a paper. */
export interface PaperMarks {
  exam: Omit<ApiExam, 'papers'>
  paper: ApiPaper
  /** The class, in roll order. */
  students: ApiPaperStudent[]
  /** Students with marks or absent (a blank has no entry). */
  marks: ApiMark[]
  /** The exam cell's changes to this paper's marks outside marks entry, oldest first. */
  moderations: ApiMarkModeration[]
  gradingScheme: GradingSchemeKey
  refs: LearningRefs
}

/** One row a save sends: marks, absent, or blank (marks null and not absent: clears the row). */
export interface MarkRowInput {
  studentId: string
  marks: number | null
  absent: boolean
  /**
   * The mark as the sender saw it (null: the student had none). When given, the row is refused with 409 marks_changed
   * if the saved mark is anything else, so the sender never overwrites a mark it did not see. The exam cell's panel
   * always sends it; a teacher's own entry doesn't have to.
   */
  expected?: MarkValue | null
}

/** PUT /exam-papers/:id/marks (a draft, any rows) and POST /exam-papers/:id/submit (the final rows, then lock). */
export interface SaveMarksBody {
  rows: MarkRowInput[]
}

/** One row of a moderation edit or a correction: marks or absent (never a blank), over the mark the sender saw. */
export interface ModerationRowInput {
  studentId: string
  marks: number | null
  absent: boolean
  /** The mark as the sender saw it (null: the student had none). */
  expected: MarkValue | null
}

/**
 * PUT /exam-papers/:id/moderation: the exam cell changes marks on a submitted paper (moderation) or a published one (a
 * correction), with the reason. Each change is recorded with who, when, the old and the new value.
 */
export interface ModerateMarksBody {
  reason: string
  rows: ModerationRowInput[]
}

/** POST /exam-papers/:id/send-back: back to the teacher, optionally saying why. */
export interface SendBackBody {
  reason?: string
}

/** POST /exams/:id/approve-all: exactly these papers, all or none. */
export interface ApproveAllBody {
  paperIds: string[]
}

/** A mark that is no longer what the sender saw (details of a 409 marks_changed). */
export interface MarkConflict {
  studentId: string
  expected: MarkValue | null
  actual: MarkValue | null
}

/** POST /exams/:id/publish: the exam as published, and how many report cards were frozen. */
export interface PublishResult {
  exam: ApiExam
  reportCards: number
  /** Bell items written for parents (one per parent and child; pushed after the commit). */
  notified: number
}

/** A row the server refused (details of a 400 marks_invalid). */
export interface MarkRowProblem {
  studentId: string
  code: MarkProblemCode
  message: string
}

/**
 * A paper of a new exam: one of the school's subjects by id, or a name typed in "Add subject" (a name that matches a
 * subject of the school, ignoring case, is that subject; any other becomes a new subject: shared/exam-subjects.ts).
 */
export type CreateExamSubject = { maxMarks: number; date: ISODate } & (
  | { subjectId: string; subjectName?: undefined }
  | { subjectName: string; subjectId?: undefined }
)

/** POST /exams (the exam cell). The exam starts as a draft; papers are every section × subject. */
export interface CreateExamBody {
  name: string
  term: string
  sectionIds: string[]
  subjects: CreateExamSubject[]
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
