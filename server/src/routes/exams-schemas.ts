// Request schemas for exams, marks entry (Prompt 25), moderation, publishing and report cards (Prompt 26). The contracts
// are shared/exams.ts and shared/report-cards.ts; these mirror them.
import { z } from 'zod'
import {
  MAX_APPROVE_ALL,
  MAX_EXAM_NAME,
  MAX_EXAM_SECTIONS,
  MAX_EXAM_SUBJECTS,
  MAX_EXAM_TERM,
  MAX_MARK_ROWS,
  MAX_MARKS_SHEET_BYTES,
  MAX_MODERATION_REASON,
  MAX_PAPER_MARKS,
  MIN_MODERATION_REASON,
} from '@shared/exams'
import { cleanSubjectName, MAX_SUBJECT_NAME, subjectNameKey, subjectNameProblem } from '@shared/exam-subjects'
import { isISODate } from '@shared/learning'
import {
  CO_SCHOLASTIC_GRADES,
  MAX_CO_SCHOLASTIC_AREA_NAME,
  MAX_CO_SCHOLASTIC_AREAS,
  MAX_REISSUE_STUDENTS,
  MAX_REPORT_REMARK,
} from '@shared/report-cards'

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
  // The mark as the sender saw it (null: none), when it wants to be refused rather than overwrite anything else.
  expected: z
    .strictObject({ marks: z.number().finite().nullable(), absent: z.boolean() })
    .refine((v) => v.absent !== (v.marks !== null), 'A mark is marks or absent.')
    .nullable()
    .optional(),
})

export const saveMarksBody = z.strictObject({
  rows: z.array(markRow).max(MAX_MARK_ROWS),
})

/** A subject typed in Create exam ("Add subject"): cleaned, with letters, not too long (shared/exam-subjects.ts). */
const typedSubjectName = z
  .string()
  .max(MAX_SUBJECT_NAME * 4)
  .transform(cleanSubjectName)
  .superRefine((name, ctx) => {
    const problem = subjectNameProblem(name)
    if (problem) ctx.addIssue({ code: 'custom', message: problem })
  })

/** A paper of a new exam: the subject (by id, or a typed name), whole max marks from 1 to 1000, and its date. */
const paperBy = <T extends z.ZodRawShape>(subject: T) =>
  z.strictObject({ ...subject, maxMarks: z.number().int().min(1).max(MAX_PAPER_MARKS), date: isoDate })

export const createExamBody = z
  .strictObject({
    name: z.string().trim().min(1, 'Enter the exam name.').max(MAX_EXAM_NAME),
    term: z.string().trim().min(1, 'Choose the term.').max(MAX_EXAM_TERM),
    sectionIds: z.array(z.uuid()).min(1, 'Choose at least one class.').max(MAX_EXAM_SECTIONS),
    subjects: z
      .array(z.union([paperBy({ subjectId: z.uuid() }), paperBy({ subjectName: typedSubjectName })]))
      .min(1, 'Choose at least one subject.')
      .max(MAX_EXAM_SUBJECTS),
  })
  .refine((b) => new Set(b.sectionIds).size === b.sectionIds.length, 'A class is chosen twice.')
  .refine((b) => {
    // By id, and by typed name ignoring case (the server also refuses a name that turns out to be a chosen id).
    const keys = b.subjects.map((s) =>
      'subjectId' in s ? `id:${s.subjectId}` : `name:${subjectNameKey(s.subjectName)}`,
    )
    return new Set(keys).size === keys.length
  }, 'A subject is chosen twice.')

/** The sheet, base64 (4 characters for every 3 bytes, so the limit is a third over the file's). */
export const marksSheetBody = z.strictObject({
  fileName: z.string().trim().min(1).max(200),
  contentBase64: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_MARKS_SHEET_BYTES / 3) * 4 + 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Not base64.'),
})

// ── Moderation, publishing and report cards (Prompt 26) ─────────────────────────────────────────────────────────────

const reason = z.string().trim().min(MIN_MODERATION_REASON, 'Say why, in a few words.').max(MAX_MODERATION_REASON)

/** A mark as its sender saw it: marks, or absent (never both). */
const markValue = z
  .strictObject({ marks: z.number().finite().nullable(), absent: z.boolean() })
  .refine((v) => v.absent !== (v.marks !== null), 'A mark is marks or absent.')

/** The exam cell's changes to a locked paper: each row over the mark it was made on (null: the student had none). */
export const moderateBody = z.strictObject({
  reason,
  rows: z
    .array(
      z.strictObject({
        studentId: z.uuid(),
        marks: z.number().finite().nullable(),
        absent: z.boolean(),
        expected: markValue.nullable(),
      }),
    )
    .min(1, 'Change at least one mark.')
    .max(MAX_MARK_ROWS),
})

export const sendBackBody = z.strictObject({
  reason: z.string().trim().min(1).max(MAX_MODERATION_REASON).optional(),
})

export const approveAllBody = z
  .strictObject({ paperIds: z.array(z.uuid()).min(1, 'Choose at least one paper.').max(MAX_APPROVE_ALL) })
  .refine((b) => new Set(b.paperIds).size === b.paperIds.length, 'A paper is named twice.')

export const bySection = z.strictObject({ sectionId: z.uuid() })
export const byExamAndStudent = z.strictObject({ examId: z.uuid(), studentId: z.uuid() })

/** The class teacher's notes for a card: a remark, and co-scholastic grades (each area once). */
export const reportCardNoteBody = z
  .strictObject({
    remark: z.string().trim().max(MAX_REPORT_REMARK).optional(),
    coScholastic: z
      .array(
        z.strictObject({
          area: z.string().trim().min(1).max(MAX_CO_SCHOLASTIC_AREA_NAME),
          grade: z.enum(CO_SCHOLASTIC_GRADES),
        }),
      )
      .max(MAX_CO_SCHOLASTIC_AREAS)
      .optional(),
  })
  .refine((b) => b.remark !== undefined || b.coScholastic !== undefined, 'Nothing to save.')
  .refine(
    (b) => !b.coScholastic || new Set(b.coScholastic.map((x) => x.area.toLowerCase())).size === b.coScholastic.length,
    'An area is graded twice.',
  )

export const reissueBody = z
  .strictObject({ studentIds: z.array(z.uuid()).min(1).max(MAX_REISSUE_STUDENTS), reason })
  .refine((b) => new Set(b.studentIds).size === b.studentIds.length, 'A student is named twice.')
