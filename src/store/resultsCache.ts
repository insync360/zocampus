// The client cache for Prompt 26's results from the API (docs/backend/ui-migration-pattern.md): a student's published
// results with their frozen report cards, a class's cards for an exam (the exam cell's preview and the print run), and
// a published exam's analysis. Loaders (src/data/exams/results-loaders.ts) write here; the '@/mock' selectors
// (getExamResult, getLatestExamMarks, getReportCard, getExamScores, getExamAnalytics) read it in a real (API) session.
// A dev-switcher session never touches it.
//
// Cards are kept as the API sent them (shared/report-cards.ts ApiReportCard) with ids turned into app ids: the
// student, the class, the exam and each subject (the demo bridge keeps the mock's; any other school the API's).
import { create } from 'zustand'
import type { ApiReportCard, ExamAnalysis } from '@shared/report-cards'

/** A student's results as loaded: the exams with a card (oldest first) and the exams still to come. */
export interface StudentResultsEntry {
  /** Exam app ids, oldest first, and each one's card. */
  results: { examId: string; card: ApiReportCard }[]
  pendingExamIds: string[]
}

/** A class's cards for an exam, in roll order. `published` false: a preview (nothing is frozen yet). */
export interface SectionCardsEntry {
  published: boolean
  cards: ApiReportCard[]
}

export type AnalysisEntry = Pick<ExamAnalysis, 'scores' | 'byClass' | 'bySubject'>

export const sectionCardsKey = (examId: string, sectionId: string) => `${examId}|${sectionId}`

export interface ResultsCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  students: Record<string, StudentResultsEntry>
  sectionCards: Record<string, SectionCardsEntry>
  analysis: Record<string, AnalysisEntry>
  /**
   * An earlier exam's scores as another exam's analysis carried them (for "students who dropped"), until that exam's
   * own analysis is loaded.
   */
  previousScores: Record<string, AnalysisEntry['scores']>
  ingestStudent: (studentId: string, entry: StudentResultsEntry) => void
  ingestSectionCards: (examId: string, sectionId: string, entry: SectionCardsEntry) => void
  ingestAnalysis: (examId: string, entry: AnalysisEntry, previous?: { examId: string; scores: AnalysisEntry['scores'] }) => void
  reset: () => void
}

const empty = () => ({
  students: {} as Record<string, StudentResultsEntry>,
  sectionCards: {} as Record<string, SectionCardsEntry>,
  analysis: {} as Record<string, AnalysisEntry>,
  previousScores: {} as Record<string, AnalysisEntry['scores']>,
})

export const useResultsCache = create<ResultsCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestStudent: (studentId, entry) => set((s) => ({ students: { ...s.students, [studentId]: entry } })),
  ingestSectionCards: (examId, sectionId, entry) =>
    set((s) => ({ sectionCards: { ...s.sectionCards, [sectionCardsKey(examId, sectionId)]: entry } })),
  ingestAnalysis: (examId, entry, previous) =>
    set((s) => ({
      analysis: { ...s.analysis, [examId]: entry },
      previousScores: previous ? { ...s.previousScores, [previous.examId]: previous.scores } : s.previousScores,
    })),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
