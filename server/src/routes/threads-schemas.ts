// zod schemas for the messages, queries and PTM routes (Prompt 23). They mirror shared/threads.ts (shared/ has no zod).
// Strict objects: an unknown property is refused, never silently dropped.
import { z } from 'zod'
import {
  ptmSlotTimes,
  MAX_MESSAGE_LENGTH,
  PTM_SLOT_MINUTES,
  QUERY_CATEGORIES,
  QUERY_STATUSES,
  TIME_PATTERN,
} from '@shared/threads'

/** A message or query text: trimmed, not empty, at most MAX_MESSAGE_LENGTH characters. */
const text = z.string().trim().min(1, 'Write a message.').max(MAX_MESSAGE_LENGTH)

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Not a date (YYYY-MM-DD).')
const clockTime = z.string().regex(TIME_PATTERN, 'Not a time (HH:MM).')

export const byId = z.strictObject({ id: z.uuid() })
export const byEventId = z.strictObject({ eventId: z.uuid() })

export const newThreadMessageBody = z.strictObject({ studentId: z.uuid(), staffId: z.uuid(), text })
export const threadMessageBody = z.strictObject({ text })

export const raiseQueryBody = z.strictObject({
  studentId: z.uuid(),
  category: z.enum(QUERY_CATEGORIES),
  // The parent's form asks for at least 10 characters.
  text: text.refine((t) => t.length >= 10, 'Describe the query in at least 10 characters.'),
})
export const queryReplyBody = z.strictObject({ text })
export const queryUpdateBody = z
  .strictObject({ status: z.enum(QUERY_STATUSES).optional(), assigneeStaffId: z.uuid().nullable().optional() })
  .refine((b) => b.status !== undefined || b.assigneeStaffId !== undefined, 'Change the status or the assignee.')

export const createPtmBody = z
  .strictObject({
    date: isoDate,
    start: clockTime,
    end: clockTime,
    slotMinutes: z.union(
      PTM_SLOT_MINUTES.map((m) => z.literal(m)) as [z.ZodLiteral<10>, z.ZodLiteral<15>, z.ZodLiteral<20>],
    ),
    teacherIds: z.array(z.uuid()).min(1).max(200),
    sectionIds: z.array(z.uuid()).min(1).max(200),
  })
  // Room for at least one whole slot (the database's CHECK too; times are one day's, so no wrap past midnight).
  .refine((b) => ptmSlotTimes(b.start, b.end, b.slotMinutes).length > 0, {
    message: 'The end time must leave room for at least one slot.',
    path: ['end'],
  })

/** POST /ptm/:eventId/invites: `resend` sends them again once they went (otherwise 409). */
export const ptmInvitesBody = z.strictObject({ resend: z.boolean().optional() })

export const bookPtmBody = z.strictObject({ studentId: z.uuid(), staffId: z.uuid(), time: clockTime })
