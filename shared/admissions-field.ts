// Admissions field visits (native app Phase 4): the contract shared by the API, the website and the app, and the pure
// rules all three apply. docs/superpowers/specs/2026-12-08-admissions-field-visits-design.md (its "Decisions after the
// builder check" override the earlier sections).
//
// - A lead is the server's version of the website's Enquiry: one per parent phone per admission year at a school.
// - A visit is a field person's proof: a camera photo of the child (with the parent's recorded consent), and the
//   location, accuracy and time at the shutter. The server flags doubtful visits for the office; it never silently
//   rejects one.
// - Pure: no DOM, no Node. Times are instants (ISO strings, epoch ms or Dates) unless a name says "date".
import { z } from 'zod'
import type { ISODate } from './types/common'

// ── Constants ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A fix worse than this (metres) is refused in the app: "step outside" and try again. */
export const MAX_FIX_ACCURACY_M = 100
/** A fix older than this at the shutter is refused in the app. */
export const MAX_FIX_AGE_MS = 120_000
/** Received this long after capture: flagged late_upload (offline is fine; long gaps are worth a look). */
export const LATE_UPLOAD_MS = 24 * 3600_000
/** Captured this far ahead of the server's receipt: flagged clock_ahead (the phone's clock is wrong). */
export const CLOCK_AHEAD_MS = 10 * 60_000
/** Two different families' visits by one person within this distance (metres) ... */
export const DUP_PLACE_M = 30
/** ... and this time of each other: flagged duplicate_place (can be genuine: two families in one building). */
export const DUP_PLACE_MS = 5 * 60_000
/** A visit still unsent this long after capture shows as stuck in the app, with "Try again". */
export const VISIT_STUCK_AFTER_MS = 3 * 24 * 3600_000
/** The visit photo: a JPEG, resized on the phone to this longest edge, at most this many bytes. */
export const VISIT_PHOTO_MAX_BYTES = 1_000_000
export const VISIT_PHOTO_MAX_EDGE_PX = 1600
export const VISIT_PHOTO_TYPES = ['image/jpeg'] as const
export type VisitPhotoType = (typeof VISIT_PHOTO_TYPES)[number]
/** The consent wording shown (shared/locales/{en,hi,kn,te}/native.ts, key admissions.consent). */
export const CONSENT_VERSION = 'v1'
/** The admission season ends (photos of families not admitted are deleted): MM-DD, a school setting's default. */
export const DEFAULT_SEASON_END = '07-31'
/** Months after the season end at which a lead not admitted, and its visits, are anonymised. */
export const ANONYMISE_AFTER_MONTHS = 12

/** Field lengths, in characters. */
export const LEAD_NAME_MAX = 120
export const LEAD_CLASS_MAX = 40
export const LEAD_AREA_MAX = 80
export const LEAD_ADDRESS_MAX = 200
export const LEAD_CURRENT_SCHOOL_MAX = 120
export const LEAD_LOST_REASON_MAX = 200
export const LEAD_NOTE_MAX = 1000
export const VISIT_NOTE_MAX = 500
/** The most leads one assign call moves. */
export const ASSIGN_MAX = 500
export const LEADS_PAGE_DEFAULT = 50
export const LEADS_PAGE_MAX = 500

/** "2027-28": an April–March academic year. */
export const ADMISSION_YEAR = /^(\d{4})-(\d{2})$/
/** An Indian PIN code. */
export const PIN_CODE = /^[1-9][0-9]{5}$/
/** "16:30". */
export const FOLLOW_UP_TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

// ── Enumerations ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The pipeline's stages (moved here from src/mock/types.ts, which re-exports it). "visit" = a campus visit scheduled. */
export const ENQUIRY_STAGES = ['new', 'contacted', 'visit', 'applied', 'test', 'offered', 'admitted', 'lost'] as const
export type EnquiryStage = (typeof ENQUIRY_STAGES)[number]

export const LEAD_SOURCES = ['field', 'walk_in', 'phone', 'fair', 'referral', 'website', 'import'] as const
export type LeadSource = (typeof LEAD_SOURCES)[number]

export const VISIT_OUTCOMES = ['interested', 'follow_up', 'not_interested', 'not_home'] as const
export type VisitOutcome = (typeof VISIT_OUTCOMES)[number]

/**
 * after_switch_off: sent by someone whose "Admissions visits" switch went off, captured (by the phone's clock) before it
 * went off, so it was accepted; the office should look at it.
 */
export const VISIT_FLAGS = [
  'late_upload',
  'clock_ahead',
  'mock_location',
  'duplicate_place',
  'after_switch_off',
] as const
export type VisitFlag = (typeof VISIT_FLAGS)[number]

/** The languages the consent text is shown in. */
export const CONSENT_LANGS = ['en', 'hi', 'kn', 'te'] as const
export type ConsentLang = (typeof CONSENT_LANGS)[number]

/** Why a location fix can't prove a visit (the app asks to turn location on or step outside). */
export type FixProblem = 'no_fix' | 'inaccurate' | 'stale'

/** Error codes of the admissions API (in { error: { code } }). */
export const ADMISSIONS_ERRORS = {
  /** 409: the phone already has a lead this admission year; details { leadId, ownerName }. */
  duplicateLead: 'duplicate_lead',
  /** 409: an Admitted lead can't be reassigned (its credit is fixed). */
  admittedLocked: 'admitted_locked',
  /** 422: the person can't own leads (neither field visits nor the office's Admissions). */
  notAssignable: 'not_assignable',
  /** 422: the "Admissions visits" switch can't go on for someone who can't use the app (no account, desk roles only). */
  notAppUser: 'not_app_user',
  /** 403: the person's "Admissions visits" switch was turned off before this visit was captured (lane A2). */
  fieldAccessRemoved: 'field_access_removed',
  /** 409: the school has Admissions switched off. */
  moduleUnavailable: 'module_unavailable',
  /** 422: a visit names a photo without the parent's consent (lane A2). */
  consentRequired: 'consent_required',
  /** 422: the visit's location fix can't prove it (fixProblem: too inaccurate, or too far in time from the photo). */
  badFix: 'bad_fix',
  /** 422: a visit names a lead by id with a phone that isn't that lead's. */
  leadPhoneMismatch: 'lead_phone_mismatch',
} as const

// ── Wire types ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiLeadNote {
  /** ISO instant. */
  at: string
  /** Who wrote it (their name). */
  by: string
  text: string
}

/** GET /v1/admissions/leads (items), and every write's answer. */
export interface ApiLead {
  id: string
  childName: string
  classApplying: string
  parentName: string
  /** +91XXXXXXXXXX. */
  phone: string
  area?: string
  pinCode?: string
  address?: string
  currentSchool?: string
  source: LeadSource
  stage: EnquiryStage
  lostReason?: string
  /** The owner's staff id; null: unassigned. */
  ownerId: string | null
  ownerName: string | null
  /** The account (user id) that created the lead. */
  createdBy: string
  createdByName: string
  /** The academic year the child would join, "2027-28". */
  admissionYear: string
  nextFollowUp: ISODate | null
  followUpTime?: string
  /** Who owned the lead when it was marked Admitted (the credit); null unless Admitted. */
  admittedOwnerId: string | null
  /** The student it became, linked by hand in the office; null until then. */
  admittedStudentId: string | null
  /** A Lost lead brought back by the same phone this year (the office sees "Reopened"). */
  reopened: boolean
  /** Someone other than the owner recorded a visit on it (the office decides). */
  visitedByOthers: boolean
  /** Oldest first. */
  notes: ApiLeadNote[]
  createdAt: string
  updatedAt: string
}

/** GET /v1/admissions/leads: a keyset page, newest first. Pass nextCursor back as ?cursor= (null on the last page). */
export interface LeadPage {
  items: ApiLead[]
  /** Leads matching the filters, all pages. */
  total: number
  nextCursor: string | null
}

export interface VisitConsent {
  given: boolean
  /** The parent's name as typed; null when consent was not given (or after anonymising). */
  parentName: string | null
  /** The consent text shown: CONSENT_VERSION at the time. */
  version: string
  lang: ConsentLang
}

/** A visit as the office (and its recorder) sees it. */
export interface ApiVisit {
  id: string
  leadId: string
  /** The recorder's staff id. */
  visitedBy: string
  visitedByName: string
  hasPhoto: boolean
  consent: VisitConsent
  /** null for front office (admissions.visits.view), and after anonymising. */
  lat: number | null
  lng: number | null
  accuracyM: number
  /** ISO instants: the fix's own time, the shutter (the phone's clock) and the server's receipt. */
  locationAt: string
  capturedAt: string
  receivedAt: string
  mockLocation: boolean
  outcome: VisitOutcome
  note?: string
  nextFollowUp?: ISODate
  flags: VisitFlag[]
}

/** A new family's details (all of them, as the parent gave them). */
export interface VisitFamilyInput {
  childName: string
  classApplying: string
  parentName: string
  phone: string
  area?: string
  pinCode?: string
  address?: string
  currentSchool?: string
}

/**
 * The family a visit is for: a new one (its details in full, no id), or an existing lead named by id, with any of the
 * details optional. By id alone is enough for the visitor's own lead or one they visited before (the app no longer asks
 * a parent's mobile for someone else's family); for a lead they never visited and don't own, the phone is the proof of
 * finding the family (422 lead_phone_mismatch without it).
 */
export type VisitLeadInput = (VisitFamilyInput & { id?: undefined }) | ({ id: string } & Partial<VisitFamilyInput>)

export interface VisitDetailsInput {
  /** The outbox item's id (a UUID): the visit is recorded once however often it is sent. */
  clientId: string
  /** From POST /visits/upload; null when the parent did not agree to a photo. */
  photoUploadId: string | null
  consent: VisitConsent
  lat: number
  lng: number
  accuracyM: number
  /** ISO instants. */
  locationAt: string
  capturedAt: string
  mockLocation: boolean
  outcome: VisitOutcome
  note?: string
  nextFollowUp?: ISODate
}

/** POST /v1/admissions/visits */
export interface VisitInput {
  lead: VisitLeadInput
  visit: VisitDetailsInput
}

/** POST /v1/admissions/visits: what happened. */
/**
 * A lead as a field person sees one they visited but don't own (GET /leads/:id, and the POST /visits answer when the
 * visit went to someone else's lead): enough to label their own visits and say "already with <owner>", nothing more.
 */
export interface ApiLeadReadOnly {
  id: string
  childName: string
  classApplying: string
  ownerName: string | null
  readOnly: true
  /** The reader's own visits to it, newest first. */
  visits: ApiVisit[]
}

/** Whether a lead answer is the read-only view (someone else's lead). */
export function isReadOnlyLead(lead: ApiLead | ApiLeadReadOnly): lead is ApiLeadReadOnly {
  return 'readOnly' in lead && lead.readOnly === true
}

export interface VisitResult {
  /** The whole lead when it is the recorder's; the read-only view when it is someone else's. */
  lead: ApiLead | ApiLeadReadOnly
  visit: ApiVisit
  /** The phone was already someone else's lead this year: the visit was added to it ("already with <name>"). */
  duplicateOwnerName: string | null
  /** The phone matched a Lost lead this year, which is now New again and the recorder's. */
  reopened: boolean
}

/** POST /v1/admissions/visits/upload: what the photo will be. */
export interface VisitUploadRequest {
  contentType: VisitPhotoType
  sizeBytes: number
}

/**
 * POST /v1/admissions/visits/upload: a signed link to PUT the photo to (the claims ticket's shape; the file store
 * signs PUTs only), then name `uploadId` in the visit. `key` is where the photo will live.
 */
export interface VisitUploadTicket {
  uploadId: string
  method: 'PUT'
  url: string
  /** Send exactly these headers with the PUT. */
  headers: Record<string, string>
  key: string
  expiresAt: string
}

/** GET /v1/admissions/visits/:id/photo: a short-lived link. */
export interface VisitPhotoLink {
  url: string
  expiresAt: string
}

/** GET /v1/admissions/assignees: who can own leads. `field`: they do field visits (the app). */
export interface Assignee {
  /** Staff id. */
  id: string
  name: string
  field: boolean
  /**
   * Their own "Admissions visits" switch (staff.admissions_field). `field` can be true with it off: a sales executive's
   * role records visits whatever the switch says. Optional: added after A1 (lane W review I2).
   */
  fieldSwitch?: boolean
}

/** GET /v1/admissions/scoreboard */
export interface ScoreRow {
  /** Staff id. */
  personId: string
  name: string
  visits: number
  leadsCreated: number
  leadsAssigned: number
  followUpsOverdue: number
  admitted: number
  flaggedVisits: number
}

/** PUT /v1/admissions/staff/:id/field: the answer. */
export interface StaffFieldResult {
  staffId: string
  on: boolean
  /** ISO instant the switch was last turned off; null while on (or never). */
  offAt: string | null
  /** Open leads that went back to Unassigned. */
  unassigned: number
}

/** POST /v1/admissions/leads/assign: the answer. */
export interface AssignResult {
  leads: ApiLead[]
}

/** GET /v1/admissions/leads query (as the client sends it). */
export interface LeadListQuery {
  /** Only my own leads (owner = me). Anyone without view_all gets only their own anyway. */
  mine?: boolean
  stage?: EnquiryStage
  ownerId?: string
  unassigned?: boolean
  area?: string
  pin?: string
  q?: string
  year?: string
  cursor?: string
  limit?: number
}

/** GET /v1/admissions/visits query. */
export interface VisitListQuery {
  personId?: string
  /** YYYY-MM-DD in IST. */
  date?: ISODate
}

/** GET /v1/admissions/scoreboard query (YYYY-MM-DD, IST, inclusive). */
export interface ScoreboardQuery {
  from: ISODate
  to: ISODate
}

// ── Rules ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * An Indian mobile number in any usual spelling ("+91 98765 43210", "098765 43210", "9876543210", "91-9876543210")
 * as +91XXXXXXXXXX; null for anything else (a landline, a short number, letters). A mobile starts 6-9; a landline
 * written as STD code + number that happens to read as ten digits starting 6-9 (e.g. "080 2345 6789") cannot be
 * told apart by its digits and is taken as a mobile.
 */
export function normaliseIndianMobile(raw: string): string | null {
  // "(+91) 98765-43210": brackets are spelling, not digits.
  const trimmed = raw.trim().replace(/[()]/g, '').trim()
  if (!/^\+?[0-9 .-]+$/.test(trimmed)) return null
  let digits = trimmed.replace(/[^0-9]/g, '')
  if (trimmed.startsWith('+')) {
    if (!digits.startsWith('91')) return null
    digits = digits.slice(2)
  } else if (digits.length === 14 && digits.startsWith('0091')) digits = digits.slice(4)
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2)
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return /^[6-9][0-9]{9}$/.test(digits) ? `+91${digits}` : null
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000

/**
 * The academic year a family enquiring now would join, read in IST: from 1 October to 31 March the next one
 * (30 Sep 2026 → "2026-27", 1 Oct 2026 → "2027-28", 31 Mar 2027 → "2027-28"), otherwise the current one
 * (1 Apr 2027 → "2027-28").
 */
export function defaultAdmissionYear(nowIst: Date): string {
  const ist = new Date(nowIst.getTime() + IST_OFFSET_MS)
  const year = ist.getUTCFullYear()
  const month = ist.getUTCMonth() + 1
  const start = month >= 10 ? year + 1 : year
  return admissionYearLabel(start)
}

/** 2027 → "2027-28". */
export function admissionYearLabel(startYear: number): string {
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`
}

/** Whether "2027-28" names a real April–March year (the second half follows the first). */
export function isAdmissionYear(value: string): boolean {
  const m = ADMISSION_YEAR.exec(value)
  return Boolean(m && Number(m[1]) >= 2000 && Number(m[1]) <= 2100 && admissionYearLabel(Number(m[1])) === value)
}

/** Saving a visit moves a New lead to Contacted; it never moves a lead backwards, or past Contacted. */
export function stageAfterVisit(stage: EnquiryStage): EnquiryStage {
  return stage === 'new' ? 'contacted' : stage
}

/** The stage moves a field person may make: New → Contacted, or any open stage → Lost (with a reason). */
export function fieldMayMove(from: EnquiryStage, to: EnquiryStage): boolean {
  if (to === 'contacted') return from === 'new'
  if (to === 'lost') return from !== 'lost' && from !== 'admitted'
  return false
}

/** Why a fix taken at the shutter can't prove the visit, or null when it can. */
export function fixProblem(
  fix: { accuracyM: number; locationAt: number } | null | undefined,
  shutterAt: number,
): FixProblem | null {
  if (!fix || !Number.isFinite(fix.accuracyM) || fix.accuracyM < 0 || !Number.isFinite(fix.locationAt)) return 'no_fix'
  if (fix.accuracyM > MAX_FIX_ACCURACY_M) return 'inaccurate'
  if (Math.abs(shutterAt - fix.locationAt) > MAX_FIX_AGE_MS) return 'stale'
  return null
}

/** An instant as epoch ms. */
export type Instant = string | number | Date

function ms(at: Instant): number {
  return at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at)
}

export interface LatLng {
  lat: number
  lng: number
}

/** Metres between two points on the Earth (haversine, mean radius). */
export function distanceM(a: LatLng, b: LatLng): number {
  const R = 6_371_008.8
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * The server's flags on a visit (shown to the office, never a rejection). `sameDaySamePerson`: the recorder's other
 * visits that day; one for another family within DUP_PLACE_M and DUP_PLACE_MS flags duplicate_place.
 */
export function visitFlags(
  v: {
    capturedAt: Instant
    receivedAt: Instant
    mockLocation: boolean
    lat: number | null
    lng: number | null
    leadId: string
    /** Accepted only because it was captured before the sender's switch went off (visitAccess 'before_switch_off'). */
    afterSwitchOff?: boolean
  },
  sameDaySamePerson: ReadonlyArray<{ lat: number | null; lng: number | null; capturedAt: Instant; leadId: string }>,
): VisitFlag[] {
  const flags: VisitFlag[] = []
  const captured = ms(v.capturedAt)
  const received = ms(v.receivedAt)
  if (received - captured > LATE_UPLOAD_MS) flags.push('late_upload')
  if (captured - received > CLOCK_AHEAD_MS) flags.push('clock_ahead')
  if (v.mockLocation) flags.push('mock_location')
  if (v.lat !== null && v.lng !== null) {
    const here = { lat: v.lat, lng: v.lng }
    const near = sameDaySamePerson.some(
      (o) =>
        o.leadId !== v.leadId &&
        o.lat !== null &&
        o.lng !== null &&
        Math.abs(ms(o.capturedAt) - captured) <= DUP_PLACE_MS &&
        distanceM(here, { lat: o.lat, lng: o.lng }) <= DUP_PLACE_M,
    )
    if (near) flags.push('duplicate_place')
  }
  if (v.afterSwitchOff) flags.push('after_switch_off')
  return flags
}

// ── Request schemas (zod): the API validates with these; the app may check an outbox item with them too ─────────────

const text = (max: number) => z.string().trim().min(1).max(max)
// An optional text field left blank ("" or spaces, as a form sends it) is absent, never stored as empty text: the
// tables refuse empty strings, and a visit that failed on one would sit in the app's outbox for good.
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || undefined)
    .optional()
/** In a PATCH, blank clears the field, like null. */
const clearableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable()
const isoDate = z.iso.date()
const instant = z.iso.datetime({ offset: true })

/** A phone in any usual spelling, as +91XXXXXXXXXX; a field error otherwise. */
export const indianMobile = z.string().transform((raw, ctx) => {
  const phone = normaliseIndianMobile(raw)
  if (!phone) {
    ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit Indian mobile number.' })
    return z.NEVER
  }
  return phone
})

const admissionYear = z.string().refine(isAdmissionYear, 'must be an academic year like 2027-28')
const pinCodeText = z
  .string()
  .trim()
  .refine((v) => v === '' || PIN_CODE.test(v), 'must be a 6-digit PIN code')
/** Blank is absent. */
const pinCode = pinCodeText.transform((v) => v || undefined).optional()
/** In a PATCH, blank clears it. */
const clearablePinCode = pinCodeText.transform((v) => v || null).nullable()

const familyFields = {
  childName: text(LEAD_NAME_MAX),
  classApplying: text(LEAD_CLASS_MAX),
  parentName: text(LEAD_NAME_MAX),
  phone: indianMobile,
  area: optionalText(LEAD_AREA_MAX),
  pinCode,
  address: optionalText(LEAD_ADDRESS_MAX),
  currentSchool: optionalText(LEAD_CURRENT_SCHOOL_MAX),
}

/** POST /v1/admissions/leads */
export const leadCreateBody = z.strictObject({
  ...familyFields,
  /** Defaults to walk_in for the office, field for a field person (always field for them). */
  source: z.enum(LEAD_SOURCES).optional(),
  /** Defaults to defaultAdmissionYear(now). */
  admissionYear: admissionYear.optional(),
  nextFollowUp: isoDate.optional(),
  followUpTime: z.string().regex(FOLLOW_UP_TIME, 'must be HH:MM').optional(),
  /** Office only (admissions.leads.assign): who owns it. A field person always owns what they add. */
  ownerId: z.uuid().nullable().optional(),
  /** A first note. */
  note: optionalText(LEAD_NOTE_MAX),
})
export type LeadCreateInput = z.input<typeof leadCreateBody>

/** PATCH /v1/admissions/leads/:id: only what changes; null clears an optional field. Owner changes go through assign. */
export const leadPatchBody = z
  .strictObject({
    childName: text(LEAD_NAME_MAX),
    classApplying: text(LEAD_CLASS_MAX),
    parentName: text(LEAD_NAME_MAX),
    phone: indianMobile,
    area: clearableText(LEAD_AREA_MAX),
    pinCode: clearablePinCode,
    address: clearableText(LEAD_ADDRESS_MAX),
    currentSchool: clearableText(LEAD_CURRENT_SCHOOL_MAX),
    source: z.enum(LEAD_SOURCES),
    stage: z.enum(ENQUIRY_STAGES),
    /** Required when stage becomes lost. */
    lostReason: text(LEAD_LOST_REASON_MAX).nullable(),
    admissionYear,
    nextFollowUp: isoDate.nullable(),
    followUpTime: z.string().regex(FOLLOW_UP_TIME, 'must be HH:MM').nullable(),
    /** Office only: the student this lead became (linked by hand). */
    admittedStudentId: z.uuid().nullable(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change')
export type LeadPatchInput = z.input<typeof leadPatchBody>

/** POST /v1/admissions/leads/:id/notes */
export const leadNoteBody = z.strictObject({ text: text(LEAD_NOTE_MAX) })
export type LeadNoteInput = z.input<typeof leadNoteBody>

/** POST /v1/admissions/leads/assign: ownerId null unassigns. */
export const assignBody = z.strictObject({
  leadIds: z
    .array(z.uuid())
    .min(1)
    .max(ASSIGN_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'each lead once'),
  ownerId: z.uuid().nullable(),
})
export type AssignInput = z.input<typeof assignBody>

/** PUT /v1/admissions/staff/:id/field */
export const staffFieldBody = z.strictObject({ on: z.boolean() })
export type StaffFieldInput = z.input<typeof staffFieldBody>

/** POST /v1/admissions/visits/upload */
export const visitUploadBody = z.strictObject({
  contentType: z.enum(VISIT_PHOTO_TYPES),
  sizeBytes: z.number().int().min(1).max(VISIT_PHOTO_MAX_BYTES),
})

const consentBody = z
  .strictObject({
    given: z.boolean(),
    parentName: z.string().trim().min(1).max(LEAD_NAME_MAX).nullable(),
    version: z.string().regex(/^v[0-9]{1,3}$/),
    lang: z.enum(CONSENT_LANGS),
  })
  .refine((c) => !c.given || c.parentName !== null, { message: "the parent's name is needed", path: ['parentName'] })

/** POST /v1/admissions/visits */
export const visitBody = z.strictObject({
  lead: z.union([
    // An existing lead by id: the family's details are optional (checked when sent).
    z.strictObject({ id: z.uuid(), ...z.object(familyFields).partial().shape }),
    // A new family: every detail it needs.
    z.strictObject(familyFields),
  ]),
  visit: z
    .strictObject({
      clientId: z.uuid(),
      photoUploadId: z.uuid().nullable(),
      consent: consentBody,
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracyM: z.number().min(0).max(100_000),
      locationAt: instant,
      capturedAt: instant,
      mockLocation: z.boolean(),
      outcome: z.enum(VISIT_OUTCOMES),
      note: optionalText(VISIT_NOTE_MAX),
      nextFollowUp: isoDate.optional(),
    })
    .refine((v) => v.consent.given || v.photoUploadId === null, {
      message: 'no photo without the parent agreeing',
      path: ['photoUploadId'],
    }),
})
export type VisitBodyInput = z.input<typeof visitBody>
