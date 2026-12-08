// Request schemas for /v1/admissions that are the server's own (query strings and path params). The bodies are the
// shared ones in shared/admissions-field.ts, so the app can check an outbox item with the same rules.
import { z } from 'zod'
import { ENQUIRY_STAGES, isAdmissionYear, LEADS_PAGE_MAX, PIN_CODE } from '@shared/admissions-field'

export const byId = z.object({ id: z.uuid() })

/** ?mine=1, ?unassigned=1 (or true). */
const flag = z.enum(['1', 'true', '0', 'false']).transform((v) => v === '1' || v === 'true')

/** GET /v1/admissions/leads */
export const leadListQuery = z.object({
  mine: flag.optional(),
  stage: z.enum(ENQUIRY_STAGES).optional(),
  ownerId: z.uuid().optional(),
  unassigned: flag.optional(),
  area: z.string().trim().min(1).max(80).optional(),
  pin: z.string().regex(PIN_CODE).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  year: z.string().refine(isAdmissionYear, 'must be an academic year like 2027-28').optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(LEADS_PAGE_MAX).optional(),
})

/** GET /v1/admissions/visits: a day (IST, default today) and one person (default everyone, or yourself). */
export const visitListQuery = z.object({
  personId: z.uuid().optional(),
  date: z.iso.date().optional(),
})

/** The longest scoreboard range, in days. */
export const SCOREBOARD_MAX_DAYS = 366

/** GET /v1/admissions/scoreboard: an IST date range, inclusive, at most SCOREBOARD_MAX_DAYS long. */
export const scoreboardQuery = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((q) => q.from <= q.to, { message: 'from must not be after to', path: ['to'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < SCOREBOARD_MAX_DAYS, {
    message: `at most ${SCOREBOARD_MAX_DAYS} days`,
    path: ['to'],
  })
