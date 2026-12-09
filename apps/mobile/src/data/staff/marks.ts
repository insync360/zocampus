// The teacher's Marks tab: her exams and papers (GET /v1/exams, already limited to the class-subjects she teaches), a
// paper's class and marks, and the two writes (PUT .../marks saves a draft, POST .../submit locks it for moderation).
// The rules are the web's, from shared/exams.ts: parseMarkCell and markProblem check each row, paperOpenForEntry says
// whether the paper still takes marks. Marks writes need the network, so they are not in the offline outbox.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import {
  computeStats,
  parseMarkCell,
  sameMark,
  type ApiExam,
  type ApiPaper,
  type MarkRowInput,
  type MarksStats,
  type PaperMarks,
} from '@shared/exams'
import { examsApi } from '../client'

export const marksKeys = {
  all: ['staff', 'marks'] as const,
  exams: ['staff', 'marks', 'exams'] as const,
  paper: (paperId: string) => ['staff', 'marks', 'paper', paperId] as const,
}

/** This year's exams with the teacher's papers (newest exam first, as the web lists them). */
export function useStaffExams() {
  return useQuery({
    queryKey: marksKeys.exams,
    queryFn: async () => {
      const list = await examsApi.exams()
      return { ...list, exams: [...list.exams].reverse() }
    },
  })
}

/** One paper: its class in roll order and the saved marks. */
export function usePaperMarks(paperId: string | null) {
  return useQuery({
    queryKey: paperId ? marksKeys.paper(paperId) : ['staff', 'marks', 'paper', 'none'],
    enabled: !!paperId,
    queryFn: () => examsApi.paper(paperId as string),
  })
}

/** The newest exam taking marks, else the newest one: where the screen opens. */
export function defaultExam(exams: ApiExam[]): ApiExam | undefined {
  return exams.find((e) => e.status === 'marks_entry') ?? exams[0]
}

// ── Rows ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the teacher typed for a student: text ("AB" for absent too) and the Absent switch. */
export interface RowEdit {
  text: string
  absent: boolean
}
export type RowEdits = Record<string, RowEdit>

export type RowState =
  | { state: 'empty' }
  | { state: 'absent' }
  | { state: 'ok'; value: number }
  | { state: 'error'; code: 'not_a_mark' | 'over_max'; value: number | null }

/** A row as the screen reads it: the switch wins, then the web's cell rules ("AB" absent; 0 to max, whole or half). */
export function rowState(edit: RowEdit, max: number): RowState {
  if (edit.absent) return { state: 'absent' }
  return parseMarkCell(edit.text, max)
}

/** The rows as the paper has them saved. */
export function savedRows(paper: PaperMarks): RowEdits {
  const byStudent = new Map(paper.marks.map((m) => [m.studentId, m]))
  return Object.fromEntries(
    paper.students.map((s) => {
      const m = byStudent.get(s.id)
      return [s.id, { text: m?.marks == null ? '' : String(m.marks), absent: Boolean(m?.absent) }]
    }),
  )
}

export interface Tally {
  entered: number
  absent: number
  errors: string[]
  left: number
  complete: boolean
  stats: MarksStats
}

/** Counts for the summary and the stats on the submit confirmation. */
export function tally(paper: PaperMarks, rows: RowEdits): Tally {
  const max = paper.paper.maxMarks
  const states = paper.students.map((s) => ({ s, r: rowState(rows[s.id] ?? { text: '', absent: false }, max) }))
  const errors = states.filter((x) => x.r.state === 'error').map((x) => x.s.id)
  const absent = states.filter((x) => x.r.state === 'absent').length
  const scored = states.flatMap(({ s, r }) =>
    r.state === 'ok' ? [{ name: `${s.firstName} ${s.lastName}`.trim(), value: r.value }] : [],
  )
  const entered = scored.length + absent
  const total = paper.students.length
  return {
    entered,
    absent,
    errors,
    left: total - entered - errors.length,
    complete: total > 0 && entered === total,
    stats: computeStats(scored, absent, total),
  }
}

/**
 * The rows a save or a submit sends: only those that differ from what is saved (the server keeps every other row, so
 * nothing saved elsewhere is overwritten). A cleared row is sent blank.
 */
export function rowsToSend(paper: PaperMarks, rows: RowEdits): MarkRowInput[] {
  const max = paper.paper.maxMarks
  const saved = new Map(paper.marks.map((m) => [m.studentId, m]))
  const out: MarkRowInput[] = []
  for (const s of paper.students) {
    const r = rowState(rows[s.id] ?? { text: '', absent: false }, max)
    if (r.state === 'error') continue
    const now = r.state === 'ok' ? { marks: r.value, absent: false } : { marks: null, absent: r.state === 'absent' }
    const before = saved.get(s.id)
    if (sameMark(now, before ?? { marks: null, absent: false })) continue
    out.push({ studentId: s.id, ...now })
  }
  return out
}

// ── Paper state ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type LockKind = 'published' | 'moderated' | 'approved' | 'submitted' | 'inModeration' | 'notOpen'

/** Why a paper is read-only (null: it takes marks). Wording is the web's `lock.*` keys. */
export function lockKind(exam: PaperMarks['exam'], paper: ApiPaper): LockKind | null {
  if (exam.status === 'published' || paper.status === 'published') return 'published'
  if (paper.status === 'moderated') return 'moderated'
  if (paper.status === 'approved') return 'approved'
  if (paper.status === 'submitted') return 'submitted'
  if (exam.status === 'moderation') return 'inModeration'
  if (exam.status === 'draft') return 'notOpen'
  return null
}

// ── Writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The server refused the write because the paper is locked (submitted meanwhile, or its exam stopped taking marks). */
export const isPaperLocked = (e: unknown): boolean => e instanceof ApiError && e.code === 'paper_locked'
export const isOffline = (e: unknown): boolean =>
  e instanceof ApiError && (e.code === 'network_error' || e.code === 'timeout')

export type MarksWrite = 'save' | 'submit'

/**
 * Saves or submits a paper and puts the server's answer in the cache. The Idempotency-Key is the caller's: one per
 * set of marks, so a retry after a lost answer is the same write and any edit makes it a new one.
 */
export function useMarksWrite() {
  const client = useQueryClient()
  return useCallback(
    async (kind: MarksWrite, paperId: string, rows: MarkRowInput[], idempotencyKey: string) => {
      const answer =
        kind === 'save'
          ? await examsApi.saveMarks(paperId, rows, idempotencyKey)
          : await examsApi.submit(paperId, rows, idempotencyKey)
      client.setQueryData(marksKeys.paper(paperId), answer)
      await client.invalidateQueries({ queryKey: marksKeys.exams })
      return answer
    },
    [client],
  )
}

/** Reload a paper and the list after the server said something changed under the screen. */
export function useReloadMarks() {
  const client = useQueryClient()
  return useCallback(
    (paperId?: string) => client.invalidateQueries({ queryKey: paperId ? marksKeys.paper(paperId) : marksKeys.all }),
    [client],
  )
}

export { newIdempotencyKey }
