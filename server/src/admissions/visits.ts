// Recording admissions visits (native app Phase 4, lane A2): a field person's proof of a visit to a family, sent from the
// app's outbox. The contract is shared/admissions-field.ts; the routes are routes/admissions-visits.ts; reading is
// visit-reads.ts. Every function runs in the request's school transaction (RLS).
//
// POST /visits, in one transaction:
//   1. The same visit twice (its client_id: the outbox item's id) is one row: a replay answers with the first visit.
//   0. The fix must prove the visit (fixProblem: 422 bad_fix) and the consent must be to a text that exists.
//   2. The family: the lead named by id (unless it is the visitor's or they visited it before, its phone must be the
//      body's: 422 lead_phone_mismatch, also when no phone is sent; an id with no lead is 404 when the body has no
//      family to fall back on; the details may be left out by id; by id, only the
//      visitor's own lead can be reopened or taken), else the one for (admission year from
//      defaultAdmissionYear(capturedAt), phone), under the family's advisory lock (two people adding the same family at
//      once get one lead):
//        none            → a new lead, source field, owned by the visitor;
//        Lost            → reopened: New, "Reopened", owned by the visitor;
//        the visitor's   → the visit is added;
//        unassigned      → the visitor takes it (audited as an assign), unless it is Admitted;
//        someone else's  → the visit is added, the owner stays, and the answer names them ("already with Ravi"); the
//                          lead shows "visited by another person" to the office.
//      A visitor whose switch went off after the visit was captured (accepted, see visitAccess) takes nothing: new and
//      reopened leads are left unassigned, as the switch-off left their other leads.
//   3. The photo, if any, must be the visitor's own upload (photos.ts).
//   4. The flags (visitFlags): late upload, clock ahead, mock location, duplicate place (which marks the other visit too),
//      and after switch-off (accepted from a switched-off sender: the phone's clock is trusted for the cut-off, so the
//      office sees every such visit; one received more than LATE_UPLOAD_MS after capture is also late_upload, as any).
//   5. stageAfterVisit: a New lead becomes Contacted (audited); the visit's next follow-up becomes the lead's when the
//      lead is the visitor's.
// The answer carries the whole lead when it is the visitor's, else ApiLeadReadOnly (visit-reads.ts).
// Never logged: phones, names, coordinates (src/lib/redact.ts masks lat/lng keys as well).
import { sql } from 'drizzle-orm'
import {
  CONSENT_VERSION,
  defaultAdmissionYear,
  fixProblem,
  DUP_PLACE_M,
  DUP_PLACE_MS,
  distanceM,
  stageAfterVisit,
  visitFlags,
  type ApiLead,
  type ApiLeadReadOnly,
  type ConsentLang,
  type EnquiryStage,
  type VisitFlag,
  type VisitLeadInput,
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
import { iso, readOnlyLead, toApiVisit, visitRows } from './visit-reads'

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

const forbidden = () => new AppError('forbidden', "You don't have permission to do that.")

/**
 * The switch-off rule (Review Focus 2): someone who records visits now may send any visit; someone whose switch went
 * off may still send a visit captured before it went off (the phone was offline), else 403 field_access_removed;
 * someone who never recorded visits gets 403 forbidden.
 */
export function visitAccess(visitor: Visitor, capturedAt: Date): 'field' | 'before_switch_off' {
  if (visitor.fieldNow) return 'field'
  if (!visitor.offAt) throw forbidden()
  if (capturedAt.getTime() < visitor.offAt.getTime()) return 'before_switch_off'
  throw accessRemoved()
}

/**
 * An upload ticket: for someone who records visits now, or whose switch went off (a visit captured before the
 * switch-off may still need its photo uploaded, or uploaded again after 409 photo_missing). Someone who never recorded
 * visits: 403 forbidden. Uploads no visit names are swept after ORPHAN_PHOTO_DAYS (retention.ts).
 */
export function uploadAccess(visitor: Visitor): void {
  if (visitor.fieldNow || visitor.offAt) return
  throw forbidden()
}

// ── Recording ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface VisitBody {
  /** A new family in full, or a lead by id with its details optional (shared VisitLeadInput). */
  lead: VisitLeadInput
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
async function leadForVisitor(scope: SchoolScope, staffId: string, lead: ApiLead): Promise<ApiLead | ApiLeadReadOnly> {
  return lead.ownerId === staffId ? lead : readOnlyLead(scope, lead, staffId)
}

/** 422 bad_fix when the location can't prove the visit; 400 for a consent text that doesn't exist. */
function checkProof(v: VisitBody['visit']): void {
  const problem = fixProblem({ accuracyM: v.accuracyM, locationAt: Date.parse(v.locationAt) }, Date.parse(v.capturedAt))
  if (problem) {
    throw new AppError('bad_fix', 'The location was not accurate or recent enough to prove the visit.', {
      details: { problem },
    })
  }
  if (v.consent.version !== CONSENT_VERSION) {
    throw new AppError('validation_failed', 'That consent text is not one the school shows.', {
      details: [{ path: 'visit.consent.version', code: 'custom', message: `must be ${CONSENT_VERSION}` }],
    })
  }
}

/** The body's family when it carries all a new lead needs (always without an id; by id, only when every detail came). */
function newFamily(lead: VisitBody['lead']) {
  const { childName, classApplying, parentName, phone } = lead
  if (childName === undefined || classApplying === undefined || parentName === undefined || phone === undefined)
    return null
  return { ...lead, childName, classApplying, parentName, phone }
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
  checkProof(v)
  const me = visitor.staffId

  // 1. Once per outbox item.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`admission_visit:${schoolId}:${v.clientId}`}, 0))`,
  )
  const [prior] = await visitRows(scope, sql`v.client_id = ${v.clientId}::uuid`, 'asc')
  if (prior) {
    if (prior.visited_by !== me) throw new AppError('conflict', 'That visit id belongs to another visit.')
    const [current] = await leadsByIds(scope, [prior.lead_id])
    if (!current) throw new AppError('not_found', 'No such lead.')
    const lead = await leadForVisitor(scope, me, current)
    return {
      result: { lead, visit: toApiVisit(prior, true), duplicateOwnerName: otherOwner(current, me), reopened: false },
      replay: true,
    }
  }

  // 3 (first, so nothing is written for a photo that hasn't arrived).
  const photoKey = v.photoUploadId ? await verifiedVisitPhoto(scope, me, v.photoUploadId, deps.files) : null

  // 2. The family.
  const now = deps.clock.now()
  const owner = access === 'field' ? me : null
  let target: (Existing & { byId?: boolean }) | undefined
  const lead = input.lead
  if (lead.id !== undefined) {
    const { rows } = await tx.execute<Existing & { phone_e164: string; visited: boolean }>(sql`
      SELECT l.id, l.stage, l.owner_id, o.name AS owner_name, l.phone_e164,
             EXISTS (SELECT 1 FROM admission_visits v WHERE v.school_id = l.school_id AND v.lead_id = l.id
                        AND v.visited_by = ${me}::uuid) AS visited
        FROM admission_leads l LEFT JOIN staff o ON o.school_id = l.school_id AND o.id = l.owner_id
       WHERE l.id = ${lead.id}::uuid AND l.anonymised_at IS NULL
       FOR UPDATE OF l`)
    const byId = rows[0]
    // The phone proves the visitor found this family. Their own lead, or one they visited before, needs no proof: the
    // office may have corrected its phone while the visit sat in the outbox. Anyone else must send it (an id alone is
    // no proof).
    if (byId && byId.owner_id !== me && !byId.visited && byId.phone_e164 !== lead.phone) {
      throw new AppError('lead_phone_mismatch', 'That phone number is not this family’s.')
    }
    if (byId) target = { ...byId, byId: true }
  }
  if (!target) {
    const f = newFamily(lead)
    // Named by id alone, and no such lead (anonymised, or never there): nothing to add the visit to.
    if (!f) throw new AppError('not_found', 'No such lead.')
    const year = defaultAdmissionYear(captured)
    await lockFamily(scope, year, f.phone)
    target = await familyLead(scope, year, f.phone)
    if (!target) {
      const id = orderedUuidv7(now.getTime())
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
  target: (Existing & { byId?: boolean }) | { id: string; created: true },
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
    // Named by id, only the visitor's own lead changes hands or reopens (an id is no proof of finding the family).
    const mayTake = !target.byId || target.owner_id === me
    if (target.stage === 'lost' && mayTake) {
      // A visit by id alone keeps the lead's own details.
      const f = input.lead
      await tx.execute(sql`
        UPDATE admission_leads SET stage = 'new', reopened = true, lost_reason = NULL, owner_id = ${owner}::uuid,
               child_name = coalesce(${f.childName ?? null}, child_name),
               class_applying = coalesce(${f.classApplying ?? null}, class_applying),
               parent_name = coalesce(${f.parentName ?? null}, parent_name),
               area = coalesce(${f.area ?? null}, area), pin_code = coalesce(${f.pinCode ?? null}, pin_code),
               address = coalesce(${f.address ?? null}, address),
               current_school = coalesce(${f.currentSchool ?? null}, current_school), updated_at = ${now}
         WHERE id = ${leadId}::uuid`)
      reopened = true
      leadAction = 'admission_lead.reopen'
    } else if (target.owner_id === null && owner && target.stage !== 'admitted' && mayTake) {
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
    {
      capturedAt: v.capturedAt,
      receivedAt: now,
      mockLocation: v.mockLocation,
      lat: v.lat,
      lng: v.lng,
      leadId,
      afterSwitchOff: access === 'before_switch_off',
    },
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
  const lead = await leadForVisitor(scope, me, after!)
  return {
    result: { lead, visit: toApiVisit(row!, true), duplicateOwnerName: otherOwner(after!, me), reopened },
    replay: false,
  }
}
