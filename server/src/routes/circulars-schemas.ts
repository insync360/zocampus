// zod schemas for the circulars, templates and calendar routes (Prompt 22). They mirror shared/circulars.ts (shared/
// has no zod). Strict objects: an unknown property is refused, never silently dropped.
import { z } from 'zod'
import { DRAFT_LANGUAGES, DRAFT_TONES, MAX_DRAFT_PROMPT, MIN_DRAFT_PROMPT } from '@shared/circular-draft'
import {
  CALENDAR_EVENT_TYPES,
  CIRCULAR_ATTACHMENT_TYPES,
  CIRCULAR_CHANNELS,
  indianMobile,
  isCalendarAudience,
  MAX_ATTACHMENT_BYTES,
  MAX_CIRCULAR_BODY,
  MAX_CIRCULAR_TITLE,
  MAX_CUSTOM_PHONES,
} from '@shared/circulars'

const name = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{1,10}$/, 'Not a class or section name.')

const phone = z
  .string()
  .max(20)
  .transform((raw, ctx) => {
    const e164 = indianMobile(raw)
    if (!e164) {
      ctx.addIssue({ code: 'custom', message: 'Not an Indian mobile number.' })
      return z.NEVER
    }
    return e164
  })

export const audience = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all_parents') }),
  z.strictObject({ kind: z.literal('all_staff') }),
  z.strictObject({ kind: z.literal('class'), className: name }),
  z.strictObject({ kind: z.literal('section'), className: name, sectionName: name }),
  z.strictObject({
    kind: z.literal('class_range'),
    from: z.string().regex(/^\d{1,2}$/),
    to: z.string().regex(/^\d{1,2}$/),
  }),
  z.strictObject({ kind: z.literal('route'), routeId: z.string().min(1).max(60) }),
  z.strictObject({ kind: z.literal('custom'), phones: z.array(phone).min(1).max(MAX_CUSTOM_PHONES) }),
])

const channels = z
  .array(z.enum(CIRCULAR_CHANNELS))
  .min(1)
  .max(3)
  .refine((list) => list.includes('push'), 'Push always goes.')

const fileName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((n) => ![...n].some((ch) => ch === '/' || ch === '\\' || ch.charCodeAt(0) < 0x20), 'Not a file name.')

/** POST /circulars/draft. */
export const draftBody = z.strictObject({
  prompt: z.string().trim().min(MIN_DRAFT_PROMPT).max(MAX_DRAFT_PROMPT),
  tone: z.enum(DRAFT_TONES).optional(),
  language: z.enum(DRAFT_LANGUAGES).optional(),
  audience: z.string().trim().max(80).optional(),
  current: z
    .strictObject({ title: z.string().max(MAX_CIRCULAR_TITLE), body: z.string().max(MAX_CIRCULAR_BODY) })
    .optional(),
})

export const attachmentRequest = z.strictObject({
  fileName,
  contentType: z.enum(CIRCULAR_ATTACHMENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
})

const templateVars = z
  .record(z.string().regex(/^\w{1,40}$/), z.string().max(200))
  .refine((v) => Object.keys(v).length <= 10, 'Too many template values.')

export const createCircularBody = z.strictObject({
  title: z.string().trim().min(1, 'Add a title.').max(MAX_CIRCULAR_TITLE),
  body: z.string().trim().min(1, 'Write the message.').max(MAX_CIRCULAR_BODY),
  audience,
  channels,
  attachment: attachmentRequest.extend({ uploadId: z.uuid() }).strict().optional(),
  templateId: z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/)
    .optional(),
  templateVars: templateVars.optional(),
  scheduledFor: z.iso.datetime({ offset: true }).optional(),
})

export const estimateBody = z.strictObject({
  title: z.string().max(MAX_CIRCULAR_TITLE).optional(),
  audience,
  channels,
})

export const byId = z.strictObject({ id: z.uuid() })

export const listQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(500).default(200),
})

export const templateKey = z.strictObject({ key: z.string().regex(/^[a-z0-9-]{1,40}$/) })

const body = z.string().max(2000)
export const templateBody = z.strictObject({
  title: z.string().trim().min(1, 'Add a title.').max(120),
  // Telugu is optional: a client from before Telugu (Dec 2026) sends en, hi and kn only, and the saved Telugu is kept.
  bodies: z.strictObject({ en: body, hi: body, kn: body, te: body.optional() }),
})

const isoDate = z.iso.date()

export const calendarQuery = z
  .strictObject({ from: isoDate, to: isoDate })
  .refine((q) => q.from <= q.to, 'from must not be after to.')
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 400 * 86_400_000, 'At most 400 days at a time.')

export const calendarEventBody = z
  .strictObject({
    title: z.string().trim().min(1, 'Add a title.').max(100),
    type: z.enum(CALENDAR_EVENT_TYPES),
    date: isoDate,
    endDate: isoDate.optional(),
    audience: z.string().max(60).refine(isCalendarAudience, 'Choose who it is for.'),
    notify: z.boolean(),
  })
  .refine((e) => !e.endDate || e.endDate >= e.date, 'The end date is before the start date.')
  .refine((e) => !e.endDate || Date.parse(e.endDate) - Date.parse(e.date) <= 60 * 86_400_000, 'At most 60 days.')
