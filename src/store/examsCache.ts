// The client cache for Prompt 25's exams, papers and marks from the API (docs/backend/ui-migration-pattern.md). Loaders
// (src/data/exams/loaders.ts) write here; the '@/mock' selectors (getExamsForSection, getAllExams, getMarks,
// getMarkSubmission, getExamPublishedOn, getPaperStatus, getExamMatrix, getExamProgress, getPendingMarkExams) read it in
// a real (API) session. A dev-switcher session never touches it. Records are in the app's shapes (src/mock/types.ts);
// sections, subjects, students and staff carry app ids (the demo bridge keeps the mock's, and the demo's three exams
// keep their mock ids by name), anything else the API's.
import { create } from 'zustand'
import type { GradingSchemeKey, ModerationKind, PaperStatus } from '@shared/exams'
import type { Exam, Mark, Section, Student, Subject } from '@/mock/types'

/** A paper (section × subject of an exam) as the API last said. */
export interface PaperEntry {
  apiId: string
  examId: string
  sectionId: string
  subjectId: string
  maxMarks: number
  date: string
  status: PaperStatus
  entered: number
  total: number
  /** Staff app id, and IST "YYYY-MM-DDTHH:mm". */
  submittedBy?: string
  submittedAt?: string
  /** Prompt 26: who approved it (staff app id, when they have a staff record), as whom and when. */
  decidedBy?: string
  decidedByRole?: 'admin' | 'principal'
  decidedAt?: string
  /** The last time it was sent back to the teacher, by whom and why. */
  sentBackBy?: string
  sentBackAt?: string
  sentBackReason?: string
  /** Marks the exam cell changed outside marks entry, all told. */
  moderations: number
}

/** One change the exam cell made to a mark outside marks entry (app ids). */
export interface ModerationEntry {
  id: string
  studentId: string
  kind: ModerationKind
  /** "AB", the marks, or null for "no mark". */
  from: number | 'AB' | null
  to: number | 'AB'
  reason: string
  /** Staff app id (undefined: an account with no staff record). */
  by?: string
  at: string
}

export interface ExamMeta {
  apiId: string
  publishedOn: string | null
}

export interface IdPair {
  appId: string
  apiId: string
}

/** "examId|sectionId|subjectId" (app ids). */
export const paperKey = (examId: string, sectionId: string, subjectId: string) => `${examId}|${sectionId}|${subjectId}`

export interface ExamsCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  exams: Exam[]
  examMeta: Record<string, ExamMeta>
  papers: Record<string, PaperEntry>
  /** A loaded paper's class (roll order), its marks, and the exam cell's changes to them (oldest first). */
  paperMarks: Record<string, { students: Student[]; marks: Mark[]; moderations: ModerationEntry[] }>
  /** Sections and subjects the responses named (for labels the other caches don't have). */
  sections: Record<string, Section>
  subjects: Record<string, Subject>
  /** The names of the staff the responses named (who submitted, approved, sent back or moderated a paper). */
  staffNames: Record<string, string>
  gradingScheme: GradingSchemeKey | null
  /** The server's day (the demo school's fixed day). */
  today: string | null
  examsLoaded: boolean
  apiId: Record<string, string>
  appId: Record<string, string>
  ingestExams: (
    input: {
      exams: Exam[]
      meta: Record<string, ExamMeta>
      papers: PaperEntry[]
      sections: Section[]
      subjects: Subject[]
      staffNames?: Record<string, string>
      gradingScheme: GradingSchemeKey
      today: string
    },
    ids: IdPair[],
  ) => void
  /** One paper's fresh state (a load or a write's answer), with its exam's status and its class's marks. */
  ingestPaper: (
    input: {
      paper: PaperEntry
      exam: Exam
      meta: ExamMeta
      students: Student[]
      marks: Mark[]
      moderations: ModerationEntry[]
      sections: Section[]
      subjects: Subject[]
      staffNames?: Record<string, string>
      gradingScheme: GradingSchemeKey
    },
    ids: IdPair[],
  ) => void
  /**
   * Prompt 26: exams named by a student's results or a class's cards (a parent has no exams list of her own). An exam
   * the cache doesn't have is added; one it has keeps its papers and takes the fresher status. `loaded` marks the
   * list as answered (a parent's session: these are all the exams she will ever get).
   */
  mergeExams: (
    input: {
      exams: Exam[]
      meta: Record<string, ExamMeta>
      sections: Section[]
      subjects: Subject[]
      gradingScheme: GradingSchemeKey
      loaded: boolean
    },
    ids: IdPair[],
  ) => void
  reset: () => void
}

const empty = () => ({
  exams: [] as Exam[],
  examMeta: {} as Record<string, ExamMeta>,
  papers: {} as Record<string, PaperEntry>,
  paperMarks: {} as Record<string, { students: Student[]; marks: Mark[]; moderations: ModerationEntry[] }>,
  sections: {} as Record<string, Section>,
  subjects: {} as Record<string, Subject>,
  staffNames: {} as Record<string, string>,
  gradingScheme: null as GradingSchemeKey | null,
  today: null as string | null,
  examsLoaded: false,
  apiId: {} as Record<string, string>,
  appId: {} as Record<string, string>,
})

function withIds(state: Pick<ExamsCacheState, 'apiId' | 'appId'>, ids: IdPair[]) {
  if (!ids.length) return {}
  const apiId = { ...state.apiId }
  const appId = { ...state.appId }
  for (const pair of ids) {
    apiId[pair.appId] = pair.apiId
    appId[pair.apiId] = pair.appId
  }
  return { apiId, appId }
}

const byId = <T extends { id: string }>(current: Record<string, T>, list: T[]) =>
  list.length ? { ...current, ...Object.fromEntries(list.map((x) => [x.id, x])) } : current

export const useExamsCache = create<ExamsCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestExams: (input, ids) =>
    set((s) => ({
      exams: input.exams,
      examMeta: input.meta,
      // The list is the whole of the caller's papers: it replaces what was cached (a loaded paper's marks stay).
      papers: Object.fromEntries(input.papers.map((p) => [paperKey(p.examId, p.sectionId, p.subjectId), p])),
      sections: byId(s.sections, input.sections),
      subjects: byId(s.subjects, input.subjects),
      staffNames: { ...s.staffNames, ...input.staffNames },
      gradingScheme: input.gradingScheme,
      today: input.today,
      examsLoaded: true,
      ...withIds(s, ids),
    })),
  ingestPaper: (input, ids) =>
    set((s) => {
      const k = paperKey(input.paper.examId, input.paper.sectionId, input.paper.subjectId)
      const known = s.exams.some((e) => e.id === input.exam.id)
      return {
        papers: { ...s.papers, [k]: input.paper },
        paperMarks: {
          ...s.paperMarks,
          [k]: { students: input.students, marks: input.marks, moderations: input.moderations },
        },
        // The exam's status may have moved since the list loaded; its papers stay as listed.
        exams: known
          ? s.exams.map((e) => (e.id === input.exam.id ? { ...e, status: input.exam.status } : e))
          : [...s.exams, input.exam],
        examMeta: { ...s.examMeta, [input.exam.id]: input.meta },
        sections: byId(s.sections, input.sections),
        subjects: byId(s.subjects, input.subjects),
        staffNames: { ...s.staffNames, ...input.staffNames },
        gradingScheme: input.gradingScheme,
        ...withIds(s, ids),
      }
    }),
  mergeExams: (input, ids) =>
    set((s) => {
      const known = new Map(s.exams.map((e) => [e.id, e]))
      for (const exam of input.exams) {
        const have = known.get(exam.id)
        // The list's own entry (every class and paper of the exam) is richer than a student's view of it: it learns
        // that results are out, and any class it didn't name yet (a parent's second child sat the same exam in
        // another class).
        known.set(
          exam.id,
          have
            ? {
                ...have,
                status: exam.status === 'published' ? 'published' : have.status,
                sectionIds: [...new Set([...have.sectionIds, ...exam.sectionIds])],
              }
            : exam,
        )
      }
      return {
        exams: [...known.values()],
        examMeta: { ...s.examMeta, ...input.meta },
        sections: byId(s.sections, input.sections),
        subjects: byId(s.subjects, input.subjects),
        gradingScheme: input.gradingScheme,
        examsLoaded: s.examsLoaded || input.loaded,
        ...withIds(s, ids),
      }
    }),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
