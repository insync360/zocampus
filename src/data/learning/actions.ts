// The homework and syllabus store actions, async, for Prompt 24 (docs/backend/ui-migration-pattern.md). The names stay
// the store's (addHomework, toggleHomeworkDone, updateChapter, setPlanChapters, addSyllabusPlan); the API's own shapes
// add markHomeworkSeen (a parent opened it), editChapter (the console's one-chapter inline edit), recalculateExpected,
// nudgeTeacher and homeworkAttachmentLink. In an API session each calls the API, puts the answer in the cache and
// refreshes the affected queries (the plans list feeds the principal's and the dashboard's figures); in a mock session
// it runs the store action.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import {
  chapterStatusFor,
  HOMEWORK_ATTACHMENT_TYPES,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  type ChapterEditBody,
  type HomeworkAttachmentType,
  type HomeworkCreateBody,
  type NudgeResult,
} from '@shared/learning'
import { newIdempotencyKey } from '@/lib/api'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { getSyllabusPlan, getSyllabusProgress, TODAY_ISO } from '@/mock'
import type { Chapter, Homework, SyllabusPlan } from '@/mock/types'
import { useDataStore } from '@/store'
import { useLearningCache } from '@/store/learningCache'
import { learningApi, putHomeworkFile, type LearningApi } from './api'
import { idMapFor, ingestPlanResult, learningKeys, requireApiId } from './loaders'
import { homeworkFrom } from './normalize'

export type HomeworkInput = Omit<Homework, 'id' | 'postedAt'> & {
  /** The file to attach (API sessions upload it; the mock keeps only its name). */
  file?: File
}

export interface LearningActions {
  addHomework(input: HomeworkInput, options?: { idempotencyKey?: string }): Promise<Homework>
  toggleHomeworkDone(studentId: string, homeworkId: string, done: boolean): Promise<void>
  /** A parent opened a homework for this child (once per child and homework a session). */
  markHomeworkSeen(studentId: string, homeworkId: string): Promise<void>
  /** The teacher's Update progress (moves her last update). Returns the plan's actual % afterwards. */
  updateChapter(planId: string, chapter: Chapter, progressPct: number, note: string, options?: { idempotencyKey?: string }): Promise<number>
  /** The console's inline edit of one chapter (the teacher's last update stays). `next` is the chapter as edited. */
  editChapter(planId: string, next: Chapter, patch: ChapterEditBody): Promise<void>
  /** Recalculate expected: `replanned` is what the mock applies; the API replans on its own day. Returns expected %. */
  recalculateExpected(planId: string, replanned: Chapter[]): Promise<number>
  addSyllabusPlan(plan: Omit<SyllabusPlan, 'id' | 'lastUpdated'>, options?: { idempotencyKey?: string }): Promise<SyllabusPlan>
  /** Null in a mock session (the toast is all the mock did). */
  nudgeTeacher(planId: string): Promise<NudgeResult | null>
  /** A signed download link for a homework's file, or null when it has no stored file (a mock session). */
  homeworkAttachmentLink(id: string): Promise<string | null>
}

/** The upload's content type, from the file's type or its extension; null when it isn't a PDF, JPG or PNG. */
export function homeworkFileType(file: Pick<File, 'type' | 'name'>): HomeworkAttachmentType | null {
  if ((HOMEWORK_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) return file.type as HomeworkAttachmentType
  const ext = /\.(\w+)$/.exec(file.name)?.[1]?.toLowerCase()
  return ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : null
}

/** What's wrong with a file for homework ('type': not a PDF, JPG or PNG; 'size': empty or over 10 MB), or null. */
export function homeworkFileProblem(file: Pick<File, 'type' | 'name' | 'size'>): 'type' | 'size' | null {
  if (!homeworkFileType(file)) return 'type'
  if (file.size > MAX_HOMEWORK_ATTACHMENT_BYTES || file.size === 0) return 'size'
  return null
}

function mockActions(): LearningActions {
  const store = () => useDataStore.getState()
  return {
    addHomework: async ({ file: _file, ...input }) => store().addHomework(input),
    toggleHomeworkDone: async (studentId, homeworkId, done) => {
      const isDone = store().homeworkDone.includes(`${studentId}:${homeworkId}`)
      if (isDone !== done) store().toggleHomeworkDone(studentId, homeworkId)
    },
    markHomeworkSeen: async () => undefined,
    updateChapter: async (planId, chapter, progressPct, note) => {
      const status = chapterStatusFor(progressPct)
      store().updateChapter(planId, chapter.id, {
        progressPct,
        status,
        actualEnd: status === 'completed' ? (chapter.actualEnd ?? TODAY_ISO) : undefined,
        note: note.trim() || undefined,
      })
      const plan = getSyllabusPlan(planId)
      return plan ? getSyllabusProgress(plan).actualPct : 0
    },
    editChapter: async (planId, next) => {
      const plan = getSyllabusPlan(planId)
      if (plan) store().setPlanChapters(planId, plan.chapters.map((c) => (c.id === next.id ? next : c)))
    },
    recalculateExpected: async (planId, replanned) => {
      store().setPlanChapters(planId, replanned)
      const plan = getSyllabusPlan(planId)
      return plan ? getSyllabusProgress(plan).expectedPct : 0
    },
    addSyllabusPlan: async (plan) => store().addSyllabusPlan(plan),
    nudgeTeacher: async () => null,
    homeworkAttachmentLink: async () => null,
  }
}

/**
 * The file each post (by its idempotency key) uploaded: a retry of the same post reuses the upload, so it sends the same
 * body under the same key and gets the stored answer instead of a "key reused" error (and leaves no orphaned file).
 */
const uploadsByPost = new Map<string, { file: File; attachment: NonNullable<HomeworkCreateBody['attachment']> }>()

export function apiActions(api: LearningApi = learningApi, client: QueryClient = appQueryClient): LearningActions {
  const cache = () => useLearningCache.getState()
  const refreshPlans = () => client.invalidateQueries({ queryKey: learningKeys.plans })
  /** Ingests a plan result unless the session changed while it was on its way. */
  function ingestIfCurrent(generation: number, result: Parameters<typeof ingestPlanResult>[0]) {
    if (cache().generation !== generation) return null
    return ingestPlanResult(result)
  }

  return {
    async addHomework(input, options = {}) {
      const generation = cache().generation
      const postKey = options.idempotencyKey ?? newIdempotencyKey()
      let attachment
      if (input.file) {
        const problem = homeworkFileProblem(input.file)
        if (problem) throw new Error(problem === 'type' ? 'Attach a PDF, JPG or PNG file.' : 'The file must be 10 MB or smaller.')
        const uploaded = uploadsByPost.get(postKey)
        if (uploaded?.file === input.file) attachment = uploaded.attachment
        else {
          const description = { fileName: input.file.name, contentType: homeworkFileType(input.file)!, sizeBytes: input.file.size }
          const ticket = await api.requestAttachment(description)
          await putHomeworkFile(ticket, input.file)
          attachment = { ...description, uploadId: ticket.uploadId }
          uploadsByPost.set(postKey, { file: input.file, attachment })
        }
      }
      const created = await api.postHomework(
        {
          sectionId: requireApiId(input.sectionId),
          subjectId: requireApiId(input.subjectId),
          title: input.title,
          ...(input.description ? { description: input.description } : {}),
          dueDate: input.dueDate,
          ...(attachment ? { attachment } : {}),
        },
        postKey,
      )
      uploadsByPost.delete(postKey)
      // The ids it was posted with are the app's (the API answers with its own).
      const entry = {
        ...homeworkFrom(created, idMapFor({ sections: [], subjects: [], teachers: [] })),
        sectionId: input.sectionId,
        subjectId: input.subjectId,
        teacherId: input.teacherId,
      }
      // The section's other homework stays: this adds one without replacing the section's list.
      if (cache().generation === generation) {
        useLearningCache.setState((s) => ({ homework: { ...s.homework, [entry.id]: entry } }))
      }
      await client.invalidateQueries({ queryKey: learningKeys.homework })
      return entry
    },

    async toggleHomeworkDone(studentId, homeworkId, done) {
      const generation = cache().generation
      cache().setDone(studentId, homeworkId, done)
      try {
        await api.setDone(homeworkId, requireApiId(studentId), done)
      } catch (error) {
        if (cache().generation === generation) cache().setDone(studentId, homeworkId, !done)
        throw error
      }
    },

    async markHomeworkSeen(studentId, homeworkId) {
      const key = `${studentId}:${homeworkId}`
      if (cache().seenSent.includes(key)) return
      cache().markSeenSent(key)
      try {
        await api.markSeen(homeworkId, requireApiId(studentId))
      } catch (error) {
        // Not counted: let the next opening try again.
        useLearningCache.setState((s) => ({ seenSent: s.seenSent.filter((k) => k !== key) }))
        throw error
      }
    },

    async updateChapter(planId, chapter, progressPct, note, options = {}) {
      const generation = cache().generation
      const result = await api.progress(planId, chapter.id, { progressPct, note: note.trim() }, options.idempotencyKey ?? newIdempotencyKey())
      const ingested = ingestIfCurrent(generation, result)
      await refreshPlans()
      return ingested?.meta.actualPct ?? result.plan.actualPct
    },

    async editChapter(planId, next, patch) {
      const generation = cache().generation
      const result = await api.editChapter(planId, next.id, patch)
      ingestIfCurrent(generation, result)
      await refreshPlans()
    },

    async recalculateExpected(planId) {
      const generation = cache().generation
      const result = await api.recalculate(planId)
      ingestIfCurrent(generation, result)
      await refreshPlans()
      return result.plan.expectedPct
    },

    async addSyllabusPlan(plan, options = {}) {
      const generation = cache().generation
      const result = await api.createPlan(
        {
          sectionId: requireApiId(plan.sectionId),
          subjectId: requireApiId(plan.subjectId),
          teacherId: requireApiId(plan.teacherId),
          chapters: plan.chapters.map((c) => ({ title: c.title, targetStart: c.targetStart, targetEnd: c.targetEnd })),
        },
        options.idempotencyKey ?? newIdempotencyKey(),
      )
      const ingested = ingestIfCurrent(generation, result)
      await refreshPlans()
      return ingested?.plan ?? { ...plan, id: result.plan.id }
    },

    async nudgeTeacher(planId) {
      return api.nudge(planId)
    },

    async homeworkAttachmentLink(id) {
      const link = await api.attachmentLink(id)
      return link.url
    },
  }
}

export function learningActions(source: DataSource): LearningActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The homework and syllabus actions for the current session's data source. */
export function useLearningActions(): LearningActions {
  const source = useDataSource()
  return useMemo(() => learningActions(source), [source])
}
