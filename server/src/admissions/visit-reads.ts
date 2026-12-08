// Reading admissions visits (native app Phase 4, lane A2): GET /leads/:id/visits, GET /visits and the read-only view of
// someone else's lead. Recording is visits.ts. Every function runs in the request's school transaction (RLS).
//
// Who sees what:
//   - the office (admissions.leads.work): every visit; coordinates only with admissions.visits.view (never front office);
//   - a field person: every visit on a lead they own (others' without coordinates), their own visits anywhere (with
//     coordinates), and of a lead they visited but don't own only ApiLeadReadOnly (id, child, class, owner's name and
//     their own visits);
//   - someone whose switch went off: their own past visits, read-only, nothing of any lead.
import { sql, type SQL } from 'drizzle-orm'
import type { ApiLead, ApiLeadReadOnly, ApiVisit, ConsentLang, VisitFlag, VisitOutcome } from '@shared/admissions-field'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { leadsByIds } from './leads'

export interface VisitRow {
  id: string
  lead_id: string
  visited_by: string
  visited_by_name: string | null
  has_photo: boolean
  consent_given: boolean
  consent_parent_name: string | null
  consent_version: string
  consent_lang: ConsentLang
  lat: number | null
  lng: number | null
  accuracy_m: number
  location_at: Date | string
  captured_at: Date | string
  received_at: Date | string
  mock_location: boolean
  outcome: VisitOutcome
  note: string | null
  next_follow_up: string | null
  flags: VisitFlag[]
  [key: string]: unknown
}

const VISIT_SELECT = sql`SELECT v.id, v.lead_id, v.visited_by, s.name AS visited_by_name,
    v.photo_key IS NOT NULL AS has_photo, v.consent_given, v.consent_parent_name, v.consent_version, v.consent_lang,
    v.lat, v.lng, v.accuracy_m, v.location_at, v.captured_at, v.received_at, v.mock_location, v.outcome, v.note,
    v.next_follow_up::text AS next_follow_up, v.flags
  FROM admission_visits v LEFT JOIN staff s ON s.school_id = v.school_id AND s.id = v.visited_by`

export const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString()

/** The instant an IST day ("YYYY-MM-DD") starts. */
export function istDayStart(day: string): Date {
  return new Date(`${day}T00:00:00+05:30`)
}

/** [start, end) instants of an IST date range, inclusive of both days: compare the raw column so indexes apply. */
export function istRange(from: string, to: string): { start: Date; end: Date } {
  return { start: istDayStart(from), end: new Date(istDayStart(to).getTime() + 86_400_000) }
}

export function toApiVisit(r: VisitRow, showPlace: boolean): ApiVisit {
  const visit: ApiVisit = {
    id: r.id,
    leadId: r.lead_id,
    visitedBy: r.visited_by,
    visitedByName: r.visited_by_name ?? '',
    hasPhoto: r.has_photo,
    consent: {
      given: r.consent_given,
      parentName: r.consent_parent_name,
      version: r.consent_version,
      lang: r.consent_lang,
    },
    lat: showPlace ? r.lat : null,
    lng: showPlace ? r.lng : null,
    accuracyM: Number(r.accuracy_m),
    locationAt: iso(r.location_at),
    capturedAt: iso(r.captured_at),
    receivedAt: iso(r.received_at),
    mockLocation: r.mock_location,
    outcome: r.outcome,
    flags: r.flags,
  }
  if (r.note) visit.note = r.note
  if (r.next_follow_up) visit.nextFollowUp = r.next_follow_up
  return visit
}

export async function visitRows(scope: SchoolScope, where: SQL, order: 'asc' | 'desc'): Promise<VisitRow[]> {
  const { rows } = await scope.tx.execute<VisitRow>(sql`${VISIT_SELECT} WHERE ${where}
    ORDER BY v.captured_at ${order === 'asc' ? sql`ASC` : sql`DESC`}, v.id`)
  return rows
}

/** Who is reading visits. */
export interface VisitViewer {
  staffId: string | null
  /** Works leads in the office (admissions.leads.work): sees every visit. */
  office: boolean
  /** admissions.visits.view: sees places (and may open photos). Front office: no. */
  viewPlaces: boolean
  /** Records visits now. */
  field: boolean
  /** Their switch went off: their own past visits only, read-only. */
  pastField: boolean
}

/** The read-only view of someone else's lead, with the reader's own visits to it (with their coordinates). */
export async function readOnlyLead(scope: SchoolScope, lead: ApiLead, staffId: string): Promise<ApiLeadReadOnly> {
  const own = await visitRows(scope, sql`v.lead_id = ${lead.id}::uuid AND v.visited_by = ${staffId}::uuid`, 'desc')
  return {
    id: lead.id,
    childName: lead.childName,
    classApplying: lead.classApplying,
    ownerName: lead.ownerName,
    readOnly: true,
    visits: own.map((r) => toApiVisit(r, true)),
  }
}

/** GET /leads/:id for a field person who doesn't own the lead: the read-only view if they visited it, else 404. */
export async function visitedLead(scope: SchoolScope, staffId: string | null, id: string): Promise<ApiLeadReadOnly> {
  const [lead] = staffId ? await leadsByIds(scope, [id]) : []
  if (!lead || !staffId) throw new AppError('not_found', 'No such lead.')
  const view = await readOnlyLead(scope, lead, staffId)
  if (!view.visits.length) throw new AppError('not_found', 'No such lead.')
  return view
}

/** GET /leads/:id/visits, newest first. 404 when the viewer may see none of it. */
export async function leadVisits(scope: SchoolScope, viewer: VisitViewer, leadId: string): Promise<ApiVisit[]> {
  const [lead] = await leadsByIds(scope, [leadId])
  if (!lead) throw new AppError('not_found', 'No such lead.')
  const onLead = sql`v.lead_id = ${leadId}::uuid`
  if (viewer.office) return (await visitRows(scope, onLead, 'desc')).map((r) => toApiVisit(r, viewer.viewPlaces))
  const me = viewer.staffId
  if (!(viewer.field || viewer.pastField) || !me) throw new AppError('not_found', 'No such lead.')
  if (viewer.field && lead.ownerId === me) {
    return (await visitRows(scope, onLead, 'desc')).map((r) => toApiVisit(r, r.visited_by === me))
  }
  const own = await visitRows(scope, sql`${onLead} AND v.visited_by = ${me}::uuid`, 'desc')
  if (!own.length) throw new AppError('not_found', 'No such lead.')
  return own.map((r) => toApiVisit(r, true))
}

/** GET /visits: one IST day's visits in time order, one person's or (office) everyone's. */
export async function listVisits(
  scope: SchoolScope,
  viewer: VisitViewer,
  query: { personId?: string; date: string },
): Promise<ApiVisit[]> {
  let person = query.personId
  if (!viewer.office) {
    if (!(viewer.field || viewer.pastField) || !viewer.staffId) {
      throw new AppError('forbidden', "You don't have permission to do that.")
    }
    if (person && person !== viewer.staffId) {
      throw new AppError('forbidden', "You don't have permission to see other people's visits.")
    }
    person = viewer.staffId
  }
  const { start, end } = istRange(query.date, query.date)
  const where = [sql`v.captured_at >= ${start}`, sql`v.captured_at < ${end}`]
  if (person) where.push(sql`v.visited_by = ${person}::uuid`)
  const rows = await visitRows(scope, sql.join(where, sql` AND `), 'asc')
  return rows.map((r) => toApiVisit(r, viewer.office ? viewer.viewPlaces : true))
}
