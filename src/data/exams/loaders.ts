// Loaders for Prompt 25's screens: the teacher's Marks (her exams and papers, then the open paper's class and marks),
// the console's Exams list, and the pending-marks tile on Teacher Today. Each screen calls one hook; it fetches through
// TanStack Query, writes the normalized records into the cache (src/store/examsCache.ts) and reports a Loader for
// <LoadGate>. In a mock session nothing is fetched and the loader is ready at once.
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery } from '@tanstack/react-query'
import type { ExamList, PaperMarks } from '@shared/exams'
import type { LearningRefs } from '@shared/learning'
import { ApiError } from '@/lib/api'
import { useExamsCache } from '@/store/examsCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { fromQuery, READY, type Loader } from '@/data/loader'
import { StaleLoadError } from '@/data/people/loaders'
import { bridgeFor, DEMO_SCHOOL } from '@/data/people/bridge'
import { examsApi, type ExamsApi } from './api'
import { examIdMap, examsFrom, paperMarksFrom, type ExamIdMap } from './normalize'
import { cachedPaper } from './read'

export const examsKeys = {
  all: ['exams'] as const,
  list: ['exams', 'list'] as const,
  paper: (examId: string, sectionId: string, subjectId: string) => ['exams', 'paper', examId, sectionId, subjectId] as const,
}

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
export function examsLoadCache() {
  const generation = useExamsCache.getState().generation
  return () => {
    const state = useExamsCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

/** The id map for a response's refs (the demo bridge for the demo school). */
export function examIdMapFor(refs: LearningRefs): ExamIdMap {
  const subdomain = useSession.getState().school?.subdomain
  return examIdMap(refs, bridgeFor(subdomain), subdomain === DEMO_SCHOOL, useExamsCache.getState().appId)
}

/** A paper's API id, or an error the screen can show. */
export function requirePaperApiId(examId: string, sectionId: string, subjectId: string): string {
  const paper = cachedPaper(examId, sectionId, subjectId)
  if (!paper) throw new Error('This paper isn’t on School OS yet. Reload the page and try again.')
  return paper.apiId
}

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

export function ingestExamList(list: ExamList) {
  const m = examIdMapFor(list.refs)
  const { exams, papers, meta } = examsFrom(list.exams, m)
  return { exams, papers, meta, m }
}

/** This year's exams in the caller's scope (a teacher's own class-subjects). A role that may not read them gets none. */
export async function loadExams(api: ExamsApi = examsApi): Promise<number> {
  const cache = examsLoadCache()
  let list: ExamList
  try {
    list = await api.exams()
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      cache().ingestExams({ exams: [], meta: {}, papers: [], sections: [], subjects: [], gradingScheme: 'cbse', today: '' }, [])
      return 0
    }
    throw error
  }
  const { exams, papers, meta, m } = ingestExamList(list)
  cache().ingestExams(
    { exams, meta, papers, sections: m.sections, subjects: m.subjects, staffNames: m.staffNames, gradingScheme: list.gradingScheme, today: list.today },
    m.ids,
  )
  return exams.length
}

/** One paper's answer (a load or a write) into the cache. Returns what it held, in the app's shapes. */
export function ingestPaperMarks(body: PaperMarks, cache = useExamsCache.getState()) {
  const m = examIdMapFor(body.refs)
  const result = paperMarksFrom(body, m)
  cache.ingestPaper({ ...result, sections: m.sections, subjects: m.subjects, staffNames: m.staffNames, gradingScheme: body.gradingScheme }, m.ids)
  return result
}

// How many writes each paper has seen (started or answered) in this tab: a load that was on its way across one is
// older than the write's answer, so it must not replace it in the cache.
const paperWrites = new Map<string, number>()
const paperKey = (examId: string, sectionId: string, subjectId: string) => `${examId}|${sectionId}|${subjectId}`
export function notePaperWrite(examId: string, sectionId: string, subjectId: string): void {
  const key = paperKey(examId, sectionId, subjectId)
  paperWrites.set(key, (paperWrites.get(key) ?? 0) + 1)
}

/** A paper's class and marks (the teacher's entry table). */
export async function loadPaperMarks(examId: string, sectionId: string, subjectId: string, api: ExamsApi = examsApi): Promise<number> {
  const cache = examsLoadCache()
  const key = paperKey(examId, sectionId, subjectId)
  const writes = paperWrites.get(key) ?? 0
  const body = await api.paper(requirePaperApiId(examId, sectionId, subjectId))
  // A save or a submit crossed this load: its answer is newer than this one.
  if ((paperWrites.get(key) ?? 0) !== writes) return body.students.length
  return ingestPaperMarks(body, cache()).students.length
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** This year's exams with the caller's papers (the teacher's Marks, the console's Exams, Teacher Today's tile). */
export function useExamsLoader(enabled = true): Loader {
  const source = useDataSource()
  const role = useSession((s) => s.currentRole)
  const on = source === 'api' && enabled && role !== 'parent'
  const list = useQuery({ queryKey: examsKeys.list, queryFn: () => loadExams(), enabled: on })
  return on ? fromQuery(list) : READY
}

/** The open paper's class and marks. Waits for the exams list (it holds the paper's id). */
export function usePaperMarksLoader(examId: string, sectionId: string, subjectId: string): Loader {
  const source = useDataSource()
  const known = useExamsCache((s) => Boolean(s.papers[`${examId}|${sectionId}|${subjectId}`]))
  const on = source === 'api' && known
  const paper = useQuery({
    queryKey: examsKeys.paper(examId, sectionId, subjectId),
    queryFn: () => loadPaperMarks(examId, sectionId, subjectId),
    enabled: on,
    // Marks are entered from more than one place (another device, the exam cell): every opening reads them again.
    staleTime: 0,
  })
  return on ? fromQuery(paper) : READY
}
