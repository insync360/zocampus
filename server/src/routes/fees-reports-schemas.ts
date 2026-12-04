// zod schemas for Prompt 20's fees API (defaulters, reminders, reports, exports), mirroring shared/fee-reports.ts.
// Request validation only: responses are built by the queries in src/fees.
import { z } from 'zod'
import { MAX_AMOUNT_PAISE } from '@shared/fee-ledger'
import { AGEING_BUCKETS, EXPORT_KINDS, REMINDER_SEND_CHANNELS, REPORT_LIMITS } from '@shared/fee-reports'
import { isoDate } from './people-schemas'

const days = z.coerce.number().int().min(1).max(3_650)
const paise = z.coerce.number().int().min(0).max(MAX_AMOUNT_PAISE)

export const defaultersQuery = z.object({
  sectionId: z.uuid().optional(),
  classId: z.uuid().optional(),
  minDays: days.optional(),
  minDuePaise: paise.optional(),
  bucket: z.enum(AGEING_BUCKETS).optional(),
  // The place in the list (the list is worked out from the ledger each time, so it has no key to page on).
  cursor: z
    .string()
    .regex(/^\d{1,7}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(REPORT_LIMITS.defaultersMax).default(REPORT_LIMITS.defaultersPage),
})

export const reminderBody = z
  .strictObject({
    studentIds: z.array(z.uuid()).min(1).max(REPORT_LIMITS.reminderStudents),
    // The console's Defaulters tab (paid channels where the school has them on)...
    paid: z.boolean().optional(),
    // ...or the channel picked (the principal's Money). Never both: one request says one thing.
    channel: z.enum(REMINDER_SEND_CHANNELS).optional(),
  })
  .refine((b) => b.paid === undefined || b.channel === undefined, {
    message: 'Send either a channel or paid, not both.',
    path: ['channel'],
  })

export const rangeQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() })

export const exportBody = z.strictObject({
  kind: z.enum(EXPORT_KINDS),
  from: isoDate.optional(),
  to: isoDate.optional(),
  sectionId: z.uuid().optional(),
  minDays: z.number().int().min(1).max(3_650).optional(),
  minDuePaise: z.number().int().min(0).max(MAX_AMOUNT_PAISE).optional(),
})
