// Loaders for Prompt 26's screens: a student's published results (the parent's Marks tab and report card, Parent Home's
// latest marks, the student profiles), a class's report cards for an exam (the exam cell's preview and the print run)
// and a published exam's analysis (the exam cell's Analysis tab, the principal's Academics). Each fetches through
// TanStack Query, writes the results cache (src/store/resultsCache.ts) and reports a Loader for <LoadGate>. In a mock
// session nothing is fetched and the loader is ready at once.
//
// A load the API refuses (403: not this person's student or class; 409: not published yet) or can't find (404) fills
// the cache with "nothing", so the screen shows its own empty state: a real school never falls back to the demo's data.
import { useQueries, useQuery } from '@tanstack/react-query'
import type { ExamAnalysis, SectionReportCards, StudentResults } from '@shared/report-cards'
import { ApiError } from '@/lib/api'
import { useExamsCache } from '@/store/examsCache'
import { useResultsCache } from '@/store/resultsCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { learningApiIdOf } from '@/data/learning/read'
import { StaleLoadError } from '@/data/people/loaders'
import { examsApi, type ExamsApi } from './api'
import { examIdMapFor, examsLoadCache } from './loaders'
import { cardFrom, resultExamFrom } from './normalize'

export const resultsKeys = {
  all: ['exams', 'results'] as const,
  student: (studentId: string) => ['exams', 'results', 'student', studentId] as const,
  cards: (examId: string, sectionId: string) => ['exams', 'results', 'cards', examId, sectionId] as const,
  analysis: (examId: string) => ['exams', 'results', 'analysis', examId] as const,
}

/** The results cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
function resultsLoadCache() {
  const generation = useResultsCache.getState().generation
  return () => {
    const state = useResultsCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

/** The API's id for an app id any cache has seen (exams, learning, the timetable, people), or the id itself if it is one. */
export const resultsApiIdOf = (appId: string): string | undefined =>
  useExamsCache.getState().apiId[appId] ?? learningApiIdOf(appId)

/** The API said no (not this person's to read, or not there, or not ready): the screen gets an honest nothing. */
const refused = (error: unknown): boolean => error instanceof ApiError && [403, 404, 409].includes(error.status)

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** A student's published results with their frozen cards, and the class's exams still to come. */
export async function loadStudentResults(studentAppId: string, api: ExamsApi = examsApi): Promise<number> {
  const exams = examsLoadCache()
  const results = resultsLoadCache()
  const apiId = resultsApiIdOf(studentAppId)
  let body: StudentResults | null = null
  if (apiId) {
    try {
      body = await api.studentResults(apiId)
    } catch (error) {
      if (!refused(error)) throw error
    }
  }
  if (!body) {
    results().ingestStudent(studentAppId, { results: [], pendingExamIds: [] })
    return 0
  }
  const m = examIdMapFor(body.refs)
  const own = body.sectionId ? m.section(body.sectionId) : ''
  const published = body.results.map((r) => {
    const card = cardFrom(r.card, m)
    // The card says which student it is by the API's id; the screen asked by its own.
    return { ...resultExamFrom(r.exam, card.student.sectionId, true, m), card: { ...card, student: { ...card.student, id: studentAppId } } }
  })
  const pending = body.pending.map((e) => resultExamFrom(e, own, false, m))
  const all = [...published, ...pending]
  exams().mergeExams(
    {
      exams: all.map((x) => x.exam),
      meta: Object.fromEntries(all.map((x) => [x.exam.id, x.meta])),
      sections: m.sections,
      subjects: m.subjects,
      gradingScheme: body.gradingScheme,
      // A parent has no exams list of her own: her children's results are all the exams she gets.
      loaded: useSession.getState().currentRole === 'parent',
    },
    [...m.ids, { appId: studentAppId, apiId: body.studentId }],
  )
  results().ingestStudent(studentAppId, {
    results: published.map((x) => ({ examId: x.exam.id, card: x.card })),
    pendingExamIds: pending.map((x) => x.exam.id),
  })
  return published.length
}

/** A class's report cards for an exam: the frozen ones, or the exam cell's preview before publishing. */
export async function loadSectionCards(examAppId: string, sectionAppId: string, api: ExamsApi = examsApi): Promise<number> {
  const exams = examsLoadCache()
  const results = resultsLoadCache()
  const examId = resultsApiIdOf(examAppId)
  const sectionId = resultsApiIdOf(sectionAppId)
  let body: SectionReportCards | null = null
  if (examId && sectionId) {
    try {
      body = await api.sectionCards(examId, sectionId)
    } catch (error) {
      if (!refused(error)) throw error
    }
  }
  if (!body) {
    results().ingestSectionCards(examAppId, sectionAppId, { published: false, cards: [] })
    return 0
  }
  const m = examIdMapFor(body.refs)
  // The exam keeps the id the screen knows it by (the card names it by the API's).
  const cards = body.cards.map((card) => {
    const mapped = cardFrom(card, m)
    return { ...mapped, exam: { ...mapped.exam, id: examAppId }, student: { ...mapped.student, sectionId: sectionAppId } }
  })
  const state = exams()
  state.mergeExams(
    { exams: [], meta: {}, sections: m.sections, subjects: m.subjects, gradingScheme: state.gradingScheme ?? 'cbse', loaded: false },
    m.ids,
  )
  results().ingestSectionCards(examAppId, sectionAppId, { published: body.published, cards })
  return cards.length
}

/** A published exam's analysis from its frozen cards. */
export async function loadExamAnalysis(examAppId: string, api: ExamsApi = examsApi): Promise<number> {
  const exams = examsLoadCache()
  const results = resultsLoadCache()
  const examId = resultsApiIdOf(examAppId)
  let body: ExamAnalysis | null = null
  if (examId) {
    try {
      body = await api.analysis(examId)
    } catch (error) {
      if (!refused(error)) throw error
    }
  }
  if (!body) {
    results().ingestAnalysis(examAppId, { scores: [], byClass: [], bySubject: [] })
    return 0
  }
  const m = examIdMapFor(body.refs)
  const studentOf = new Map(body.scores.map((s) => [s.studentId, m.student({ id: s.studentId, admissionNo: s.admissionNo })]))
  const student = (apiId: string) => studentOf.get(apiId) ?? useExamsCache.getState().appId[apiId] ?? apiId
  const state = exams()
  state.mergeExams(
    { exams: [], meta: {}, sections: m.sections, subjects: m.subjects, gradingScheme: body.gradingScheme, loaded: false },
    m.ids,
  )
  const previous = body.previous
  results().ingestAnalysis(
    examAppId,
    {
      scores: body.scores.map((s) => ({ ...s, studentId: student(s.studentId), sectionId: m.section(s.sectionId) })),
      byClass: body.byClass.map((c) => ({
        ...c,
        sectionId: m.section(c.sectionId),
        top: c.top.map((t) => ({ ...t, studentId: student(t.studentId) })),
      })),
      bySubject: body.bySubject.map((s) => ({ ...s, subjectId: m.subject(s.subjectId) })),
    },
    previous
      ? {
          examId: m.exam(previous.examId, previous.name),
          // Only the percentage and "sat every paper" came with the earlier exam.
          scores: previous.scores.map((s) => ({
            studentId: student(s.studentId),
            admissionNo: '',
            name: '',
            sectionId: '',
            rollNo: 0,
            total: 0,
            max: 0,
            pct: s.pct,
            complete: s.complete,
          })),
        }
      : undefined,
  )
  return body.scores.length
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A student's results (the parent's Marks tab and report card, Home's latest marks, a student's profile). */
export function useStudentResultsLoader(studentAppId: string | undefined, enabled = true): Loader {
  const source = useDataSource()
  const on = source === 'api' && enabled && Boolean(studentAppId)
  const query = useQuery({
    queryKey: resultsKeys.student(studentAppId ?? ''),
    queryFn: () => loadStudentResults(studentAppId!),
    enabled: on,
  })
  return on ? fromQuery(query) : READY
}

/** A class's report cards for an exam (the exam cell's preview, the print run, a class teacher's own class). */
export function useSectionCardsLoader(examAppId: string | undefined, sectionAppId: string | undefined, enabled = true): Loader {
  const source = useDataSource()
  const on = source === 'api' && enabled && Boolean(examAppId && sectionAppId)
  const query = useQuery({
    queryKey: resultsKeys.cards(examAppId ?? '', sectionAppId ?? ''),
    queryFn: () => loadSectionCards(examAppId!, sectionAppId!),
    enabled: on,
    // A preview follows the marks, and a correction turns a card "outdated": every opening reads them again.
    staleTime: 0,
  })
  return on ? fromQuery(query) : READY
}

/** The analysis of each of these published exams (one for the exam cell's tab; all of them for the principal's list). */
export function useExamAnalysisLoader(examAppIds: readonly string[], enabled = true): Loader {
  const source = useDataSource()
  const on = source === 'api' && enabled
  const queries = useQueries({
    queries: examAppIds.map((examId) => ({
      queryKey: resultsKeys.analysis(examId),
      queryFn: () => loadExamAnalysis(examId),
      enabled: on,
    })),
  })
  return on && queries.length ? combineLoaders(...queries.map((q) => fromQuery(q))) : READY
}
