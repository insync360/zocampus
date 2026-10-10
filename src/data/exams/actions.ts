// The exams and marks store actions, async, for Prompt 25 (docs/backend/ui-migration-pattern.md). The names stay the
// store's (saveMarks, submitMarks, addExam, setExamStatus); the API's own step adds previewMarksImport (the server
// reads the teacher's sheet and matches it to the class). In an API session each calls the API, puts the answer in the
// cache and refreshes the exams list (its counts feed Teacher Today's tile and the console); in a mock session it runs
// the store action.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { MAX_MARKS_SHEET_BYTES, type MarkRowInput } from '@shared/exams'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { getMarksImportPreview } from '@/mock'
import type { Exam, ExamStatus, Mark, MarksImportRow } from '@/mock/types'
import { useDataStore } from '@/store'
import { useExamsCache } from '@/store/examsCache'
import { learningApiIdOf } from '@/data/learning/read'
import { examsApi, type ExamsApi } from './api'
import { examsKeys, ingestPaperMarks, notePaperWrite, requirePaperApiId } from './loaders'
import { examApiIdOf } from './read'

export interface PaperRef {
  examId: string
  sectionId: string
  subjectId: string
}

export interface ExamsActions {
  /** Save a draft of a paper's marks: the rows given (in an API session the screen sends only the rows it changed). */
  saveMarks(input: PaperRef & { marks: Mark[] }, options?: { idempotencyKey?: string }): Promise<void>
  /** The final marks, then lock the paper for moderation ("Submitted · awaiting HOD"). */
  submitMarks(input: PaperRef & { by: string; marks: Mark[] }, options?: { idempotencyKey?: string }): Promise<void>
  /** The rows of an uploaded sheet, matched to the class (a mock session: the demo's sheet). */
  previewMarksImport(input: PaperRef & { file: File | null }): Promise<{ fileName: string; rows: MarksImportRow[] }>
  /** Create exam (a draft). */
  addExam(exam: Omit<Exam, 'id' | 'status'>, options?: { idempotencyKey?: string }): Promise<Exam>
  /** Open marks entry (the API moves a draft exam to marks entry only). */
  setExamStatus(examId: string, status: ExamStatus): Promise<void>
}

/** A file as base64, for the sheet preview. */
export async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function mockActions(): ExamsActions {
  const store = () => useDataStore.getState()
  return {
    saveMarks: async ({ marks }) => store().saveMarks(marks),
    submitMarks: async ({ examId, sectionId, subjectId, by, marks }) => store().submitMarks({ examId, sectionId, subjectId, by, marks }),
    previewMarksImport: async ({ examId, sectionId, subjectId }) => ({
      fileName: 'Mid-term-marks.xlsx',
      rows: getMarksImportPreview(examId, sectionId, subjectId),
    }),
    addExam: async (exam) => store().addExam(exam),
    setExamStatus: async (examId, status) => store().setExamStatus(examId, status),
  }
}

/** The server refused a write because the paper is locked (submitted, or its exam isn't taking marks). */
export const isPaperLocked = (error: unknown): boolean => error instanceof ApiError && error.code === 'paper_locked'

export function apiActions(api: ExamsApi = examsApi, client: QueryClient = appQueryClient): ExamsActions {
  const cache = () => useExamsCache.getState()
  const refresh = () => client.invalidateQueries({ queryKey: examsKeys.list })
  /**
   * A write to a paper. A load of the paper that started before it never lands over its answer (notePaperWrite). A
   * write the server refused (locked, or marks that don't add up with what is saved now: someone else changed the
   * paper) loads the paper and the list again, so the screen shows what the server has.
   */
  const whenLocked = async <T,>(input: PaperRef, write: () => Promise<T>): Promise<T> => {
    const note = () => notePaperWrite(input.examId, input.sectionId, input.subjectId)
    note()
    try {
      const answer = await write()
      note()
      return answer
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        await Promise.allSettled([
          client.invalidateQueries({ queryKey: examsKeys.paper(input.examId, input.sectionId, input.subjectId) }),
          refresh(),
        ])
      }
      throw error
    }
  }
  /** The marks as the API takes them: API student ids, and a blank (no marks, not absent) clears the row. */
  const rowsOf = (marks: Mark[]): MarkRowInput[] =>
    marks.map((m) => ({
      studentId: cache().apiId[m.studentId] ?? m.studentId,
      marks: m.absent ? null : m.marks,
      absent: m.absent,
    }))

  return {
    async saveMarks(input, options = {}) {
      const generation = cache().generation
      const paperId = requirePaperApiId(input.examId, input.sectionId, input.subjectId)
      const body = await whenLocked(input, () =>
        api.saveMarks(paperId, rowsOf(input.marks), options.idempotencyKey ?? newIdempotencyKey()),
      )
      if (cache().generation === generation) ingestPaperMarks(body)
      await refresh()
    },

    async submitMarks(input, options = {}) {
      const generation = cache().generation
      const paperId = requirePaperApiId(input.examId, input.sectionId, input.subjectId)
      const body = await whenLocked(input, () =>
        api.submit(paperId, rowsOf(input.marks), options.idempotencyKey ?? newIdempotencyKey()),
      )
      if (cache().generation === generation) ingestPaperMarks(body)
      await refresh()
    },

    async previewMarksImport({ examId, sectionId, subjectId, file }) {
      if (!file) throw new Error('Choose the Excel or CSV file first.')
      if (file.size > MAX_MARKS_SHEET_BYTES) throw new Error('The file is larger than 512 KB.')
      const preview = await api.previewSheet(requirePaperApiId(examId, sectionId, subjectId), {
        fileName: file.name,
        contentBase64: await fileToBase64(file),
      })
      const appOf = cache().appId
      return {
        fileName: preview.fileName,
        rows: preview.rows.map((r) => ({
          rollNo: r.rollNo ?? 0,
          name: r.name,
          marks: r.marks ?? 0,
          ...(r.studentId ? { studentId: appOf[r.studentId] ?? r.studentId } : {}),
          ...(r.error ? { error: r.error, errorCode: r.error } : {}),
          absent: r.absent,
          marksText: r.marksText,
        })),
      }
    },

    async addExam(exam, options = {}) {
      const apiId = (id: string) => {
        const found = learningApiIdOf(id) ?? cache().apiId[id]
        if (!found) throw new Error('This class or subject isn’t on School OS yet. Reload the page and try again.')
        return found
      }
      const created = await api.createExam(
        {
          name: exam.name,
          term: exam.term,
          sectionIds: exam.sectionIds.map(apiId),
          subjects: exam.subjects.map((s) => ({ subjectId: apiId(s.subjectId), maxMarks: s.maxMarks, date: s.date })),
        },
        options.idempotencyKey ?? newIdempotencyKey(),
      )
      await refresh()
      // A new exam keeps the API's id (the list's next load names it so too).
      return { ...exam, id: created.id, status: created.status }
    },

    async setExamStatus(examId, status) {
      if (status !== 'marks_entry') throw new Error('Only opening marks entry is done here.')
      const id = examApiIdOf(examId)
      if (!id) throw new Error('This exam isn’t on School OS yet. Reload the page and try again.')
      await api.openEntry(id)
      await refresh()
    },
  }
}

export function examsActions(source: DataSource): ExamsActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The exams and marks actions for the current session's data source. */
export function useExamsActions(): ExamsActions {
  const source = useDataSource()
  return useMemo(() => examsActions(source), [source])
}
