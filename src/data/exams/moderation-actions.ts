// The exam cell's and the principal's actions on a submitted paper and on an exam's results (Prompt 26;
// docs/backend/ui-migration-pattern.md), async. In an API session each calls the API, puts the paper's answer in the
// exams cache and refreshes what it changed (the exams list; after publishing or a reissue, the results too). In a mock
// session it runs the store actions the screens ran before (moderatePaper, decideMarkSubmission, publishExam).
//
// A mark the exam cell changes always names the mark the panel was showing (`seen`), so the server refuses to write
// over anything else (409 marks_changed): the panel then loads the paper again and the person decides on what is there.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { MarkValue, PaperMarks } from '@shared/exams'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { getMarks } from '@/mock'
import type { Mark } from '@/mock/types'
import { useDataStore } from '@/store'
import { useExamsCache } from '@/store/examsCache'
import { examsApi, type ExamsApi } from './api'
import { examsKeys, ingestPaperMarks, notePaperWrite, requirePaperApiId } from './loaders'
import { examApiIdOf } from './read'
import type { PaperRef } from './actions'
import { resultsApiIdOf, resultsKeys } from './results-loaders'

/** A mark the exam cell sets, over the mark its panel was showing (null: the student had none). */
export interface SeenMark {
  studentId: string
  marks: number | null
  absent: boolean
  seen: MarkValue | null
}

export interface ModerationActions {
  /** The exam cell's marks on a paper the teacher still has (a draft): saved as marks entry, each over what it saw. */
  enterMarks(ref: PaperRef, rows: SeenMark[]): Promise<void>
  /** The exam cell submits a complete draft on the teacher's behalf (it is then approved like any other). */
  submitPaper(ref: PaperRef & { by: string }): Promise<void>
  /** Marks changed on a submitted paper (moderation) or a published one (a correction), with the reason. */
  moderateMarks(ref: PaperRef, reason: string, rows: SeenMark[]): Promise<void>
  approvePaper(ref: PaperRef & { by: string }): Promise<void>
  sendBackPaper(ref: PaperRef & { by: string }, reason?: string): Promise<void>
  /** Withdraws an approval (API sessions): the paper is submitted again. */
  reopenPaper(ref: PaperRef): Promise<void>
  /** Exactly these submitted papers, all or none. Returns how many were approved. */
  approveAll(examId: string, papers: PaperRef[], by: string): Promise<number>
  /** Publishes the exam's results. Returns how many report cards were frozen (the mock: none to count). */
  publishExam(examId: string): Promise<{ reportCards: number | null }>
  /** The class teacher's remark on a student's card, until the exam is published (API sessions). */
  saveReportCardRemark(examId: string, studentId: string, remark: string): Promise<void>
  /** New versions of these students' cards from the corrected marks (API sessions). */
  reissueReportCards(examId: string, studentIds: string[], reason: string): Promise<{ reissued: number; unchanged: number }>
}

/** The server refused because a mark is no longer what the panel showed. */
export const isMarksChanged = (error: unknown): boolean => error instanceof ApiError && error.code === 'marks_changed'
/** The server refused because the paper or exam has moved on (someone else approved, sent back or published). */
export const isMovedOn = (error: unknown): boolean =>
  error instanceof ApiError && (error.code === 'transition_not_allowed' || error.code === 'transition_blocked' || error.code === 'paper_locked')

function mockActions(): ModerationActions {
  const store = () => useDataStore.getState()
  const saved = (ref: PaperRef): Mark[] =>
    getMarks(ref.examId, ref.sectionId, ref.subjectId).map((m) => ({ examId: m.examId, studentId: m.studentId, subjectId: m.subjectId, marks: m.marks, absent: m.absent }))
  const toMarks = (ref: PaperRef, rows: SeenMark[]): Mark[] =>
    rows.map((r) => ({ examId: ref.examId, studentId: r.studentId, subjectId: ref.subjectId, marks: r.absent ? null : r.marks, absent: r.absent }))
  const unavailable = () => Promise.reject(new Error('This is done from a signed-in session.'))
  return {
    enterMarks: async (ref, rows) => store().saveMarks(toMarks(ref, rows)),
    submitPaper: async (ref) => store().submitMarks({ ...ref, marks: [] }),
    moderateMarks: async (ref, _reason, rows) => store().saveMarks(toMarks(ref, rows)),
    approvePaper: async (ref) => store().moderatePaper({ ...ref, marks: saved(ref) }),
    sendBackPaper: async (ref) => store().decideMarkSubmission({ ...ref, decision: 'returned' }),
    reopenPaper: unavailable,
    approveAll: async (_examId, papers, by) => {
      for (const ref of papers) store().moderatePaper({ ...ref, marks: saved(ref), by })
      return papers.length
    },
    publishExam: async (examId) => {
      store().publishExam(examId)
      return { reportCards: null }
    },
    saveReportCardRemark: unavailable,
    reissueReportCards: unavailable,
  }
}

export function apiActions(api: ExamsApi = examsApi, client: QueryClient = appQueryClient): ModerationActions {
  const cache = () => useExamsCache.getState()
  const refreshExams = () => client.invalidateQueries({ queryKey: examsKeys.list })
  const refreshResults = () => client.invalidateQueries({ queryKey: resultsKeys.all })
  const studentApiId = (appId: string) => cache().apiId[appId] ?? appId
  const examApiId = (examId: string) => {
    const id = examApiIdOf(examId)
    if (!id) throw new Error('This exam isn’t on School OS yet. Reload the page and try again.')
    return id
  }

  /**
   * One write to a paper: its answer goes into the cache (a load that crossed it never lands over it), and the exams
   * list is read again. A refusal (4xx) loads the paper and the list again, so the screen shows what the server has.
   */
  const onPaper = async (ref: PaperRef, write: (paperId: string) => Promise<PaperMarks>): Promise<void> => {
    const generation = cache().generation
    const paperId = requirePaperApiId(ref.examId, ref.sectionId, ref.subjectId)
    const note = () => notePaperWrite(ref.examId, ref.sectionId, ref.subjectId)
    note()
    try {
      const body = await write(paperId)
      note()
      if (cache().generation === generation) ingestPaperMarks(body)
      await refreshExams()
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        await Promise.allSettled([
          client.invalidateQueries({ queryKey: examsKeys.paper(ref.examId, ref.sectionId, ref.subjectId) }),
          refreshExams(),
        ])
      }
      throw error
    }
  }

  return {
    enterMarks: (ref, rows) =>
      onPaper(ref, (paperId) =>
        api.saveMarks(
          paperId,
          rows.map((r) => ({ studentId: studentApiId(r.studentId), marks: r.absent ? null : r.marks, absent: r.absent, expected: r.seen })),
          newIdempotencyKey(),
        ),
      ),
    submitPaper: (ref) => onPaper(ref, (paperId) => api.submit(paperId, [], newIdempotencyKey())),
    moderateMarks: (ref, reason, rows) =>
      onPaper(ref, (paperId) =>
        api.moderate(
          paperId,
          {
            reason,
            rows: rows.map((r) => ({ studentId: studentApiId(r.studentId), marks: r.absent ? null : r.marks, absent: r.absent, expected: r.seen })),
          },
          newIdempotencyKey(),
        ),
      ),
    approvePaper: (ref) => onPaper(ref, (paperId) => api.approve(paperId, newIdempotencyKey())),
    sendBackPaper: (ref, reason) => onPaper(ref, (paperId) => api.sendBack(paperId, reason?.trim() || undefined, newIdempotencyKey())),
    reopenPaper: (ref) => onPaper(ref, (paperId) => api.reopen(paperId, newIdempotencyKey())),
    async approveAll(examId, papers) {
      try {
        const done = await api.approveAll(
          examApiId(examId),
          papers.map((ref) => requirePaperApiId(ref.examId, ref.sectionId, ref.subjectId)),
          newIdempotencyKey(),
        )
        return done.approved
      } finally {
        // Approved or refused (a paper moved on meanwhile): the matrix shows what the server has now.
        await Promise.allSettled([refreshExams(), client.invalidateQueries({ queryKey: ['exams', 'paper'] })])
      }
    },
    async publishExam(examId) {
      try {
        const done = await api.publish(examApiId(examId), newIdempotencyKey())
        return { reportCards: done.reportCards }
      } finally {
        await Promise.allSettled([refreshExams(), refreshResults(), client.invalidateQueries({ queryKey: ['exams', 'paper'] })])
      }
    },
    async saveReportCardRemark(examId, studentId, remark) {
      const student = resultsApiIdOf(studentId)
      if (!student) throw new Error('This student isn’t on School OS yet. Reload the page and try again.')
      await api.saveNote(examApiId(examId), student, { remark }, newIdempotencyKey())
      await refreshResults()
    },
    async reissueReportCards(examId, studentIds, reason) {
      const ids = studentIds.map((id) => {
        const apiId = resultsApiIdOf(id)
        if (!apiId) throw new Error('This student isn’t on School OS yet. Reload the page and try again.')
        return apiId
      })
      const done = await api.reissue(examApiId(examId), ids, reason, newIdempotencyKey())
      await refreshResults()
      return { reissued: done.reissued, unchanged: done.unchanged }
    },
  }
}

export function moderationActions(source: DataSource): ModerationActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The moderation and publishing actions for the current session's data source. */
export function useModerationActions(): ModerationActions {
  const source = useDataSource()
  return useMemo(() => moderationActions(source), [source])
}
