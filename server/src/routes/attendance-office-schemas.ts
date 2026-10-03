// zod schemas for Prompt 14's attendance API, mirroring shared/attendance-office.ts. Request validation only:
// responses are built by the repositories in src/attendance.
import { z } from 'zod'
import {
  LEAVE_NOTE_MAX,
  LEAVE_REASON_MAX,
  LEAVE_STATUSES,
  MAX_HEADCOUNT,
  STAFF_DAY_STATUSES,
  STAFF_REASON_MAX,
} from '@shared/attendance-office'
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '@shared/people'
import { MAX_HISTORY_DAYS } from './attendance-schemas'
import { isoDate } from './people-schemas'

const daysBetween = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000

const page = z.coerce.number().int().min(1).max(100_000).default(1)
const limit = z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT)

/** from–to (to defaults to from), at most `maxDays` apart. */
function dateRange(maxDays: number) {
  return z
    .object({ from: isoDate, to: isoDate.optional() })
    .transform((q) => ({ ...q, to: q.to ?? q.from }))
    .refine((q) => q.to >= q.from, { message: 'to must not be before from', path: ['to'] })
    .refine((q) => daysBetween(q.from, q.to) <= maxDays, { message: `at most ${maxDays} days at a time`, path: ['to'] })
}

const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be YYYY-MM')

/** "08:21": a time of day, 24-hour. */
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:mm')

export const byId = z.object({ id: z.uuid() })
export const dateQuery = z.object({ date: isoDate })
export const monthQuery = z.object({ month })
export const studentDaysQuery = dateRange(MAX_HISTORY_DAYS)

export const correctionsQuery = z
  .object({ from: isoDate, to: isoDate.optional(), sectionId: z.uuid().optional(), page, limit })
  .transform((q) => ({ ...q, to: q.to ?? q.from }))
  .refine((q) => q.to >= q.from, { message: 'to must not be before from', path: ['to'] })
  .refine((q) => daysBetween(q.from, q.to) <= MAX_HISTORY_DAYS, {
    message: `at most ${MAX_HISTORY_DAYS} days at a time`,
    path: ['to'],
  })

export const headcountBody = z.strictObject({
  sectionId: z.uuid(),
  date: isoDate,
  present: z.number().int().min(0).max(MAX_HEADCOUNT),
  total: z.number().int().min(1).max(MAX_HEADCOUNT),
})

export const leaveListQuery = z.object({
  studentId: z.uuid().optional(),
  status: z.enum(LEAVE_STATUSES).optional(),
  page,
  limit,
})

export const applyLeaveBody = z.strictObject({
  studentId: z.uuid(),
  from: isoDate,
  to: isoDate,
  reason: z.string().trim().min(1).max(LEAVE_REASON_MAX),
  note: z.string().trim().max(LEAVE_NOTE_MAX).nullable().optional(),
})

export const decideLeaveBody = z.strictObject({ decision: z.enum(['approved', 'declined']) })

/** The whole staff: at most two months at a time; one person: up to the history limit. */
export const staffDaysQuery = z
  .object({ from: isoDate, to: isoDate.optional(), staffId: z.uuid().optional() })
  .transform((q) => ({ ...q, to: q.to ?? q.from }))
  .refine((q) => q.to >= q.from, { message: 'to must not be before from', path: ['to'] })
  .refine((q) => daysBetween(q.from, q.to) <= (q.staffId ? MAX_HISTORY_DAYS : 62), {
    message: 'too many days at a time',
    path: ['to'],
  })

export const myStaffDaysQuery = dateRange(MAX_HISTORY_DAYS)

export const checkInBody = z.strictObject({ date: isoDate })

export const staffDayParams = z.object({ staffId: z.uuid(), date: isoDate })

export const staffDayBody = z.strictObject({
  status: z.enum(STAFF_DAY_STATUSES),
  checkIn: clockTime.nullable().optional(),
  checkOut: clockTime.nullable().optional(),
  reason: z.string().trim().min(1).max(STAFF_REASON_MAX),
})
