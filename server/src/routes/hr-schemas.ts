// zod schemas for Prompt 28's HR API, mirroring shared/hr.ts. Request validation only: responses are built by the
// repositories in src/hr.
import { z } from 'zod'
import {
  CLAIM_DESCRIPTION_MAX,
  CLAIM_MAX_PAISE,
  CLAIM_NOTE_MAX,
  CLAIM_RECEIPT_MAX_BYTES,
  CLAIM_RECEIPT_NAME_MAX,
  CLAIM_RECEIPT_TYPES,
  CLAIM_REFERENCE_MAX,
  CLAIM_STATUSES,
  CLAIM_TYPES,
  HOLIDAY_KINDS,
  HOLIDAY_NAME_MAX,
  LEAVE_ADJUSTMENT_MAX_HALF_DAYS,
  LEAVE_ADJUSTMENT_REASON_MAX,
  LEAVE_DECISION_NOTE_MAX,
  LEAVE_TYPE_CODE,
  PAYROLL_MONTH,
  STAFF_LEAVE_REASON_MAX,
  STAFF_LEAVE_STATUSES,
} from '@shared/hr'
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '@shared/people'
import { isoDate } from './people-schemas'

const page = z.coerce.number().int().min(1).max(100_000).default(1)
const limit = z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT)
const month = z.string().regex(PAYROLL_MONTH, 'must be YYYY-MM')
const typeCode = z.string().regex(LEAVE_TYPE_CODE, 'must be a leave type code')
const daysBetween = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000

export const byId = z.object({ id: z.uuid() })

// ── Leave ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const applyLeaveBody = z.strictObject({
  typeCode,
  from: isoDate,
  to: isoDate,
  halfDay: z.boolean().optional(),
  reason: z.string().trim().min(1).max(STAFF_LEAVE_REASON_MAX),
})

export const decideLeaveBody = z.strictObject({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(LEAVE_DECISION_NOTE_MAX).nullable().optional(),
})

export const cancelLeaveBody = z.strictObject({
  reason: z.string().trim().max(LEAVE_DECISION_NOTE_MAX).nullable().optional(),
})

export const leaveListQuery = z
  .object({
    status: z.enum(STAFF_LEAVE_STATUSES).optional(),
    staffId: z.uuid().optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    page,
    limit,
  })
  .refine((q) => !q.from || !q.to || q.to >= q.from, { message: 'to must not be before from', path: ['to'] })

/** Who is away: at most two months at a time. */
export const awayQuery = z
  .object({ from: isoDate, to: isoDate.optional() })
  .transform((q) => ({ ...q, to: q.to ?? q.from }))
  .refine((q) => q.to >= q.from, { message: 'to must not be before from', path: ['to'] })
  .refine((q) => daysBetween(q.from, q.to) <= 62, { message: 'at most 62 days at a time', path: ['to'] })

export const monthQuery = z.object({ month })

export const adjustmentBody = z.strictObject({
  staffId: z.uuid(),
  typeCode,
  halfDays: z
    .number()
    .int()
    .min(-LEAVE_ADJUSTMENT_MAX_HALF_DAYS)
    .max(LEAVE_ADJUSTMENT_MAX_HALF_DAYS)
    .refine((n) => n !== 0, 'must not be zero'),
  reason: z.string().trim().min(1).max(LEAVE_ADJUSTMENT_REASON_MAX),
})

// ── Holidays ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const holidayBody = z.strictObject({
  date: isoDate,
  endDate: isoDate.nullable().optional(),
  name: z.string().trim().min(1).max(HOLIDAY_NAME_MAX),
  kind: z.enum(HOLIDAY_KINDS),
})

// ── Claims ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const receiptFile = {
  // A plain name: no path, no control characters. The stored name is cleaned again (safeFileName).
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(CLAIM_RECEIPT_NAME_MAX)
    .refine((v) => !/[\\/]/.test(v) && ![...v].some((ch) => ch.charCodeAt(0) < 0x20), 'must be a file name'),
  contentType: z.enum(CLAIM_RECEIPT_TYPES),
  sizeBytes: z.number().int().min(1).max(CLAIM_RECEIPT_MAX_BYTES),
}

export const receiptUploadBody = z.strictObject(receiptFile)

export const submitClaimBody = z.strictObject({
  type: z.enum(CLAIM_TYPES),
  amountPaise: z.number().int().min(1).max(CLAIM_MAX_PAISE),
  expenseDate: isoDate,
  description: z.string().trim().min(1).max(CLAIM_DESCRIPTION_MAX),
  receipt: z
    .strictObject({ uploadId: z.uuid(), ...receiptFile })
    .nullable()
    .optional(),
})

export const decideClaimBody = z.strictObject({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(CLAIM_NOTE_MAX).nullable().optional(),
})

export const claimPayoutBody = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('payroll'), payrollMonth: month }),
  z.strictObject({
    method: z.literal('separate'),
    paidOn: isoDate.optional(),
    reference: z.string().trim().max(CLAIM_REFERENCE_MAX).nullable().optional(),
  }),
])

export const claimListQuery = z.object({
  status: z.enum(CLAIM_STATUSES).optional(),
  staffId: z.uuid().optional(),
  payrollMonth: month.optional(),
  page,
  limit,
})
