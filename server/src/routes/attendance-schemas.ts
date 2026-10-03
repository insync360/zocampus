// zod schemas for the attendance API (Prompt 13), mirroring shared/attendance.ts. Request validation only: responses
// are built by the repositories in src/attendance.
import { z } from 'zod'
import { CORRECTION_REASON_MAX, MARK_STATUSES, MAX_PERIOD, MAX_REGISTER_STUDENTS } from '@shared/attendance'
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '@shared/people'
import { isoDate } from './people-schemas'

/** The longest range one history request covers (an academic year and a little). */
export const MAX_HISTORY_DAYS = 400

const period = z.coerce.number().int().min(1).max(MAX_PERIOD)

const mark = z.strictObject({ studentId: z.uuid(), status: z.enum(MARK_STATUSES) })
const marks = z.array(mark).min(1).max(MAX_REGISTER_STUDENTS)

export const openRegisterQuery = z.object({
  sectionId: z.uuid(),
  date: isoDate,
  /** Omitted: the morning register. */
  period: period.optional(),
})

export const submitRegisterBody = z.strictObject({
  sectionId: z.uuid(),
  date: isoDate,
  period: z.number().int().min(1).max(MAX_PERIOD).nullable(),
  marks,
})

export const correctRegisterBody = z.strictObject({
  reason: z.string().trim().min(1).max(CORRECTION_REASON_MAX),
  marks,
})

const daysBetween = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000

export const registerListQuery = z
  .object({
    from: isoDate,
    to: isoDate.optional(),
    sectionId: z.uuid().optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  })
  .transform((q) => ({ ...q, to: q.to ?? q.from }))
  .refine((q) => q.to >= q.from, { message: 'to must not be before from', path: ['to'] })
  .refine((q) => daysBetween(q.from, q.to) <= MAX_HISTORY_DAYS, {
    message: `at most ${MAX_HISTORY_DAYS} days at a time`,
    path: ['to'],
  })

export const byRegisterId = z.object({ id: z.uuid() })
