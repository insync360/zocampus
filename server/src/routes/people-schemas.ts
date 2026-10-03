// zod schemas for the People API (Prompt 9), mirroring shared/people.ts. Request validation only: responses are built
// by the repositories in src/people.
import { z } from 'zod'
import {
  DEFAULT_PAGE_LIMIT,
  DOCUMENT_CONTENT_TYPES,
  EMPLOYMENT_TYPES,
  GUARDIAN_LANGUAGES,
  GUARDIAN_RELATIONS,
  MAX_DOCUMENT_BYTES,
  MAX_PAGE_LIMIT,
  NOTE_CATEGORIES,
  NOTE_KINDS,
  STAFF_SORTS,
  STAFF_STATUSES,
  STAFF_TYPES,
  STUDENT_GENDERS,
  STUDENT_SORTS,
  STUDENT_STATUSES,
  toE164,
} from '@shared/people'

/** An Indian bank branch code: 4 letters, a 0, 6 letters or digits. */
const IFSC = /\b[A-Z]{4}0[A-Z0-9]{6}\b/g

export const byId = z.object({ id: z.uuid() })
export const byDocument = z.object({ id: z.uuid(), docId: z.uuid() })

/** A real calendar date, YYYY-MM-DD. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine((v) => {
    const parsed = new Date(`${v}T00:00:00Z`)
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(v)
  }, 'must be a real date')

const text = (max: number) => z.string().trim().min(1).max(max)
const optionalText = (max: number) => z.string().trim().max(max).optional()
const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v === '' ? null : v))

/** Any common Indian mobile format → E.164. */
export const phone = z
  .string()
  .max(30)
  .transform((v, ctx) => {
    const e164 = toE164(v)
    if (!e164) {
      ctx.addIssue({ code: 'custom', message: 'must be a mobile number' })
      return z.NEVER
    }
    return e164
  })
const email = z
  .string()
  .trim()
  .max(200)
  .regex(/^[^@\s]+@[^@\s]+$/, 'must be an email address')
const page = z.coerce.number().int().min(1).max(100_000).default(1)
const limit = z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT)
const order = z.enum(['asc', 'desc']).default('asc')

// ── Students ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const studentListQuery = z.object({
  q: z.string().max(100).optional(),
  sectionId: z.uuid().optional(),
  className: z.string().max(20).optional(),
  status: z.enum([...STUDENT_STATUSES, 'all']).default('active'),
  sort: z.enum(STUDENT_SORTS).default('class'),
  order,
  page,
  limit,
})

/** 12 digits (spaces allowed), or empty for none. */
const apaar = z
  .string()
  .transform((v) => v.replace(/\s/g, ''))
  .pipe(z.string().regex(/^(\d{12})?$/, 'must be 12 digits'))

const guardianBody = z.strictObject({
  name: text(120),
  relation: z.enum(GUARDIAN_RELATIONS),
  phone,
  email: z.union([email, z.literal('').transform(() => undefined)]).optional(),
  language: z.enum(GUARDIAN_LANGUAGES).default('en'),
  hasWhatsapp: z.boolean().default(false),
})

const admissionOrEmployeeId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9/-]{1,40}$/, 'letters, digits, / and - only')

export const newStudentBody = z.strictObject({
  admissionNo: admissionOrEmployeeId.optional(),
  firstName: text(80),
  lastName: optionalText(80),
  dob: isoDate,
  gender: z.enum(STUDENT_GENDERS),
  house: optionalText(40),
  apaarId: apaar.optional(),
  sectionId: z.uuid(),
  rollNo: z.number().int().min(1).max(999).optional(),
  guardians: z.array(guardianBody).min(1).max(4),
})

export const studentPatch = z.strictObject({
  firstName: text(80).optional(),
  lastName: nullableText(80).optional(),
  dob: isoDate.optional(),
  gender: z.enum(STUDENT_GENDERS).optional(),
  house: nullableText(40).optional(),
  apaarId: apaar
    .nullable()
    .transform((v) => v || null)
    .optional(),
  status: z.enum(STUDENT_STATUSES).optional(),
  rollNo: z.number().int().min(1).max(999).optional(),
})

export const enrolmentBody = z.strictObject({
  sectionId: z.uuid(),
  rollNo: z.number().int().min(1).max(999).optional(),
})

export const guardianPatch = z.strictObject({
  name: text(120).optional(),
  phone: phone.optional(),
  email: z.union([email, z.literal('').transform(() => null), z.null()]).optional(),
  language: z.enum(GUARDIAN_LANGUAGES).optional(),
  hasWhatsapp: z.boolean().optional(),
  relation: z.enum(GUARDIAN_RELATIONS).optional(),
})

// ── The student file ─────────────────────────────────────────────────────────────────────────────────────────────────

export const newNoteBody = z.strictObject({
  kind: z.enum(NOTE_KINDS),
  category: z.enum(NOTE_CATEGORIES),
  text: text(2000),
  date: isoDate.optional(),
})

const measurement = z.strictObject({
  term: text(20),
  heightCm: z.number().min(30).max(250).nullable(),
  weightKg: z.number().min(5).max(250).nullable(),
})

export const healthBody = z.strictObject({
  bloodGroup: z.string().trim().max(20).optional(),
  allergies: z.string().trim().max(500).optional(),
  measurements: z.array(measurement).max(6).optional(),
  emergencyContact: z
    .strictObject({
      name: z.string().trim().max(120),
      relation: z.string().trim().max(60),
      // Left out: the stored number stays. null or '': cleared.
      phone: z.union([phone, z.literal('').transform(() => null), z.null()]).optional(),
    })
    .optional(),
})

export const documentBody = z.strictObject({
  docType: text(80),
  fileName: text(200),
  contentType: z.enum(DOCUMENT_CONTENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
  // Only ever a masked number: fewer than 8 digits in all, whatever separates them (Aadhaar, account and phone numbers
  // are longer). A bank's IFSC ("HDFC0001234") is public, not a personal number, so it doesn't count:
  // "A/c XXXXXX4410 · HDFC0001234" is fine, "1234-5678-9012" isn't, and so are two IFSC-shaped codes (12 digits hidden).
  maskedValue: z
    .string()
    .trim()
    .max(60)
    .refine(
      (v) => (v.match(IFSC)?.length ?? 0) <= 1 && v.replace(IFSC, '').replace(/\D/g, '').length < 8,
      'must be masked (no full numbers)',
    )
    .optional(),
})

/** The upload's description again, plus the ticket's upload id. */
export const documentCompleteBody = documentBody.extend({ uploadId: z.uuid().transform((id) => id.toLowerCase()) })

// ── Staff ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const staffListQuery = z.object({
  q: z.string().max(100).optional(),
  department: z.string().max(80).optional(),
  staffType: z.enum(STAFF_TYPES).optional(),
  status: z.enum([...STAFF_STATUSES, 'all']).optional(),
  sort: z.enum(STAFF_SORTS).default('name'),
  order,
  page,
  limit,
})

const pay = z.number().int().min(0).max(10_000_000_000)

export const newStaffBody = z.strictObject({
  employeeId: admissionOrEmployeeId.optional(),
  name: text(120),
  staffType: z.enum(STAFF_TYPES),
  department: optionalText(80),
  designation: optionalText(80),
  phone: phone.optional(),
  email: email.optional(),
  qualification: optionalText(200),
  joiningDate: isoDate,
  employmentType: z.enum(EMPLOYMENT_TYPES).default('permanent'),
  reportingToId: z.uuid().optional(),
  basicPayPaise: pay.optional(),
})

export const staffPatch = z.strictObject({
  name: text(120).optional(),
  department: nullableText(80).optional(),
  designation: nullableText(80).optional(),
  phone: phone.nullable().optional(),
  email: email.nullable().optional(),
  qualification: nullableText(200).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  status: z.enum(STAFF_STATUSES).optional(),
  lastWorkingDay: isoDate.nullable().optional(),
  reportingToId: z.uuid().nullable().optional(),
  basicPayPaise: pay.nullable().optional(),
})
