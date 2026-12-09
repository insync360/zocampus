// Moved from src/data/learning/api.ts (native app Phase 1): the web and the app call the API through the same factories.
// Calls for Prompt 24's API: homework (lists, post with an attachment, the parent's "seen" and "Done") and syllabus
// plans (lists, the teacher's progress, the console's plans, inline edits, Recalculate expected, Nudge teacher). The
// contract is shared/learning.ts; the server is server/src/routes/homework.ts and syllabus.ts. Writes carry an
// Idempotency-Key and the CSRF header (shared/api/client.ts).
import type {
  ApiHomework,
  ChapterEditBody,
  ChapterProgressBody,
  HomeworkAttachmentType,
  HomeworkCreateBody,
  HomeworkDoneResult,
  HomeworkList,
  HomeworkUploadTicket,
  NudgeResult,
  SyllabusPlanCreateBody,
  SyllabusPlanList,
  SyllabusPlanResult,
} from '../../learning'
import type { EndpointClient } from './client'

const enc = encodeURIComponent

/** Every page of a homework list (newest first), as one list. */
async function allPages(fetchPage: (cursor?: string) => Promise<HomeworkList>): Promise<HomeworkList> {
  const first = await fetchPage()
  const homework = [...first.homework]
  const refs = {
    sections: [...first.refs.sections],
    subjects: [...first.refs.subjects],
    teachers: [...first.refs.teachers],
  }
  let cursor = first.nextCursor
  while (cursor) {
    const page = await fetchPage(cursor)
    homework.push(...page.homework)
    refs.sections.push(...page.refs.sections)
    refs.subjects.push(...page.refs.subjects)
    refs.teachers.push(...page.refs.teachers)
    cursor = page.nextCursor
  }
  return { homework, refs, nextCursor: null }
}

export function createLearningApi(client: EndpointClient) {
  return {
    sectionHomework: (sectionId: string) =>
      allPages((cursor) =>
        client.get<HomeworkList>('/v1/homework', { query: cursor ? { sectionId, cursor } : { sectionId } }),
      ),
    /** One page of a child's homework (newest first); pass `nextCursor` back for the next, older page. The app scrolls through these. */
    childHomeworkPage: (studentId: string, cursor?: string | null) =>
      client.get<HomeworkList>(`/v1/homework/child/${enc(studentId)}`, cursor ? { query: { cursor } } : undefined),
    childHomework: (studentId: string) =>
      allPages((cursor) =>
        client.get<HomeworkList>(`/v1/homework/child/${enc(studentId)}`, cursor ? { query: { cursor } } : undefined),
      ),
    requestAttachment: (
      body: { fileName: string; contentType: HomeworkAttachmentType; sizeBytes: number },
      idempotencyKey?: string,
    ) => client.post<HomeworkUploadTicket>('/v1/homework/attachments', body, { idempotencyKey }),
    postHomework: (body: HomeworkCreateBody, idempotencyKey?: string) =>
      client.post<ApiHomework>('/v1/homework', body, { idempotencyKey }),
    markSeen: (id: string, studentId: string) =>
      client.post<{ homeworkId: string; studentId: string; seenAt: string }>(`/v1/homework/${enc(id)}/seen`, {
        studentId,
      }),
    setDone: (id: string, studentId: string, done: boolean) =>
      client.put<HomeworkDoneResult>(`/v1/homework/${enc(id)}/done`, { studentId, done }),
    attachmentLink: (id: string) =>
      client.get<{ url: string; expiresAt: string }>(`/v1/homework/${enc(id)}/attachment`),
    plans: () => client.get<SyllabusPlanList>('/v1/syllabus/plans'),
    plan: (id: string) => client.get<SyllabusPlanResult>(`/v1/syllabus/plans/${enc(id)}`),
    createPlan: (body: SyllabusPlanCreateBody, idempotencyKey?: string) =>
      client.post<SyllabusPlanResult>('/v1/syllabus/plans', body, { idempotencyKey }),
    editChapter: (planId: string, chapterId: string, body: ChapterEditBody) =>
      client.patch<SyllabusPlanResult>(`/v1/syllabus/plans/${enc(planId)}/chapters/${enc(chapterId)}`, body),
    recalculate: (planId: string) =>
      client.post<SyllabusPlanResult>(`/v1/syllabus/plans/${enc(planId)}/recalculate`, {}),
    progress: (planId: string, chapterId: string, body: ChapterProgressBody, idempotencyKey?: string) =>
      client.post<SyllabusPlanResult>(`/v1/syllabus/plans/${enc(planId)}/chapters/${enc(chapterId)}/progress`, body, {
        idempotencyKey,
      }),
    nudge: (planId: string) => client.post<NudgeResult>(`/v1/syllabus/plans/${enc(planId)}/nudge`, {}),
  }
}

export type LearningApi = ReturnType<typeof createLearningApi>
