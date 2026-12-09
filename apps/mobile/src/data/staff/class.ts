// The teacher's Class tab: her class-subjects (from her timetable), the syllabus plans, a section's homework, updating a
// chapter's progress, and posting homework with an optional attachment (ticket, then the upload, then the post).
// The rules (progress, behind, the limits on an attachment) are shared/learning.ts, the same ones the web uses.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import { putUpload, UploadError, type UploadFetch } from '@shared/api/upload'
import {
  HOMEWORK_ATTACHMENT_TYPES,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  type ApiHomework,
  type HomeworkAttachmentInput,
  type HomeworkAttachmentType,
  type SyllabusPlanList,
  type SyllabusPlanResult,
} from '@shared/learning'
import { weekRange, type TeacherTimetable } from '@shared/timetable'
import { learningApi, timetableApi } from '../client'
import { useSchoolToday } from '../today'
import { readFileBody, type PickedFile } from './pickers'

export const classKeys = {
  all: ['staff', 'class'] as const,
  timetable: (today: string) => ['staff', 'class', 'timetable', today] as const,
  plans: ['staff', 'class', 'plans'] as const,
  homework: (sectionId: string) => ['staff', 'class', 'homework', sectionId] as const,
}

// ── Rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PROGRESS_STEP = 5

/** One step of 5 up or down from `value` (a value between steps goes to the next multiple of 5), kept within 0 to 100. */
export function stepProgress(value: number, direction: 1 | -1): number {
  const next =
    direction === 1
      ? Math.floor(value / PROGRESS_STEP) * PROGRESS_STEP + PROGRESS_STEP
      : Math.ceil(value / PROGRESS_STEP) * PROGRESS_STEP - PROGRESS_STEP
  return Math.min(100, Math.max(0, next))
}

/** The content type of a picked file, from its type or its extension; null when it is not a PDF, JPG or PNG. */
export function attachmentType(file: Pick<PickedFile, 'mimeType' | 'name'>): HomeworkAttachmentType | null {
  if (file.mimeType && (HOMEWORK_ATTACHMENT_TYPES as readonly string[]).includes(file.mimeType))
    return file.mimeType as HomeworkAttachmentType
  const ext = /\.(\w+)$/.exec(file.name)?.[1]?.toLowerCase()
  return ext === 'pdf'
    ? 'application/pdf'
    : ext === 'png'
      ? 'image/png'
      : ext === 'jpg' || ext === 'jpeg'
        ? 'image/jpeg'
        : null
}

/** What is wrong with a file for homework ('type': not a PDF, JPG or PNG; 'size': empty, over 10 MB, or a size the phone did not report: it is never read into memory to find out), or null. */
export function attachmentProblem(file: Pick<PickedFile, 'mimeType' | 'name' | 'size'>): 'type' | 'size' | null {
  if (!attachmentType(file)) return 'type'
  if (file.size === null || file.size > MAX_HOMEWORK_ATTACHMENT_BYTES || file.size === 0) return 'size'
  return null
}

export interface ClassSubject {
  sectionId: string
  subjectId: string
  /** "10-A" */
  sectionLabel: string
  /** "Maths" */
  subjectShort: string
  subjectName: string
  isClassTeacher: boolean
}

/** The teacher's class-subjects from her timetable: the higher classes first, then by section and subject. */
export function classSubjectsOf(timetable: Pick<TeacherTimetable, 'slots' | 'sections' | 'subjects'>): ClassSubject[] {
  const found = new Map<string, ClassSubject>()
  for (const slot of timetable.slots) {
    const key = `${slot.sectionId}|${slot.subjectId}`
    if (found.has(key)) continue
    const section = timetable.sections.find((s) => s.id === slot.sectionId)
    const subject = timetable.subjects.find((s) => s.id === slot.subjectId)
    if (!section || !subject) continue
    found.set(key, {
      sectionId: section.id,
      subjectId: subject.id,
      sectionLabel: `${section.className}-${section.sectionName}`,
      subjectShort: subject.shortName ?? subject.name,
      subjectName: subject.name,
      isClassTeacher: section.classTeacherId !== null && section.classTeacherId === slot.teacherId,
    })
  }
  const grade = (c: ClassSubject) => Number.parseInt(c.sectionLabel, 10) || 0
  return [...found.values()].sort(
    (a, b) =>
      grade(b) - grade(a) ||
      a.sectionLabel.localeCompare(b.sectionLabel) ||
      a.subjectShort.localeCompare(b.subjectShort),
  )
}

/** A refusal that is the network being down, not the server saying no. */
export const isOffline = (error: unknown): boolean =>
  error instanceof ApiError && (error.code === 'network_error' || error.code === 'timeout')

/** The attachment could not be sent to its upload link. */
export class AttachmentUploadError extends Error {
  override name = 'AttachmentUploadError'
}

// ── Reads ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** GET /v1/timetable/me for this and next week, as her class-subjects. */
export function useMyClasses() {
  const today = useSchoolToday()
  const query = useQuery({
    queryKey: classKeys.timetable(today ?? ''),
    enabled: Boolean(today),
    queryFn: () => timetableApi.mine(weekRange(today as string)),
    select: classSubjectsOf,
  })
  return query
}

/** GET /v1/syllabus/plans: her plans, with the school's day the figures are for. */
export function useSyllabusPlans() {
  return useQuery({ queryKey: classKeys.plans, queryFn: () => learningApi.plans() })
}

/** GET /v1/homework?sectionId=: the section's homework, newest first (the screen keeps this class's subject). */
export function useSectionHomework(sectionId: string | undefined) {
  return useQuery({
    queryKey: classKeys.homework(sectionId ?? ''),
    enabled: Boolean(sectionId),
    queryFn: () => learningApi.sectionHomework(sectionId as string),
    select: (list): ApiHomework[] => list.homework,
  })
}

// ── Writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ProgressInput {
  planId: string
  chapterId: string
  progressPct: number
  note: string
  /** One per opening of the sheet: a retry after a failure is the same write. */
  idempotencyKey: string
}

/** POST /v1/syllabus/plans/:planId/chapters/:chapterId/progress. The plan the server answers with replaces the one on screen. */
export function useUpdateProgress() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: ProgressInput) =>
      learningApi.progress(
        input.planId,
        input.chapterId,
        { progressPct: input.progressPct, note: input.note.trim() },
        input.idempotencyKey,
      ),
    onSuccess: (result: SyllabusPlanResult) => {
      client.setQueryData<SyllabusPlanList>(
        classKeys.plans,
        (old) =>
          old && {
            ...old,
            today: result.today,
            weekStart: result.weekStart,
            plans: old.plans.map((p) => (p.id === result.plan.id ? result.plan : p)),
          },
      )
      void client.invalidateQueries({ queryKey: classKeys.plans })
    },
  })
}

/** Where the upload goes: the phone's fetch (replaced in tests). */
export const uploads: { fetch: UploadFetch<Blob> } = {
  fetch: (url, init) => globalThis.fetch(url, init) as ReturnType<UploadFetch<Blob>>,
}

export interface HomeworkInput {
  sectionId: string
  subjectId: string
  title: string
  description: string
  dueDate: string
  file: PickedFile | null
  /** One per draft: a retried post is the same write. */
  idempotencyKey: string
}

// A retry of the same post reuses its upload, so it sends the same body under the same key.
const uploadsByPost = new Map<string, { uri: string; attachment: HomeworkAttachmentInput }>()

/** Forgets the uploads kept for retries (the composer closed). */
export const clearUploads = () => uploadsByPost.clear()

/** The attachment's upload: checked against the shared limits, then ticket, then PUT. Throws before any request when the file is refused. */
async function uploadAttachment(file: PickedFile, postKey: string): Promise<HomeworkAttachmentInput> {
  const done = uploadsByPost.get(postKey)
  if (done?.uri === file.uri) return done.attachment
  const problem = attachmentProblem(file)
  if (problem) throw new Error(problem)
  const { body } = await readFileBody(file.uri)
  const size = file.size as number
  const contentType = attachmentType(file) as HomeworkAttachmentType
  const description = { fileName: file.name, contentType, sizeBytes: size }
  const ticket = await learningApi.requestAttachment(description)
  try {
    await putUpload(uploads.fetch, ticket, body)
  } catch (error) {
    if (error instanceof UploadError)
      throw new AttachmentUploadError(`The attachment could not be uploaded (${error.status}).`)
    throw error
  }
  const attachment = { ...description, uploadId: ticket.uploadId }
  uploadsByPost.set(postKey, { uri: file.uri, attachment })
  return attachment
}

/** Uploads the attachment (when there is one) and then POST /v1/homework. Needs the network. */
export function usePostHomework() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: HomeworkInput): Promise<ApiHomework> => {
      const attachment = input.file ? await uploadAttachment(input.file, input.idempotencyKey) : undefined
      const created = await learningApi.postHomework(
        {
          sectionId: input.sectionId,
          subjectId: input.subjectId,
          title: input.title.trim(),
          ...(input.description.trim() ? { description: input.description.trim() } : {}),
          dueDate: input.dueDate,
          ...(attachment ? { attachment } : {}),
        },
        input.idempotencyKey,
      )
      uploadsByPost.delete(input.idempotencyKey)
      return created
    },
    onSuccess: (_created, input) => client.invalidateQueries({ queryKey: classKeys.homework(input.sectionId) }),
  })
}

export { newIdempotencyKey }
