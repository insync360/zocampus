// Request schemas for exams and marks entry (Prompt 25). The contract is shared/exams.ts; these mirror it.
import { z } from 'zod'
import {
  MAX_EXAM_NAME,
  MAX_EXAM_SECTIONS,
  MAX_EXAM_SUBJECTS,
  MAX_EXAM_TERM,
  MAX_MARK_ROWS,
  MAX_MARKS_SHEET_BYTES,
  MAX_PAPER_MARKS,
} from '@shared/exams'
import { isISODate } from '@shared/learning'

const isoDate = z.string().refine(isISODate, 'Use a date as YYYY-MM-DD.')

export const byId = z.strictObject({ id: z.uuid() })

/**
 * A row of marks: a number (the server checks it against the paper's max and the half-mark rule, and says which row),
 * absent, or neither (a blank: clears the row). Any finite number gets through here so the answer can name the row.
 */
const markRow = z.strictObject({
  studentId: z.uuid(),
  marks: z.number().finite().nullable(),
  absent: z.boolean(),
})

export const saveMarksBody = z.strictObject({
  rows: z.array(markRow).max(MAX_MARK_ROWS),
})

export const createExamBody = z
  .strictObject({
    name: z.string().trim().min(1, 'Enter the exam name.').max(MAX_EXAM_NAME),
    term: z.string().trim().min(1, 'Choose the term.').max(MAX_EXAM_TERM),
    sectionIds: z.array(z.uuid()).min(1, 'Choose at least one class.').max(MAX_EXAM_SECTIONS),
    subjects: z
      .array(
        z.strictObject({
          subjectId: z.uuid(),
          maxMarks: z.number().int().min(1).max(MAX_PAPER_MARKS),
          date: isoDate,
        }),
      )
      .min(1, 'Choose at least one subject.')
      .max(MAX_EXAM_SUBJECTS),
  })
  .refine((b) => new Set(b.sectionIds).size === b.sectionIds.length, 'A class is chosen twice.')
  .refine((b) => new Set(b.subjects.map((s) => s.subjectId)).size === b.subjects.length, 'A subject is chosen twice.')

/** The sheet, base64 (4 characters for every 3 bytes, so the limit is a third over the file's). */
export const marksSheetBody = z.strictObject({
  fileName: z.string().trim().min(1).max(200),
  contentBase64: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_MARKS_SHEET_BYTES / 3) * 4 + 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Not base64.'),
})
