// zod schemas for the privacy routes (Prompt 35). They mirror shared/privacy.ts (shared/ has no zod). Strict objects:
// an unknown property is refused, never silently dropped.
import { z } from 'zod'
import {
  CONSENT_PURPOSES,
  PAPER_FORM_MAX_BYTES,
  PAPER_FORM_TYPES,
  REQUEST_KINDS,
  REQUEST_TEXT_MAX,
  RESPONSE_TARGET_RANGE,
  RETENTION_MONTHS_RANGE,
} from '@shared/privacy'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Not a date (YYYY-MM-DD).')

export const byId = z.strictObject({ id: z.uuid() })

const answer = z.strictObject({
  purpose: z.enum(CONSENT_PURPOSES),
  studentId: z.uuid().optional(),
  granted: z.boolean(),
})

export const consentAnswersBody = z.strictObject({
  noticeVersion: z.string().min(1).max(40),
  language: z.string().regex(/^[a-z]{2}$/),
  answers: z.array(answer).min(1).max(100),
})

const formFile = {
  fileName: z.string().trim().min(1).max(200),
  contentType: z.enum(PAPER_FORM_TYPES),
  sizeBytes: z.number().int().min(1).max(PAPER_FORM_MAX_BYTES),
}

export const paperFormBody = z.strictObject(formFile)

export const paperConsentBody = z.strictObject({
  guardianId: z.uuid(),
  signedOn: isoDate,
  answers: z.array(answer).min(1).max(100),
  form: z.strictObject({ uploadId: z.uuid(), ...formFile }),
})

const details = z.string().trim().max(REQUEST_TEXT_MAX)

export const raiseRequestBody = z.strictObject({
  kind: z.enum(REQUEST_KINDS),
  studentId: z.uuid().optional(),
  details: details.optional(),
})

export const schoolRaiseRequestBody = z.strictObject({
  guardianId: z.uuid(),
  kind: z.enum(REQUEST_KINDS),
  studentId: z.uuid().optional(),
  details: details.optional(),
})

export const decideRequestBody = z.strictObject({
  status: z.enum(['in_progress', 'completed', 'rejected']),
  response: z.string().trim().max(REQUEST_TEXT_MAX).optional(),
})

export const exportLinkBody = z.strictObject({ part: z.number().int().min(0).max(999).optional() })

export const requestListQuery = z.strictObject({ status: z.enum(['open', 'closed']).optional() })

export const consentListQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'waiting', 'refused']).optional(),
  // 'true': students who have left too (to log a request about one, or export their file).
  includeLeft: z.enum(['true']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
})

export const erasureRunBody = z.strictObject({ confirm: z.string().trim().min(1).max(60) })

const phone = z.string().regex(/^\+[1-9][0-9]{7,14}$/, 'Enter the phone with its country code, like +919876543210.')

export const privacySettingsBody = z.strictObject({
  officer: z
    .strictObject({
      name: z.string().trim().min(1, 'Enter the officer’s name.').max(120),
      email: z
        .string()
        .trim()
        .toLowerCase()
        .max(254)
        .regex(/^[^@\s]+@[^@\s]+$/, 'Not an email address.')
        .nullable(),
      phone: phone.nullable(),
    })
    .refine((o) => o.email !== null || o.phone !== null, {
      message: 'Give parents a way to reach the officer: an email or a phone.',
      path: ['email'],
    })
    .nullable(),
  responseTargetDays: z.number().int().min(RESPONSE_TARGET_RANGE.min).max(RESPONSE_TARGET_RANGE.max),
})

/** `months` is what the confirmer saw: a period changed in between is not the one being confirmed. */
export const retentionConfirmBody = z.strictObject({
  category: z.string().max(40),
  months: z.number().int().min(RETENTION_MONTHS_RANGE.min).max(RETENTION_MONTHS_RANGE.max),
})

export const retentionBody = z.strictObject({
  rules: z
    .array(
      z.strictObject({
        category: z.string().max(40),
        months: z.number().int().min(RETENTION_MONTHS_RANGE.min).max(RETENTION_MONTHS_RANGE.max).nullable(),
        note: z.string().trim().max(500).nullable().optional(),
      }),
    )
    .min(1)
    .max(10),
})

export const schoolExportBody = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('school') }),
  z.strictObject({ scope: z.literal('student'), studentId: z.uuid() }),
])
