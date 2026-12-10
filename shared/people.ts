// People (Prompt 9; PRD CORE-2, CORE-3): the API's contract for students, guardians, enrolments and staff, shared by
// the app (src/data/people) and the server (server/src/routes/students.ts, staff.ts). Pure TypeScript: the server
// validates requests with zod schemas that mirror these shapes.
//
// Field rules (shared/permissions.ts FIELD_KEYS) remove properties from responses: a property marked "field rule" below
// is absent (not null) when the signed-in role may not see it.
import type { ISODate } from './types/common'

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type SortOrder = 'asc' | 'desc'

/** One page of a list, sorted and filtered on the server. Pages count from 1. */
export interface Page<T> {
  items: T[]
  total: number
  page: number
  limit: number
}

export const DEFAULT_PAGE_LIMIT = 50
/** The largest page a list returns; loaders that need a whole list page through it. */
export const MAX_PAGE_LIMIT = 500

export const STUDENT_SORTS = ['name', 'admissionNo', 'class', 'rollNo', 'createdAt'] as const
export type StudentSort = (typeof STUDENT_SORTS)[number]

export const STAFF_SORTS = ['name', 'employeeId', 'department', 'joiningDate', 'createdAt'] as const
export type StaffSort = (typeof STAFF_SORTS)[number]

// ── Sections ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SectionRef {
  id: string
  /** "10" */
  className: string
  /** "A" */
  sectionName: string
  /** "10-A" */
  label: string
}

/** GET /v1/sections: this academic year's sections in the caller's scope. */
export interface ApiSection extends SectionRef {
  academicYearId: string
  room: string | null
  classTeacherId: string | null
  /** The class's place in the school's order (sorting). */
  classSortOrder: number
}

// ── Students and guardians ───────────────────────────────────────────────────────────────────────────────────────────

export const STUDENT_GENDERS = ['M', 'F', 'O'] as const
export type StudentGender = (typeof STUDENT_GENDERS)[number]

export const STUDENT_STATUSES = ['active', 'withdrawn', 'graduated'] as const
export type StudentStatus = (typeof STUDENT_STATUSES)[number]

export const GUARDIAN_RELATIONS = ['father', 'mother', 'guardian'] as const
export type GuardianRelation = (typeof GUARDIAN_RELATIONS)[number]

export const GUARDIAN_LANGUAGES = ['en', 'hi', 'kn', 'te'] as const

/** A guardian as linked to one student. */
export interface ApiGuardian {
  id: string
  name: string
  relation: GuardianRelation
  isPrimary: boolean
  /** E.164 ("+919845022187"). Field rule: guardian_phones. */
  phone?: string
  /** Field rule: guardian_phones (contact details). */
  email?: string | null
  language: string
  hasWhatsapp: boolean
}

/** The student's active enrolment this academic year (null when they have none: withdrawn, or not placed yet). */
export interface ApiEnrolment {
  id: string
  sectionId: string
  section: SectionRef
  rollNo: number | null
  startsOn: ISODate
}

export interface ApiStudent {
  id: string
  admissionNo: string
  firstName: string
  lastName: string | null
  dob: ISODate
  gender: StudentGender
  house: string | null
  apaarId: string | null
  status: StudentStatus
  enrolment: ApiEnrolment | null
  /** Primary first, then by name. */
  guardians: ApiGuardian[]
  /** The date of the latest office note on the file (the list's "Last remark" column), or null. */
  lastNoteOn: ISODate | null
  /** ISO timestamp. */
  createdAt: string
}

/** GET /v1/students query. `q` matches name, admission number and guardian name (and guardian phone digits for roles
 * with guardian_phones). */
export interface StudentListQuery {
  q?: string
  sectionId?: string
  /** A class name ("10"). */
  className?: string
  /** Default: active. `all` lists every status. */
  status?: StudentStatus | 'all'
  sort?: StudentSort
  order?: SortOrder
  page?: number
  limit?: number
}

export interface NewGuardianBody {
  name: string
  relation: GuardianRelation
  /** Any Indian mobile format; stored as E.164. */
  phone: string
  email?: string
  language?: string
  hasWhatsapp?: boolean
}

/** POST /v1/students: a student, their guardians and their enrolment in a section of this year, in one write. */
export interface NewStudentBody {
  /** Generated (the school's series) when left out. */
  admissionNo?: string
  firstName: string
  lastName?: string
  dob: ISODate
  gender: StudentGender
  house?: string
  apaarId?: string
  sectionId: string
  /** The next free roll number in the section when left out. */
  rollNo?: number
  /** 1 to 4; the first is the primary guardian. */
  guardians: NewGuardianBody[]
}

/** PATCH /v1/students/:id. `rollNo` changes the active enrolment's roll number. */
export interface StudentPatch {
  firstName?: string
  lastName?: string | null
  dob?: ISODate
  gender?: StudentGender
  house?: string | null
  apaarId?: string | null
  status?: StudentStatus
  rollNo?: number
}

/** PUT /v1/students/:id/enrolment: move the student to another section of this year (closes the old enrolment). */
export interface EnrolmentChangeBody {
  sectionId: string
  rollNo?: number
}

/** PATCH /v1/guardians/:id. */
export interface GuardianPatch {
  name?: string
  /** Applies to every student the guardian is linked to. */
  relation?: GuardianRelation
  phone?: string
  email?: string | null
  language?: string
  hasWhatsapp?: boolean
}

// ── Office notes, health, documents ──────────────────────────────────────────────────────────────────────────────────

export const NOTE_KINDS = ['remark', 'incident'] as const
export type NoteKind = (typeof NOTE_KINDS)[number]
export const NOTE_CATEGORIES = [
  'Academic',
  'Behaviour',
  'Sports',
  'Health',
  'Achievement',
  'Discipline',
  'Safety',
] as const
export type NoteCategoryName = (typeof NOTE_CATEGORIES)[number]

/** An office note or incident on the student's file (teachers' remarks are a separate module). */
export interface ApiStudentNote {
  id: string
  studentId: string
  date: ISODate
  kind: NoteKind
  category: NoteCategoryName
  text: string
  /** Who recorded it (display name). */
  by: string
  createdAt: string
}

export interface NewNoteBody {
  kind: NoteKind
  category: NoteCategoryName
  text: string
  /** When it happened (incidents are often recorded later); today (IST) when left out. Never in the future. */
  date?: ISODate
}

export interface HealthMeasurement {
  term: string
  heightCm: number | null
  weightKg: number | null
}

/** GET/PUT /v1/students/:id/health. Every property but studentId is under the health_notes field rule (and the
 * emergency contact's phone under guardian_phones too). */
export interface ApiStudentHealth {
  studentId: string
  bloodGroup?: string
  allergies?: string
  measurements?: HealthMeasurement[]
  emergencyContact?: { name: string; relation: string; phone?: string }
  /** Null until someone records the health file. */
  updatedAt?: string | null
}

export interface HealthBody {
  bloodGroup?: string
  allergies?: string
  measurements?: HealthMeasurement[]
  /** `phone` left out keeps the stored number; null (or '') clears it. Both need guardian_phones. */
  emergencyContact?: { name: string; relation: string; phone?: string | null }
}

/** A document's metadata (students and staff). The file itself is in private storage, reached by signed links. */
export interface ApiDocument {
  id: string
  /** The student or staff member it belongs to. */
  ownerId: string
  /** "Birth certificate" */
  docType: string
  fileName: string
  contentType: string | null
  sizeBytes: number | null
  /** Numbers are only ever stored masked: "XXXX XXXX 1234". */
  maskedValue: string | null
  /** Null until the upload is complete. */
  uploadedAt: string | null
}

/** Files we accept, and how big. */
export const DOCUMENT_CONTENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

/** POST /v1/students/:id/documents (and /v1/staff/:id/documents): one document per type per person; uploading a type
 * again replaces its file once the new upload completes. */
export interface DocumentUploadBody {
  docType: string
  fileName: string
  contentType: (typeof DOCUMENT_CONTENT_TYPES)[number]
  sizeBytes: number
  maskedValue?: string
}

/** POST .../documents/:docId/complete: the description the upload was requested with, plus the ticket's `uploadId`.
 * Each upload goes to its own storage key, so the document's current file is untouched until the API has checked the
 * new one (size and type) and the row points at it. */
export type DocumentCompleteBody = DocumentUploadBody & { uploadId: string }

/** The answer to an upload request: PUT the file to `url` with `headers`, then POST .../complete. */
export interface DocumentUploadTicket {
  document: ApiDocument
  upload: {
    /** This upload's own id: send it back with .../complete. */
    uploadId: string
    method: 'PUT'
    url: string
    headers: Record<string, string>
    expiresAt: string
  }
}

/** GET .../documents/:docId/download: a short-lived signed link. */
export interface DocumentLink {
  url: string
  expiresAt: string
}

// ── Staff ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const STAFF_TYPES = ['teaching', 'non_teaching'] as const
export type StaffType = (typeof STAFF_TYPES)[number]
export const EMPLOYMENT_TYPES = ['permanent', 'probation', 'contract'] as const
export type EmploymentTypeName = (typeof EMPLOYMENT_TYPES)[number]
export const STAFF_STATUSES = ['active', 'on_probation', 'notice_period', 'left'] as const
export type StaffStatus = (typeof STAFF_STATUSES)[number]

export interface ApiStaff {
  id: string
  employeeId: string
  name: string
  staffType: StaffType
  department: string | null
  designation: string | null
  phone: string | null
  email: string | null
  qualification: string | null
  joiningDate: ISODate
  employmentType: EmploymentTypeName
  status: StaffStatus
  lastWorkingDay: ISODate | null
  reportingToId: string | null
  /** Monthly basic pay in paise. Field rule: salaries. */
  basicPayPaise?: number | null
  /** Sections they are class teacher of this year. */
  classTeacherOf: SectionRef[]
  createdAt: string
}

export interface StaffListQuery {
  q?: string
  department?: string
  staffType?: StaffType
  /** Default: everyone but those who have left. `all` lists every status. */
  status?: StaffStatus | 'all'
  sort?: StaffSort
  order?: SortOrder
  page?: number
  limit?: number
}

/** POST /v1/staff. The employee id is generated from the school's series for that staff type when left out. */
export interface NewStaffBody {
  employeeId?: string
  name: string
  staffType: StaffType
  department?: string
  designation?: string
  phone?: string
  email?: string
  qualification?: string
  joiningDate: ISODate
  employmentType?: EmploymentTypeName
  reportingToId?: string
  basicPayPaise?: number
}

/** PATCH /v1/staff/:id. */
export interface StaffPatch {
  name?: string
  department?: string | null
  designation?: string | null
  phone?: string | null
  email?: string | null
  qualification?: string | null
  employmentType?: EmploymentTypeName
  status?: StaffStatus
  lastWorkingDay?: ISODate | null
  reportingToId?: string | null
  basicPayPaise?: number | null
}

// ── Rules ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The next number in a series such as admission numbers ("APS-2026-0042") or employee ids ("APS-T-026"): the highest
 * number after `prefix` among `existing`, plus one, zero-padded to `width` (or to the widest existing number).
 */
export function nextInSeries(existing: readonly string[], prefix: string, width: number): string {
  let max = 0
  let widest = width
  for (const value of existing) {
    if (!value.startsWith(prefix)) continue
    const digits = value.slice(prefix.length)
    if (!/^\d+$/.test(digits)) continue
    max = Math.max(max, Number(digits))
    widest = Math.max(widest, digits.length)
  }
  return `${prefix}${String(max + 1).padStart(widest, '0')}`
}

/**
 * The prefix most of a series shares (everything before the last run of digits), or `fallback` when none has one:
 * ["APS-T-001", "APS-T-014", "X9"] → "APS-T-".
 */
export function commonSeriesPrefix(existing: readonly string[], fallback: string): string {
  const counts = new Map<string, number>()
  for (const value of existing) {
    const match = /^(.*?)(\d+)$/.exec(value)
    if (!match || !match[1]) continue
    counts.set(match[1], (counts.get(match[1]) ?? 0) + 1)
  }
  let best = fallback
  let bestCount = 0
  for (const [prefix, count] of counts) {
    if (count > bestCount || (count === bestCount && prefix < best)) {
      best = prefix
      bestCount = count
    }
  }
  return best
}

/** Indian mobile numbers in any common format → E.164 ("+919845022187"), or null. */
export function toE164(phone: string): string | null {
  const digits = phone.replace(/[\s()-]/g, '')
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits
  const local = digits.replace(/^0/, '')
  if (/^[6-9]\d{9}$/.test(local)) return `+91${local}`
  if (/^91[6-9]\d{9}$/.test(local)) return `+${local}`
  return null
}

/** "+919845022187" → "+91 98450 22187" (how the app shows Indian mobile numbers). */
export function formatIndianPhone(e164: string): string {
  const match = /^\+91(\d{5})(\d{5})$/.exec(e164)
  return match ? `+91 ${match[1]} ${match[2]}` : e164
}
