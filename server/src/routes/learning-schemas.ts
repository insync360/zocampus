// Request schemas for homework and the syllabus (Prompt 24). The contract is shared/learning.ts; these mirror it.
import { z } from 'zod'
import {
  HOMEWORK_ATTACHMENT_TYPES,
  isISODate,
  MAX_CHAPTER_NOTE,
  MAX_CHAPTER_TITLE,
  MAX_CHAPTERS,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  MAX_HOMEWORK_DESCRIPTION,
  MAX_HOMEWORK_PAGE,
  MAX_HOMEWORK_TITLE,
} from '@shared/learning'

const isoDate = z.string().refine(isISODate, 'Use a date as YYYY-MM-DD.')
const percent = z.number().int().min(0).max(100)

export const byId = z.strictObject({ id: z.uuid() })
export const byChapter = z.strictObject({ id: z.uuid(), chapterId: z.uuid() })
export const byStudent = z.strictObject({ studentId: z.uuid() })

/** Pages of a homework list (default and maximum 500, newest first; `cursor` is the previous page's nextCursor). */
const paging = {
  limit: z.coerce.number().int().min(1).max(MAX_HOMEWORK_PAGE).default(MAX_HOMEWORK_PAGE),
  cursor: z.string().max(200).optional(),
}
export const homeworkListQuery = z.strictObject({ sectionId: z.uuid(), subjectId: z.uuid().optional(), ...paging })
export const childHomeworkQuery = z.strictObject(paging)

const fileName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((n) => ![...n].some((ch) => ch === '/' || ch === '\\' || ch.charCodeAt(0) < 0x20), 'Not a file name.')

export const homeworkAttachmentRequest = z.strictObject({
  fileName,
  contentType: z.enum(HOMEWORK_ATTACHMENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_HOMEWORK_ATTACHMENT_BYTES),
})

export const createHomeworkBody = z.strictObject({
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  title: z.string().trim().min(1, 'Add a title.').max(MAX_HOMEWORK_TITLE),
  description: z.string().trim().max(MAX_HOMEWORK_DESCRIPTION).optional(),
  dueDate: isoDate,
  attachment: homeworkAttachmentRequest.extend({ uploadId: z.uuid() }).strict().optional(),
})

export const seenBody = z.strictObject({ studentId: z.uuid() })
export const doneBody = z.strictObject({ studentId: z.uuid(), done: z.boolean() })

const chapterInput = z
  .strictObject({
    title: z.string().trim().min(1, 'Name the chapter.').max(MAX_CHAPTER_TITLE),
    targetStart: isoDate,
    targetEnd: isoDate,
  })
  .refine((c) => c.targetEnd >= c.targetStart, 'A chapter cannot end before it starts.')

export const createPlanBody = z.strictObject({
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  teacherId: z.uuid(),
  chapters: z.array(chapterInput).min(1, 'Add at least one chapter.').max(MAX_CHAPTERS),
})

export const chapterEditBody = z
  .strictObject({
    targetStart: isoDate.optional(),
    targetEnd: isoDate.optional(),
    actualEnd: isoDate.optional(),
    progressPct: percent.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to change.')

export const progressBody = z.strictObject({
  progressPct: percent,
  note: z.string().max(MAX_CHAPTER_NOTE).optional(),
})
