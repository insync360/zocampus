// Admissions field visits (native app Phase 4): the website's pure rules for real leads, so the screens stay as they
// were and the rules are unit-tested as they are (src/data/__tests__/admissions.test.ts).
//
// - A real school's lead (ApiLead) is shown in the app's Enquiry shape (leadToEnquiry), so the Pipeline, Enquiries
//   and the enquiry panel read it like the mock's enquiries. What the mock doesn't have rides on `lead`.
// - Which tabs a person gets, what a visit's flags mean, the map link and the scoreboard's totals.
import type { ApiLead, ApiVisit, Assignee, LeadSource, ScoreRow, VisitFlag, VisitOutcome } from '@shared/admissions-field'
import type { Enquiry, EnquirySource } from '@/mock/types'

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

/** An instant as the IST wall clock, "YYYY-MM-DDTHH:MM" (what formatDateTime and the mock's notes use). */
export function istLocal(iso: string): string {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MS).toISOString().slice(0, 16)
}

/** An instant's IST date, "YYYY-MM-DD". */
export const istDate = (iso: string): string => istLocal(iso).slice(0, 10)

/** "+919876543210" → "+91 98765 43210" (how the mock writes phones); anything else as it is. */
export function displayPhone(e164: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(e164)
  return m ? `+91 ${m[1]} ${m[2]}` : e164
}

export const SOURCE_FROM_API: Record<LeadSource, EnquirySource> = {
  field: 'field',
  walk_in: 'walk-in',
  phone: 'phone',
  fair: 'fair',
  referral: 'referral',
  website: 'website',
  import: 'import',
}

/** The sources the office may pick for a lead it adds (field leads come from the app, imports from a file). */
export const OFFICE_SOURCES: EnquirySource[] = ['walk-in', 'phone', 'website', 'referral', 'fair']

/** The app's source back to the API's; WhatsApp (the mock's only) has no API value. */
export function sourceToApi(source: EnquirySource): LeadSource | undefined {
  const found = (Object.entries(SOURCE_FROM_API) as [LeadSource, EnquirySource][]).find(([, s]) => s === source)
  return found?.[0]
}

/** A real lead in the app's Enquiry shape. */
export function leadToEnquiry(lead: ApiLead): Enquiry {
  return {
    id: lead.id,
    childName: lead.childName,
    classApplying: lead.classApplying,
    guardianName: lead.parentName,
    phone: displayPhone(lead.phone),
    source: SOURCE_FROM_API[lead.source],
    stage: lead.stage,
    counsellorId: lead.ownerId ?? '',
    nextFollowUp: lead.nextFollowUp ?? '',
    followUpTime: lead.followUpTime,
    lostReason: lead.lostReason,
    admittedStudentId: lead.admittedStudentId ?? undefined,
    notes: lead.notes.map((n) => ({ at: istLocal(n.at), text: n.text, by: n.by })),
    documents: [],
    lead: {
      ownerName: lead.ownerName,
      area: lead.area,
      pinCode: lead.pinCode,
      address: lead.address,
      currentSchool: lead.currentSchool,
      admissionYear: lead.admissionYear,
      reopened: lead.reopened,
      visitedByOthers: lead.visitedByOthers,
      receivedOn: istDate(lead.createdAt),
      createdByName: lead.createdByName,
    },
  }
}

/** An open enquiry whose follow-up date is before `today`. A lead with no follow-up is never overdue. */
export function followUpOverdue(e: Pick<Enquiry, 'stage' | 'nextFollowUp'>, today: string): boolean {
  return e.stage !== 'admitted' && e.stage !== 'lost' && Boolean(e.nextFollowUp) && e.nextFollowUp < today
}

// ── Enquiries filters ────────────────────────────────────────────────────────────────────────────────────────────────

export interface EnquiryFilters {
  q?: string
  source?: string
  /** An owner's id (the mock's counsellor). */
  owner?: string
  class?: string
  overdue?: boolean
  unassigned?: boolean
  area?: string
  /** A PIN code, or its first digits. */
  pin?: string
}

export function filterEnquiries(all: Enquiry[], f: EnquiryFilters, isOverdue: (e: Enquiry) => boolean): Enquiry[] {
  const q = (f.q ?? '').trim().toLowerCase()
  const pin = (f.pin ?? '').replace(/\D/g, '')
  return all.filter(
    (e) =>
      (!q || `${e.childName} ${e.guardianName}`.toLowerCase().includes(q)) &&
      (!f.source || e.source === f.source) &&
      (!f.owner || e.counsellorId === f.owner) &&
      (!f.class || e.classApplying === f.class) &&
      (!f.overdue || isOverdue(e)) &&
      (!f.unassigned || !e.counsellorId) &&
      (!f.area || (e.lead?.area ?? '').toLowerCase() === f.area.toLowerCase()) &&
      (!pin || (e.lead?.pinCode ?? '').startsWith(pin)),
  )
}

/** The distinct areas of the leads, for the Area filter (case kept from the first seen). */
export function leadAreas(all: Enquiry[]): string[] {
  const seen = new Map<string, string>()
  for (const e of all) {
    const area = e.lead?.area?.trim()
    if (area && !seen.has(area.toLowerCase())) seen.set(area.toLowerCase(), area)
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'en-IN'))
}

// ── Who can own leads ────────────────────────────────────────────────────────────────────────────────────────────────

/** "Assign to" choices: field people first (they do the visits), then the office, each by name. */
export function assigneeOptions(people: Assignee[]): { value: string; label: string; field: boolean }[] {
  return [...people]
    .sort((a, b) => Number(b.field) - Number(a.field) || a.name.localeCompare(b.name, 'en-IN'))
    .map((p) => ({ value: p.id, label: p.field ? `${p.name} · field visits` : p.name, field: p.field }))
}

// ── Tabs ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type AdmissionsTab = 'pipeline' | 'enquiries' | 'visits' | 'scoreboard' | 'seats' | 'analytics'

export interface AdmissionsAccess {
  /** A real school (not the demo, not the dev switcher): leads come from the API. */
  real: boolean
  /** admissions.visits.view: visits, photos and locations (never front office). */
  canVisits: boolean
  /** admissions.scoreboard.view */
  canScoreboard: boolean
}

/** The tabs a person gets. Visits and Scoreboard are real schools' only (the demo school has no visits). */
export function admissionsTabs({ real, canVisits, canScoreboard }: AdmissionsAccess): AdmissionsTab[] {
  return [
    'pipeline',
    'enquiries',
    ...(real && canVisits ? (['visits'] as const) : []),
    ...(real && canScoreboard ? (['scoreboard'] as const) : []),
    'seats',
    'analytics',
  ]
}

/** Admit (create the student from the enquiry) stays the demo's until v1.1: a real school adds the student in Students. */
export const admitAvailable = (real: boolean): boolean => !real

// ── Visits ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const OUTCOME_LABEL: Record<VisitOutcome, string> = {
  interested: 'Interested',
  follow_up: 'Follow up',
  not_interested: 'Not interested',
  not_home: 'Not at home',
}

/** What each flag says to the office: a warn pill and one line. A flag is worth a look, never a rejection. */
export const FLAG_META: Record<VisitFlag, { label: string; explain: string }> = {
  late_upload: { label: 'Late upload', explain: 'Sent more than 24 hours after the photo was taken. Offline is fine, but a long gap is worth a look.' },
  clock_ahead: { label: 'Phone clock ahead', explain: "The phone's clock was more than 10 minutes ahead of the server's, so the time may be wrong." },
  mock_location: { label: 'Mock location', explain: 'The phone reported a mock (fake) location app at the time of the visit.' },
  duplicate_place: { label: 'Same place', explain: 'Within 30 m and 5 minutes of another family visited by the same person. It can be genuine, e.g. one building.' },
}

/** https://www.google.com/maps?q=<lat>,<lng> (no paid map service). */
export const mapsLink = (lat: number, lng: number): string => `https://www.google.com/maps?q=${lat},${lng}`

/** "12.97160, 77.59460 · ±18 m"; null when the location is hidden (front office) or cleared. */
export function coordsText(v: Pick<ApiVisit, 'lat' | 'lng' | 'accuracyM'>): string | null {
  if (v.lat === null || v.lng === null) return null
  return `${v.lat.toFixed(5)}, ${v.lng.toFixed(5)} · ±${Math.round(v.accuracyM)} m`
}

/** Newest first (the lead's panel). */
export const visitsNewestFirst = (visits: ApiVisit[]): ApiVisit[] => [...visits].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
/** Oldest first (a person's day, in the order they walked it). */
export const visitsInTimeOrder = (visits: ApiVisit[]): ApiVisit[] => [...visits].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))

// ── Scoreboard ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type ScoreTotals = Omit<ScoreRow, 'personId' | 'name'>

export function scoreTotals(rows: ScoreRow[]): ScoreTotals {
  const t: ScoreTotals = { visits: 0, leadsCreated: 0, leadsAssigned: 0, followUpsOverdue: 0, admitted: 0, flaggedVisits: 0 }
  for (const r of rows) {
    t.visits += r.visits
    t.leadsCreated += r.leadsCreated
    t.leadsAssigned += r.leadsAssigned
    t.followUpsOverdue += r.followUpsOverdue
    t.admitted += r.admitted
    t.flaggedVisits += r.flaggedVisits
  }
  return t
}

/** The scoreboard's default range: the first of `today`'s month to today. */
export function monthToDate(today: string): { from: string; to: string } {
  return { from: `${today.slice(0, 8)}01`, to: today }
}
