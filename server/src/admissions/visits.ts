// Admissions visits (native app Phase 4, lane A2): a field person's proof of a visit to a family, recorded from the app's
// outbox. The contract is shared/admissions-field.ts; the routes are routes/admissions-visits.ts. Every function runs in
// the request's school transaction (RLS).
//
// POST /visits, in one transaction:
//   1. The same visit twice (its client_id: the outbox item's id) is one row: a replay answers with the first visit.
//   2. The family: the lead named by id, else the one for (admission year from defaultAdmissionYear(capturedAt),
//      phone), under the family's advisory lock (two people adding the same family at once get one lead):
//        none            → a new lead, source field, owned by the visitor;
//        Lost            → reopened: New, "Reopened", owned by the visitor;
//        the visitor's   → the visit is added;
//        unassigned      → the visitor takes it (audited as an assign), unless it is Admitted;
//        someone else's  → the visit is added, the owner stays, and the answer names them ("already with Ravi"); the
//                          lead shows "visited by another person" to the office.
//      A visitor whose switch went off after the visit was captured (accepted, see visitAccess) takes nothing: new and
//      reopened leads are left unassigned, as the switch-off left their other leads.
//   3. The photo, if any, must be the visitor's own upload (photos.ts).
//   4. The flags (visitFlags): late upload, clock ahead, mock location, duplicate place (which marks the other visit too).
//   5. stageAfterVisit: a New lead becomes Contacted (audited); the visit's next follow-up becomes the lead's when the
//      lead is the visitor's.
// What each person sees of visits: the office (admissions.leads.work) every visit, with coordinates only with
// admissions.visits.view (never front office); a field person their own visits (with coordinates), every visit on a
// lead they own (others' without coordinates), and a read-only view of a lead they visited but don't own.
// Never logged: phones, names, coordinates (src/lib/redact.ts masks lat/lng keys as well).
import { sql, type SQL } from 'drizzle-orm'
import {
  defaultAdmissionYear,
  DUP_PLACE_M,
  DUP_PLACE_MS,
  distanceM,
  stageAfterVisit,
  visitFlags,
  type ApiLead,
  type ApiVisit,
  type ConsentLang,
  type EnquiryStage,
  type VisitFlag,
  type VisitOutcome,
  type VisitResult,
} from '@shared/admissions-field'
import { audit, type AuditContext } from '../audit/audit'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import type { Clock } from '../lib/clock'
import { orderedUuidv7 } from '../lib/uuid'
import type { FileStore } from '../storage/files'
import { familyLead, leadAuditView, leadsByIds, lockFamily, type Existing } from './leads'
import { verifiedVisitPhoto } from './photos'

// ── Who is recording ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The caller as a visitor: their staff record, and whether they may record visits now. */
export interface Visitor {
  userId: string
  staffId: string
  /** Holds admissions.field.visit now (a sales executive, or the switch on). */
  fieldNow: boolean
  /** When their "Admissions visits" switch last went off; null when on, or never turned off. */
  offAt: Date | null
}

/** The switch's last switch-off for a staff record (null: never, or on again since). */
export async function fieldOffAt({ tx }: SchoolScope, staffId: string): Promise<Date | null> {
  const { rows } = await tx.execute<{ off_at: Date | string | null }>(
    sql`SELECT admissions_field_off_at AS off_at FROM staff WHERE id = ${staffId}::uuid`,
  )
  const v = rows[0]?.off_at
  return v ? new Date(v) : null
}

const accessRemoved = () =>
  new AppError(
    'field_access_removed',
    'Your Admissions visits were switched off, so visits recorded after that can’t be saved.',
  )

/**
 * The switch-off rule (Review Focus 2): someone who records visits now may send any visit; someone whose switch went
 * off may still send a visit captured before it went off (the phone was offline); anything else is 403
 * field_access_removed.
 */
export function visitAccess(visitor: Visitor, capturedAt: Date): 'field' | 'before_switch_off' {
  if (visitor.fieldNow) return 'field'
  if (visitor.offAt && capturedAt.getTime() < visitor.offAt.getTime()) return 'before_switch_off'
  throw accessRemoved()
}

/** An upload ticket: for someone who records visits, or who may still have visits queued from before a switch-off. */
export function uploadAccess(visitor: Visitor): void {
  if (!visitor.fieldNow && !visitor.offAt) throw accessRemoved()
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface VisitRow {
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

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString()

function toApiVisit(r: VisitRow, showPlace: boolean): ApiVisit {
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

async function visitRows(scope: SchoolScope, where: SQL, order: 'asc' | 'desc'): Promise<VisitRow[]> {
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
  /** Records visits now, or did (their own visits stay readable after a switch-off). */
  field: boolean
}

/** A lead as a field person sees one they visited but don't own: who it is, its stage and owner; nothing more. */
export function readOnlyLead(lead: ApiLead): ApiLead {
  return {
    id: lead.id,
    childName: lead.childName,
    classApplying: lead.classApplying,
    parentName: lead.parentName,
    phone: lead.phone,
    ...(lead.area ? { area: lead.area } : {}),
    ...(lead.pinCode ? { pinCode: lead.pinCode } : {}),
    source: lead.source,
    stage: lead.stage,
    ownerId: lead.ownerId,
    ownerName: lead.ownerName,
    createdBy: lead.createdBy,
    createdByName: lead.createdByName,
    admissionYear: lead.admissionYear,
    nextFollowUp: null,
    admittedOwnerId: null,
    admittedStudentId: null,
    reopened: lead.reopened,
    visitedByOthers: lead.visitedByOthers,
    notes: [],
    createdAt: lead.createdAt,
    updatedAt: lead.updatedAt,
  }
}

async function hasOwnVisit({ tx }: SchoolScope, staffId: string, leadId: string): Promise<boolean> {
  const { rows } = await tx.execute(
    sql`SELECT 1 FROM admission_visits WHERE lead_id = ${leadId}::uuid AND visited_by = ${staffId}::uuid LIMIT 1`,
  )
  return rows.length > 0
}

/** GET /leads/:id for a field person who doesn't own the lead: the read-only view if they visited it, else 404. */
export async function visitedLead(scope: SchoolScope, staffId: string | null, id: string): Promise<ApiLead> {
  const [lead] = staffId && (await hasOwnVisit(scope, staffId, id)) ? await leadsByIds(scope, [id]) : []
  if (!lead) throw new AppError('not_found', 'No such lead.')
  return readOnlyLead(lead)
}

/** GET /leads/:id/visits, newest first. 404 when the viewer may see none of it. */
export async function leadVisits(scope: SchoolScope, viewer: VisitViewer, leadId: string): Promise<ApiVisit[]> {
  const [lead] = await leadsByIds(scope, [leadId])
  if (!lead) throw new AppError('not_found', 'No such lead.')
  const onLead = sql`v.lead_id = ${leadId}::uuid`
  if (viewer.office) return (await visitRows(scope, onLead, 'desc')).map((r) => toApiVisit(r, viewer.viewPlaces))
  const me = viewer.staffId
  if (!viewer.field || !me) throw new AppError('not_found', 'No such lead.')
  if (lead.ownerId === me) {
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
    if (!viewer.field || !viewer.staffId) throw new AppError('forbidden', "You don't have permission to do that.")
    if (person && person !== viewer.staffId) {
      throw new AppError('forbidden', "You don't have permission to see other people's visits.")
    }
    person = viewer.staffId
  }
  const where = [sql`(v.captured_at AT TIME ZONE 'Asia/Kolkata')::date = ${query.date}::date`]
  if (person) where.push(sql`v.visited_by = ${person}::uuid`)
  const rows = await visitRows(scope, sql.join(where, sql` AND `), 'asc')
  return rows.map((r) => toApiVisit(r, viewer.office ? viewer.viewPlaces : true))
}

// ── Recording ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface VisitBody {
  lead: {
    id?: string
    childName: string
    classApplying: string
    parentName: string
    phone: string
    area?: string
    pinCode?: string
    address?: string
    currentSchool?: string
  }
  visit: {
    clientId: string
    photoUploadId: string | null
    consent: { given: boolean; parentName: string | null; version: string; lang: ConsentLang }
    lat: number
    lng: number
    accuracyM: number
    locationAt: string
    capturedAt: string
    mockLocation: boolean
    outcome: VisitOutcome
    note?: string
    nextFollowUp?: string
  }
}

export interface RecordDeps {
  clock: Clock
  files: FileStore
}

/** The lead as the visitor may see it in the answer: whole when theirs, the read-only view otherwise. */
async function leadForVisitor(scope: SchoolScope, visitor: Visitor, leadId: string): Promise<ApiLead> {
  const [lead] = await leadsByIds(scope, [leadId])
  if (!lead) throw new AppError('not_found', 'No such lead.')
  return lead.ownerId === visitor.staffId ? lead : readOnlyLead(lead)
}

const otherOwner = (lead: ApiLead, staffId: string) =>
  lead.ownerId && lead.ownerId !== staffId ? lead.ownerName : null

/** POST /visits (see the top of this file). Returns the answer, and whether it is a replay of an earlier send. */
export async function recordVisit(
  scope: SchoolScope,
  deps: RecordDeps,
  ctx: AuditContext,
  visitor: Visitor,
  input: VisitBody,
  deviceId: string | null,
): Promise<{ result: VisitResult; replay: boolean }> {
  const { tx, schoolId } = scope
  const v = input.visit
  const captured = new Date(v.capturedAt)
  const access = visitAccess(visitor, captured)
  const me = visitor.staffId

  // 1. Once per outbox item.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`admission_visit:${schoolId}:${v.clientId}`}, 0))`,
  )
  const [prior] = await visitRows(scope, sql`v.client_id = ${v.clientId}::uuid`, 'asc')
  if (prior) {
    if (prior.visited_by !== me) throw new AppError('conflict', 'That visit id belongs to another visit.')
    const lead = await leadForVisitor(scope, visitor, prior.lead_id)
    return {
      result: { lead, visit: toApiVisit(prior, true), duplicateOwnerName: otherOwner(lead, me), reopened: false },
      replay: true,
    }
  }

  // 3 (first, so nothing is written for a photo that hasn't arrived).
  const photoKey = v.photoUploadId ? await verifiedVisitPhoto(scope, me, v.photoUploadId, deps.files) : null

  // 2. The family.
  const now = deps.clock.now()
  const owner = access === 'field' ? me : null
  let target: Existing | undefined
  if (input.lead.id) {
    const { rows } = await tx.execute<Existing>(sql`
      SELECT l.id, l.stage, l.owner_id, o.name AS owner_name
        FROM admission_leads l LEFT JOIN staff o ON o.school_id = l.school_id AND o.id = l.owner_id
       WHERE l.id = ${input.lead.id}::uuid AND l.anonymised_at IS NULL
       FOR UPDATE OF l`)
    target = rows[0]
  }
  if (!target) {
    const year = defaultAdmissionYear(captured)
    await lockFamily(scope, year, input.lead.phone)
    target = await familyLead(scope, year, input.lead.phone)
    if (!target) {
      const id = orderedUuidv7(now.getTime())
      const f = input.lead
      await tx.execute(sql`
        INSERT INTO admission_leads (id, school_id, child_name, class_applying, parent_name, phone_e164, area, pin_code,
               address, current_school, source, stage, owner_id, created_by, admission_year, created_at, updated_at)
        VALUES (${id}::uuid, ${schoolId}::uuid, ${f.childName}, ${f.classApplying}, ${f.parentName}, ${f.phone},
               ${f.area ?? null}, ${f.pinCode ?? null}, ${f.address ?? null}, ${f.currentSchool ?? null}, 'field', 'new',
               ${owner}::uuid, ${visitor.userId}::uuid, ${year}, ${now}, ${now})`)
      return finish(scope, ctx, visitor, input, { id, created: true }, photoKey, deviceId, access, now)
    }
  }
  return finish(scope, ctx, visitor, input, target, photoKey, deviceId, access, now)
}

async function finish(
  scope: SchoolScope,
  ctx: AuditContext,
  visitor: Visitor,
  input: VisitBody,
  target: Existing | { id: string; created: true },
  photoKey: string | null,
  deviceId: string | null,
  access: 'field' | 'before_switch_off',
  now: Date,
): Promise<{ result: VisitResult; replay: boolean }> {
  const { tx, schoolId } = scope
  const v = input.visit
  const me = visitor.staffId
  const owner = access === 'field' ? me : null
  const leadId = target.id
  let reopened = false
  let before: Record<string, unknown> | null = null
  let leadAction: string | null = null

  if ('created' in target) {
    leadAction = 'admission_lead.create'
  } else {
    const [current] = await leadsByIds(scope, [leadId])
    before = current ? leadAuditView(current) : null
    if (target.stage === 'lost') {
      const f = input.lead
      await tx.execute(sql`
        UPDATE admission_leads SET stage = 'new', reopened = true, lost_reason = NULL, owner_id = ${owner}::uuid,
               child_name = ${f.childName}, class_applying = ${f.classApplying}, parent_name = ${f.parentName},
               area = coalesce(${f.area ?? null}, area), pin_code = coalesce(${f.pinCode ?? null}, pin_code),
               address = coalesce(${f.address ?? null}, address),
               current_school = coalesce(${f.currentSchool ?? null}, current_school), updated_at = ${now}
         WHERE id = ${leadId}::uuid`)
      reopened = true
      leadAction = 'admission_lead.reopen'
    } else if (target.owner_id === null && owner && target.stage !== 'admitted') {
      // An unassigned family the visitor found: theirs now (the office sees the assign in the lead's history).
      await tx.execute(
        sql`UPDATE admission_leads SET owner_id = ${owner}::uuid, updated_at = ${now} WHERE id = ${leadId}::uuid`,
      )
      await audit(
        scope,
        ctx,
        'admission_lead.assign',
        { type: 'admission_lead', id: leadId },
        { ownerId: null },
        { ownerId: owner, reason: 'field_visit' },
      )
      before = before ? { ...before, ownerId: owner } : before
    }
  }

  // 4. Flags, against the visitor's own visits around the same time.
  const { rows: near } = await tx.execute<{
    id: string
    lead_id: string
    lat: number | null
    lng: number | null
    captured_at: Date | string
    flags: VisitFlag[]
  }>(sql`
    SELECT id, lead_id, lat, lng, captured_at, flags FROM admission_visits
     WHERE visited_by = ${me}::uuid AND lat IS NOT NULL
       AND captured_at BETWEEN ${new Date(Date.parse(v.capturedAt) - DUP_PLACE_MS)} AND ${new Date(Date.parse(v.capturedAt) + DUP_PLACE_MS)}`)
  const flags = visitFlags(
    { capturedAt: v.capturedAt, receivedAt: now, mockLocation: v.mockLocation, lat: v.lat, lng: v.lng, leadId },
    near.map((n) => ({ lat: n.lat, lng: n.lng, capturedAt: iso(n.captured_at), leadId: n.lead_id })),
  )
  if (flags.includes('duplicate_place')) {
    const others = near.filter(
      (n) =>
        n.lead_id !== leadId &&
        n.lat !== null &&
        n.lng !== null &&
        !n.flags.includes('duplicate_place') &&
        Math.abs(new Date(n.captured_at).getTime() - Date.parse(v.capturedAt)) <= DUP_PLACE_MS &&
        distanceM({ lat: v.lat, lng: v.lng }, { lat: n.lat, lng: n.lng }) <= DUP_PLACE_M,
    )
    if (others.length) {
      await tx.execute(sql`
        UPDATE admission_visits SET flags = array_append(flags, 'duplicate_place')
         WHERE id = ANY(${sql.param(others.map((o) => o.id))}::uuid[])`)
    }
  }

  const visitId = orderedUuidv7(now.getTime())
  await tx.execute(sql`
    INSERT INTO admission_visits (id, school_id, lead_id, visited_by, client_id, device_id, photo_key, consent_given,
           consent_parent_name, consent_version, consent_lang, lat, lng, accuracy_m, location_at, captured_at,
           received_at, mock_location, outcome, note, next_follow_up, flags)
    VALUES (${visitId}::uuid, ${schoolId}::uuid, ${leadId}::uuid, ${me}::uuid, ${v.clientId}::uuid, ${deviceId},
           ${photoKey}, ${v.consent.given}, ${v.consent.given ? v.consent.parentName : null}, ${v.consent.version},
           ${v.consent.lang}, ${v.lat}, ${v.lng}, ${v.accuracyM}, ${v.locationAt}::timestamptz,
           ${v.capturedAt}::timestamptz, ${now}, ${v.mockLocation}, ${v.outcome}, ${v.note ?? null},
           ${v.nextFollowUp ?? null}::date, ${sql.param(flags)}::text[])`)

  // 5. The stage (New → Contacted, never back, never further) and the follow-up.
  const { rows: stageRows } = await tx.execute<{ stage: EnquiryStage; owner_id: string | null }>(
    sql`SELECT stage, owner_id FROM admission_leads WHERE id = ${leadId}::uuid`,
  )
  const stage = stageRows[0]!.stage
  const next = stageAfterVisit(stage)
  const mine = stageRows[0]!.owner_id === me
  if (next !== stage || (mine && v.nextFollowUp)) {
    await tx.execute(sql`
      UPDATE admission_leads SET stage = ${next},
             next_follow_up = ${mine && v.nextFollowUp ? sql`${v.nextFollowUp}::date` : sql`next_follow_up`},
             updated_at = ${now}
       WHERE id = ${leadId}::uuid`)
    if (!leadAction && next !== stage) leadAction = 'admission_lead.stage'
  }
  const [after] = await leadsByIds(scope, [leadId])
  if (leadAction) {
    await audit(scope, ctx, leadAction, { type: 'admission_lead', id: leadId }, before, leadAuditView(after!))
  }
  await audit(scope, ctx, 'admission_visit.create', { type: 'admission_visit', id: visitId }, null, {
    leadId,
    outcome: v.outcome,
    hasPhoto: photoKey !== null,
    consentGiven: v.consent.given,
    flags,
    ...(access === 'before_switch_off' ? { acceptedAfterSwitchOff: true } : {}),
  })

  const [row] = await visitRows(scope, sql`v.id = ${visitId}::uuid`, 'asc')
  const lead = after!.ownerId === me ? after! : readOnlyLead(after!)
  return {
    result: { lead, visit: toApiVisit(row!, true), duplicateOwnerName: otherOwner(after!, me), reopened },
    replay: false,
  }
}
