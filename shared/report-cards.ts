// Results and report cards (Prompt 26; PRD ACA-4, ACA-5): the contract between the API and the app, and the pure
// maths behind a result (totals, grades, rank, class averages, attendance) and the exam cell's analysis. The server
// runs it once, when an exam is published, and freezes the answer in report_cards; the app only ever reads the frozen
// card, so a mark corrected later never changes a card a parent has seen (until the school reissues it).
//
//   result      one student's marks in an exam: a row per subject (marks or absent, grade, the class's average), the
//               total over the papers with marks, the percentage, and the rank among classmates with marks in every
//               paper (ties share a rank; a student absent from a paper has no rank)
//   report card the result with everything else on the printed card, as it was on the day: the school's letterhead,
//               the student and guardians, the class teacher and principal, attendance so far this year, co-scholastic
//               grades and the class teacher's remark
//
// Who sees what: staff see the whole card. A parent sees their own children's cards only, without the class averages
// (FAMILY_HIDDEN below): the rank is on the card the school hands out (Prompt 26), a comparison with the class is not.
import type { ISODate } from './types/common'
import { gradeForMarks, type GradingSchemeKey } from './exams'
import type { LearningRefs } from './learning'
import { GRADING_SCHEMES, gradeFor } from './onboarding-catalog'

// ── The card ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** CBSE's co-scholastic areas on the report card, graded A (outstanding), B (very good) or C (fair). */
export const CO_SCHOLASTIC_AREAS = [
  'Work education',
  'Art education',
  'Health and physical education',
  'Discipline',
] as const
export const CO_SCHOLASTIC_GRADES = ['A', 'B', 'C'] as const
export type CoScholasticGrade = (typeof CO_SCHOLASTIC_GRADES)[number]
export const CO_SCHOLASTIC_SCALE = 'A: Outstanding · B: Very good · C: Fair'

/** The longest class teacher's remark on a card, and the most co-scholastic areas. */
export const MAX_REPORT_REMARK = 400
export const MAX_CO_SCHOLASTIC_AREAS = 8
export const MAX_CO_SCHOLASTIC_AREA_NAME = 60

export interface CoScholasticEntry {
  area: string
  grade: string
}

export interface ResultSubject {
  subjectId: string
  /** The subject as the card prints it. */
  name: string
  code: string
  maxMarks: number
  /** Null when absent or not marked. */
  marks: number | null
  absent: boolean
  /** The grade under the school's scheme (null without marks). */
  grade: string | null
  /** The class's average marks in this paper (students with marks). Staff only. */
  classAvg?: number | null
}

/** One student's result in an exam (see the header for each rule). */
export interface StudentResult {
  subjects: ResultSubject[]
  /** Marks over the papers with marks, and those papers' max. */
  total: number
  totalMax: number
  /** Every paper's max. */
  fullMax: number
  /** 0–100 over the papers with marks; null when none has. */
  pct: number | null
  grade: string | null
  /** Among classmates with marks in every paper; null when this student misses one. */
  rank: number | null
  /**
   * How many classmates are ranked: those with marks in every paper. Never the class size (a classmate absent from a
   * paper is not ranked), which is `classSize`; a screen that prints "of N" says which it means.
   */
  rankOf: number
  /** The students of the class the exam was sat in. Absent on cards frozen before this was recorded. */
  classSize?: number
  /** The sum of the subjects' class averages (when every paper has one), and it as a percentage. Staff only. */
  classAvgTotal?: number | null
  classAvgPct?: number | null
}

export interface ReportCardAttendance {
  /** Days attended (present or late 1, a half day 0.5) of the days a register was taken. */
  attended: number
  working: number
  /** 0–100, rounded; null when no register was taken. */
  pct: number | null
  from: ISODate | null
  to: ISODate | null
}

/** Everything on a report card, as frozen when it was issued. */
export interface ReportCardData extends StudentResult {
  school: {
    name: string
    address: string
    board: string
    logoUrl: string | null
    academicYear: string
  }
  exam: { id: string; name: string; term: string; publishedOn: ISODate | null }
  student: {
    id: string
    admissionNo: string
    firstName: string
    lastName: string
    dob: ISODate | null
    rollNo: number | null
    sectionId: string
    className: string
    sectionName: string
  }
  guardians: { father: string | null; mother: string | null }
  classTeacher: string | null
  principal: string | null
  gradingScheme: GradingSchemeKey
  attendance: ReportCardAttendance
  coScholastic: CoScholasticEntry[]
  remark: string
}

/** A card as the API gives it. */
export interface ApiReportCard extends ReportCardData {
  /** 1 for the card frozen at publishing; a reissue adds the next. 0 for a preview (nothing is frozen yet). */
  version: number
  /** When this version was issued (IST, "2026-09-10T13:10"); null for a preview. */
  issuedAt: string | null
  /**
   * Staff only: the marks have been corrected since this card was issued, so a reissue would change it. Never sent to
   * a family.
   */
  outdated?: boolean
}

/** What a family's copy of a card leaves out: comparisons with the class, and the staff's "outdated" flag. */
export function forFamily(card: ApiReportCard): ApiReportCard {
  const { classAvgTotal: _t, classAvgPct: _p, outdated: _o, ...rest } = card
  void _t
  void _p
  void _o
  return {
    ...rest,
    subjects: card.subjects.map(({ classAvg: _a, ...subject }) => {
      void _a
      return subject
    }),
  }
}

// ── Contract ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** An exam in a student's results list. */
export interface ResultExam {
  id: string
  name: string
  term: string
  /** The first and last paper of the student's class. */
  from: ISODate
  to: ISODate
  publishedOn: ISODate | null
  /** The student's class's papers (subject, max marks, date), in date order. */
  papers: { subjectId: string; maxMarks: number; date: ISODate }[]
}

/**
 * GET /students/:id/results: the student's published results this year, oldest first, each with its frozen card, and
 * the exams of the class whose results aren't out yet (name and dates only: no marks, no status).
 */
export interface StudentResults {
  studentId: string
  sectionId: string | null
  results: { exam: ResultExam; card: ApiReportCard }[]
  pending: ResultExam[]
  gradingScheme: GradingSchemeKey
  refs: LearningRefs
}

/**
 * GET /exams/:id/report-cards?sectionId=: a class's cards in roll order. Published: the frozen cards. Not yet (the
 * exam cell only): a preview from the marks as they are now, `published` false and every card's version 0.
 */
export interface SectionReportCards {
  examId: string
  sectionId: string
  published: boolean
  cards: ApiReportCard[]
  refs: LearningRefs
}

/** PUT /exams/:examId/report-card-notes/:studentId: the class teacher's remark and co-scholastic grades for the card. */
export interface ReportCardNoteBody {
  remark?: string
  coScholastic?: CoScholasticEntry[]
}

export interface ReportCardNote {
  studentId: string
  remark: string
  coScholastic: CoScholasticEntry[]
}

/** POST /exams/:id/report-cards/reissue: new versions of these students' cards from the marks as corrected. */
export interface ReissueBody {
  studentIds: string[]
  reason: string
}
export const MAX_REISSUE_STUDENTS = 200

export interface ReissueResult {
  reissued: number
  /** Students whose card would not change (nothing was written for them). */
  unchanged: number
  notified: number
}

/** One student's overall result in an exam, for the analysis. */
export interface AnalysisScore {
  studentId: string
  admissionNo: string
  name: string
  sectionId: string
  rollNo: number
  total: number
  max: number
  /** 0–100; null when nothing is marked. */
  pct: number | null
  /** Every paper has marks. */
  complete: boolean
}

export interface AnalysisClass {
  sectionId: string
  students: number
  /** Mean of each student's percentage across the papers they sat. Null when nobody has marks. */
  avgPct: number | null
  /** The best three students with every paper marked, highest first. */
  top: { studentId: string; name: string; pct: number }[]
}

/** GET /exams/:id/analysis: a published exam from its frozen cards, with the published exam before it for the drops. */
export interface ExamAnalysis {
  examId: string
  scores: AnalysisScore[]
  byClass: AnalysisClass[]
  bySubject: { subjectId: string; avgPct: number | null }[]
  previous: {
    examId: string
    name: string
    scores: { studentId: string; pct: number | null; complete: boolean }[]
  } | null
  gradingScheme: GradingSchemeKey
  refs: LearningRefs
}

/** Where a "results are out" bell item opens: the parent's Marks tab on that child and exam. */
export function resultsLink(studentId: string, examId: string): string {
  return `/parent/learning?tab=marks&child=${encodeURIComponent(studentId)}&exam=${encodeURIComponent(examId)}`
}

// ── The maths ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ResultPaper {
  subjectId: string
  name: string
  code: string
  maxMarks: number
}

export interface ResultMark {
  marks: number | null
  absent: boolean
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0)
const mean = (xs: readonly number[]) => (xs.length ? sum(xs) / xs.length : null)

/**
 * Standard competition ranking: a total's rank is one more than the number of totals above it, so ties share a rank
 * and the next rank skips ("1, 2, 2, 4").
 */
export function rankOf(total: number, totals: readonly number[]): number {
  return 1 + totals.filter((t) => t > total).length
}

/**
 * A class's results in an exam, by student id. `markOf(studentId, subjectId)` is the student's mark on that paper
 * (undefined: none entered). Class averages count the students of this class with marks; ranks are among the students
 * with marks in every paper.
 */
export function classResults(
  scheme: GradingSchemeKey,
  papers: readonly ResultPaper[],
  studentIds: readonly string[],
  markOf: (studentId: string, subjectId: string) => ResultMark | undefined,
): Map<string, StudentResult> {
  const avgBySubject = new Map(
    papers.map((p) => [
      p.subjectId,
      mean(
        studentIds.flatMap((id) => (markOf(id, p.subjectId)?.marks != null ? [markOf(id, p.subjectId)!.marks!] : [])),
      ),
    ]),
  )
  const scored = (id: string) =>
    papers.flatMap((p) => {
      const m = markOf(id, p.subjectId)
      return m?.marks != null ? [{ got: m.marks, max: p.maxMarks }] : []
    })
  const completeTotals = studentIds
    .map(scored)
    .filter((rows) => papers.length > 0 && rows.length === papers.length)
    .map((rows) => sum(rows.map((r) => r.got)))
  const fullMax = sum(papers.map((p) => p.maxMarks))
  const everyAvg = papers.length > 0 && papers.every((p) => avgBySubject.get(p.subjectId) != null)
  const classAvgTotal = everyAvg ? sum(papers.map((p) => avgBySubject.get(p.subjectId) ?? 0)) : null

  const out = new Map<string, StudentResult>()
  for (const id of studentIds) {
    const rows = scored(id)
    const total = sum(rows.map((r) => r.got))
    const totalMax = sum(rows.map((r) => r.max))
    // Multiplied first, so 28 of 50 is 56 and not 56.00000000000001.
    const pct = totalMax ? (total * 100) / totalMax : null
    const complete = papers.length > 0 && rows.length === papers.length
    out.set(id, {
      subjects: papers.map((p) => {
        const m = markOf(id, p.subjectId)
        const marks = m?.marks ?? null
        return {
          subjectId: p.subjectId,
          name: p.name,
          code: p.code,
          maxMarks: p.maxMarks,
          marks,
          absent: m?.absent ?? false,
          // The same grade the marks screens show for this mark.
          grade: marks == null ? null : gradeForMarks(scheme, marks, p.maxMarks),
          classAvg: avgBySubject.get(p.subjectId) ?? null,
        }
      }),
      total,
      totalMax,
      fullMax,
      pct,
      grade: pct == null ? null : gradeFor(scheme, pct),
      rank: complete ? rankOf(total, completeTotals) : null,
      rankOf: completeTotals.length,
      classSize: studentIds.length,
      classAvgTotal,
      classAvgPct: classAvgTotal != null && fullMax ? (classAvgTotal * 100) / fullMax : null,
    })
  }
  return out
}

/** A day in the daily view, as the report card counts it. */
export type CardDayStatus = 'present' | 'late' | 'halfday' | 'absent' | 'leave'

/** What a day counts for on the card: present and late 1, a half day 0.5, absent and leave 0. */
export const dayWeight = (status: CardDayStatus): number =>
  status === 'present' || status === 'late' ? 1 : status === 'halfday' ? 0.5 : 0

/** The card's attendance line from the days attended (see dayWeight) of the days a register was taken. */
export function attendanceSummary(
  attended: number,
  working: number,
  from: ISODate | null,
  to: ISODate | null,
): ReportCardAttendance {
  if (working <= 0) return { attended: 0, working: 0, pct: null, from: null, to: null }
  // Rounded like every other attendance percentage in the app.
  return { attended, working, pct: Math.round((attended / working) * 100), from, to }
}

/** Attendance on the card from the student's days (the daily view: the latest register of each day). */
export function cardAttendance(days: readonly { date: ISODate; status: CardDayStatus }[]): ReportCardAttendance {
  const dates = days.map((d) => d.date).sort()
  return attendanceSummary(
    sum(days.map((d) => dayWeight(d.status))),
    days.length,
    dates[0] ?? null,
    dates[dates.length - 1] ?? null,
  )
}

/** The part of a card a correction can change: what "outdated" compares, and what a reissue must differ in. */
export function resultFingerprint(result: StudentResult): string {
  return JSON.stringify([
    result.subjects.map((s) => [s.subjectId, s.maxMarks, s.marks, s.absent]),
    result.total,
    result.totalMax,
    result.rank,
    result.rankOf,
    // (classSize is not part of it: a card frozen before it was recorded is not "outdated" for lacking it.)
  ])
}

/** The analysis's per-student score from a card. */
export function scoreOf(
  card: Pick<ReportCardData, 'student' | 'subjects' | 'total' | 'totalMax' | 'pct'>,
): AnalysisScore {
  return {
    studentId: card.student.id,
    admissionNo: card.student.admissionNo,
    name: `${card.student.firstName} ${card.student.lastName}`.trim(),
    sectionId: card.student.sectionId,
    rollNo: card.student.rollNo ?? 0,
    total: card.total,
    max: card.totalMax,
    pct: card.pct,
    complete: card.subjects.length > 0 && card.subjects.every((s) => s.marks != null),
  }
}

/** An exam across its classes from its cards: each class's average and top three, and each subject's average. */
export function analyse(
  cards: readonly Pick<ReportCardData, 'student' | 'subjects' | 'total' | 'totalMax' | 'pct'>[],
): Pick<ExamAnalysis, 'scores' | 'byClass' | 'bySubject'> {
  const scores = cards.map(scoreOf)
  const sectionIds = [...new Set(scores.map((s) => s.sectionId))]
  const byClass = sectionIds.map((sectionId) => {
    const own = scores.filter((s) => s.sectionId === sectionId)
    return {
      sectionId,
      students: own.length,
      avgPct: mean(own.flatMap((s) => (s.pct == null ? [] : [s.pct]))),
      top: own
        .filter((s): s is AnalysisScore & { pct: number } => s.complete && s.pct != null)
        .sort((a, b) => b.pct - a.pct || a.rollNo - b.rollNo)
        .slice(0, 3)
        .map((s) => ({ studentId: s.studentId, name: s.name, pct: s.pct })),
    }
  })
  const subjectIds = [...new Set(cards.flatMap((c) => c.subjects.map((s) => s.subjectId)))]
  const bySubject = subjectIds.map((subjectId) => ({
    subjectId,
    avgPct: mean(
      cards.flatMap((c) => {
        const s = c.subjects.find((x) => x.subjectId === subjectId)
        return s?.marks != null && s.maxMarks > 0 ? [(s.marks * 100) / s.maxMarks] : []
      }),
    ),
  }))
  return { scores, byClass, bySubject }
}

/** "A1 91–100 · A2 81–90 · … · E below 33": the scheme's bands as the card's footnote prints them. */
export function gradingScaleText(scheme: GradingSchemeKey): string {
  const bands = GRADING_SCHEMES[scheme].bands
  return bands
    .map((b, i) => {
      const top = i === 0 ? 100 : bands[i - 1]!.minPct - 1
      return b.minPct === 0 ? `${b.grade} below ${top + 1}` : `${b.grade} ${b.minPct}–${top}`
    })
    .join(' · ')
}
