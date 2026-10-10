// What the '@/mock' selectors read in an API session for results and report cards (Prompt 26): plain reads of the
// results cache (src/store/resultsCache.ts), and the frozen card turned into the shapes the screens already use
// (getExamResult's result, getReportCard's card). The selectors decide when the cache is the answer; in an API session
// it always is, for the demo school too: a result that hasn't loaded is no result, never the mock's.
import type { GradingSchemeKey } from '@shared/exams'
import type { ApiReportCard, CoScholasticEntry } from '@shared/report-cards'
import type { Exam, Student } from '@/mock/types'
import { sectionCardsKey, useResultsCache } from '@/store/resultsCache'
import { useExamsCache } from '@/store/examsCache'

const cache = () => useResultsCache.getState()

/** One subject of a student's result, as the Marks tab and the report card print it. */
export interface ExamResultRow {
  subjectId: string
  maxMarks: number
  marks: number | null
  absent: boolean
  /** The class's average marks; null when nobody has marks, or when the reader isn't given it (a family). */
  classAvg: number | null
  /** API sessions: the subject's name and the grade as frozen on the card. */
  name?: string
  grade?: string | null
}

/** One student's result in an exam (the '@/mock' getExamResult). */
export interface ExamResultView {
  exam: Exam
  rows: ExamResultRow[]
  total: number
  totalMax: number
  pct: number | null
  /** Only when every paper is marked. */
  rank: number | undefined
  /** How many classmates are ranked (those with marks in every paper): not the class size. */
  rankOf: number
  /** The students of the class, when the result carries it. */
  classSize?: number
  classAvgTotal: number | null
  classAvgPct: number | null
}

/** Everything on a student's report card (the '@/mock' getReportCard). */
export interface ReportCardView {
  student: Student
  result: ExamResultView
  classTeacher?: string
  principal?: string
  father?: string
  mother?: string
  attendance: { attended: number; working: number; pct: number | null; from?: string; to?: string }
  coScholastic: CoScholasticEntry[]
  remark: string
  published: boolean
  // API sessions: what the frozen card carries, so the sheet needs nothing from the app's own records.
  school?: ApiReportCard['school']
  classLabel?: string
  gradingScheme?: GradingSchemeKey
  /** 0 for a preview; 1 as first issued; higher after a reissue. */
  version?: number
  issuedAt?: string | null
  /** The marks were corrected since the card was issued (exam cell only). */
  outdated?: boolean
}

export const studentResultsLoaded = (studentId: string) => Boolean(cache().students[studentId])
export const cachedStudentResults = (studentId: string) => cache().students[studentId]
export const cachedSectionCards = (examId: string, sectionId: string) => cache().sectionCards[sectionCardsKey(examId, sectionId)]
export const cachedAnalysis = (examId: string) => cache().analysis[examId]
/** An exam's scores: its own analysis, or what a later exam's analysis carried of it. */
export const cachedScores = (examId: string) => cache().analysis[examId]?.scores ?? cache().previousScores[examId]

/** A student's card for an exam: from their own results, else from a loaded class's cards. */
export function cachedCard(studentId: string, examId: string): { card: ApiReportCard; published: boolean } | undefined {
  const own = cache().students[studentId]?.results.find((r) => r.examId === examId)
  if (own) return { card: own.card, published: true }
  for (const [key, entry] of Object.entries(cache().sectionCards)) {
    if (!key.startsWith(`${examId}|`)) continue
    const card = entry.cards.find((c) => c.student.id === studentId)
    if (card) return { card, published: entry.published }
  }
  return undefined
}

/** The exam a card is for: the cache's, or one made from the card when the list never named it. */
export function examOfCard(card: ApiReportCard, examId: string): Exam {
  return (
    useExamsCache.getState().exams.find((e) => e.id === examId) ?? {
      id: examId,
      name: card.exam.name,
      term: card.exam.term,
      sectionIds: [card.student.sectionId],
      subjects: card.subjects.map((s) => ({ subjectId: s.subjectId, maxMarks: s.maxMarks, date: card.exam.publishedOn ?? '' })),
      status: card.exam.publishedOn ? 'published' : 'marks_entry',
    }
  )
}

export function resultViewOf(card: ApiReportCard, exam: Exam): ExamResultView {
  return {
    exam,
    rows: card.subjects.map((s) => ({
      subjectId: s.subjectId,
      maxMarks: s.maxMarks,
      marks: s.marks,
      absent: s.absent,
      classAvg: s.classAvg ?? null,
      name: s.name,
      grade: s.grade,
    })),
    total: card.total,
    totalMax: card.totalMax,
    pct: card.pct,
    rank: card.rank ?? undefined,
    rankOf: card.rankOf,
    ...(card.classSize != null ? { classSize: card.classSize } : {}),
    classAvgTotal: card.classAvgTotal ?? null,
    classAvgPct: card.classAvgPct ?? null,
  }
}

/** The card's student as the app's Student (only what a report card prints is the API's). */
export function studentOfCard(card: ApiReportCard): Student {
  const s = card.student
  return {
    id: s.id,
    admissionNo: s.admissionNo,
    firstName: s.firstName,
    lastName: s.lastName,
    sectionId: s.sectionId,
    rollNo: s.rollNo ?? 0,
    dob: s.dob ?? '',
    gender: 'M',
    house: '',
    guardianIds: [],
    siblingIds: [],
    apaarId: '',
    attendancePct: card.attendance.pct ?? 0,
    feeStatus: 'paid',
  }
}

export function reportCardViewOf(card: ApiReportCard, exam: Exam, published: boolean): ReportCardView {
  return {
    student: studentOfCard(card),
    result: resultViewOf(card, exam),
    classTeacher: card.classTeacher ?? undefined,
    principal: card.principal ?? undefined,
    father: card.guardians.father ?? undefined,
    mother: card.guardians.mother ?? undefined,
    attendance: {
      attended: card.attendance.attended,
      working: card.attendance.working,
      pct: card.attendance.pct,
      from: card.attendance.from ?? undefined,
      to: card.attendance.to ?? undefined,
    },
    coScholastic: card.coScholastic,
    remark: card.remark,
    published,
    school: card.school,
    classLabel: `${card.student.className}-${card.student.sectionName}`,
    gradingScheme: card.gradingScheme,
    version: card.version,
    issuedAt: card.issuedAt,
    ...(card.outdated !== undefined ? { outdated: card.outdated } : {}),
  }
}
