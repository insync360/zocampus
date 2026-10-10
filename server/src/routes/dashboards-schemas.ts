// zod schemas for Prompt 27's dashboards and reports API, mirroring shared/dashboards.ts. Request validation only.
import { z } from 'zod'
import { ATTENDANCE_THRESHOLD, ATTENDANCE_THRESHOLDS, REPORT_EXPORTS } from '@shared/dashboards'

const threshold = z.coerce
  .number()
  .int()
  .refine((v) => (ATTENDANCE_THRESHOLDS as readonly number[]).includes(v), 'not a level the report offers')
/** A class name as the school wrote it ("7", "LKG"). */
const className = z.string().trim().min(1).max(20)

export const belowThresholdQuery = z.object({
  threshold: threshold.default(ATTENDANCE_THRESHOLD),
  sectionId: z.uuid().optional(),
})

export const dataGapsQuery = z.object({ className: className.optional() })

export const reportExportBody = z.strictObject({
  report: z.enum(REPORT_EXPORTS),
  className: className.optional(),
  status: z.enum(['marked', 'unmarked']).optional(),
  threshold: z
    .number()
    .int()
    .refine((v) => (ATTENDANCE_THRESHOLDS as readonly number[]).includes(v), 'not a level the report offers')
    .optional(),
  sectionId: z.uuid().optional(),
  behind: z.boolean().optional(),
})
