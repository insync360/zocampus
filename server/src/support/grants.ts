// Support access grants (Prompt 33, BILL-5): asking, break-glass, deciding, revoking and ending. shared/support.ts has
// the rules; migration 0031 enforces the ones that matter most again (who may write which column, 60 minutes at most,
// a decision made once, break-glass for an owner only).
//
// Two sides, two database roles:
//   the platform console (platform_app, PlatformTx)   requestAccess, openBreakGlass, endGrant, grantForEntry, listGrants
//   the school (app_user, SchoolScope)                listSchoolGrants, decideGrant, revokeGrant
// Every step is written to the school's audit log and, for the platform's own steps, to platform_audit as well.
import { sql } from 'drizzle-orm'
import {
  BREAK_GLASS_REASON_MIN,
  SUPPORT_REQUEST_TTL_HOURS,
  supportGrantStatus,
  type SupportAccessMinutes,
  type SupportGrantDto,
  type SupportGrantKind,
} from '@shared/support'
import { isLifecycleState, isReadOnly } from '@shared/lifecycle'
import { audit, type AuditContext } from '../audit/audit'
import { SIGN_IN_STATES } from '../auth/school-context'
import type { PlatformTx, SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { writeSupportAudit } from './audit'
import { noticeSupportAccess, type SupportAccessNotice } from './notify'

interface GrantRow extends Record<string, unknown> {
  id: string
  school_id: string
  kind: SupportGrantKind
  requested_by: string
  requested_by_name: string
  requested_by_role: 'owner' | 'support'
  reason: string
  requested_minutes: number
  requested_at: Date
  request_expires_at: Date
  decision: 'granted' | 'declined' | null
  decided_at: Date | null
  decided_by_name: string | null
  granted_minutes: number | null
  expires_at: Date | null
  revoked_at: Date | null
  revoked_by_name: string | null
  ended_at: Date | null
  school_name?: string
  school_subdomain?: string
}

const COLUMNS = sql`g.id, g.school_id, g.kind, g.requested_by, g.requested_by_name, g.requested_by_role, g.reason,
  g.requested_minutes, g.requested_at, g.request_expires_at, g.decision, g.decided_at, g.decided_by_name,
  g.granted_minutes, g.expires_at, g.revoked_at, g.revoked_by_name, g.ended_at`

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null)

function toDto(r: GrantRow, now: Date): SupportGrantDto {
  const facts = {
    decision: r.decision,
    requestExpiresAt: new Date(r.request_expires_at).toISOString(),
    expiresAt: iso(r.expires_at),
    revokedAt: iso(r.revoked_at),
    endedAt: iso(r.ended_at),
  }
  return {
    id: r.id,
    kind: r.kind,
    status: supportGrantStatus(facts, now),
    reason: r.reason,
    requestedMinutes: r.requested_minutes,
    requestedBy: { id: r.requested_by, name: r.requested_by_name, role: r.requested_by_role },
    requestedAt: new Date(r.requested_at).toISOString(),
    requestExpiresAt: facts.requestExpiresAt,
    decidedAt: iso(r.decided_at),
    decidedBy: r.decided_by_name,
    grantedMinutes: r.granted_minutes,
    expiresAt: facts.expiresAt,
    revokedAt: facts.revokedAt,
    revokedBy: r.revoked_by_name,
    endedAt: facts.endedAt,
    ...(r.school_name && r.school_subdomain
      ? { school: { id: r.school_id, name: r.school_name, subdomain: r.school_subdomain } }
      : {}),
  }
}

// ── The platform console ────────────────────────────────────────────────────────────────────────────────────────────

export interface PlatformActor {
  platformUserId: string
  requestId: string
  now: Date
}

interface TeamMember {
  id: string
  name: string
  role: 'owner' | 'support'
}

async function teamMember(tx: PlatformTx, id: string): Promise<TeamMember> {
  const { rows } = await tx.execute<{ id: string; name: string; role: 'owner' | 'support' }>(
    sql`SELECT id, name, role FROM platform_users WHERE id = ${id} AND disabled_at IS NULL`,
  )
  const member = rows[0]
  if (!member) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return member
}

async function platformAudit(
  tx: PlatformTx,
  actor: PlatformActor,
  action: string,
  grant: { id: string; schoolId: string },
  after: Record<string, unknown>,
  reason: string | null,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, reason,
                                request_id)
    VALUES (gen_random_uuid(), 'platform', 'platform', ${actor.platformUserId}, ${action}, 'support_access', ${grant.id},
            ${grant.schoolId}, ${JSON.stringify(after)}::jsonb, ${reason}, ${actor.requestId.slice(0, 128)})`)
}

/** Both logs: the school's own, and the platform's. */
async function auditBoth(
  tx: PlatformTx,
  actor: PlatformActor,
  action: string,
  grant: { id: string; schoolId: string },
  detail: Record<string, unknown>,
  reason: string | null = null,
): Promise<void> {
  await writeSupportAudit(tx, {
    schoolId: grant.schoolId,
    platformUserId: actor.platformUserId,
    action,
    grantId: grant.id,
    detail: reason ? { ...detail, reason } : detail,
    requestId: actor.requestId,
  })
  await platformAudit(tx, actor, action, grant, detail, reason)
}

/** The school a request is about, locked so two requests for it are decided one after the other. */
async function schoolForRequest(
  tx: PlatformTx,
  schoolId: string,
  kind: SupportGrantKind,
): Promise<{ id: string; name: string; subdomain: string }> {
  const { rows } = await tx.execute<{ id: string; name: string; subdomain: string; lifecycle_state: string }>(
    // NO KEY: two requests for one school wait for each other, but the school's own inserts (which only need its
    // key to exist) don't wait for them.
    sql`SELECT id, name, subdomain, lifecycle_state FROM schools WHERE id = ${schoolId} FOR NO KEY UPDATE`,
  )
  const school = rows[0]
  if (!school) throw new AppError('not_found', 'No such school.')
  if (!SIGN_IN_STATES.has(school.lifecycle_state)) {
    throw new AppError(
      'conflict',
      'This school is not open (it is in Draft or Offboarded), so there is nothing to view.',
    )
  }
  // A suspended school is read-only for its own people: its admin can decline or revoke, never grant. Asking would
  // only leave a request nobody can say yes to.
  if (kind === 'consent' && isLifecycleState(school.lifecycle_state) && isReadOnly(school.lifecycle_state)) {
    throw new AppError(
      'conflict',
      'This school is suspended, so its admin can’t grant access. Only the platform owner can open it, without consent.',
      { details: { reason: 'school_read_only' } },
    )
  }
  return { id: school.id, name: school.name, subdomain: school.subdomain }
}

/** One open request or access per team member and school at a time. */
async function refuseIfOpen(tx: PlatformTx, schoolId: string, member: TeamMember, now: Date): Promise<void> {
  const { rows } = await tx.execute<GrantRow>(
    sql`SELECT ${COLUMNS} FROM support_grants g
         WHERE g.school_id = ${schoolId} AND g.requested_by = ${member.id} AND g.revoked_at IS NULL
           AND g.ended_at IS NULL AND g.decision IS DISTINCT FROM 'declined'
         ORDER BY g.requested_at DESC LIMIT 5`,
  )
  const open = rows.map((r) => toDto(r, now)).find((g) => g.status === 'pending' || g.status === 'active')
  if (open) {
    throw new AppError(
      'conflict',
      open.status === 'active'
        ? 'You already have access to this school. Use it, or end it first.'
        : 'You have already asked this school. Wait for its answer, or withdraw the request first.',
      { details: { grantId: open.id, status: open.status } },
    )
  }
}

export interface NewGrant {
  grant: SupportGrantDto
  school: { id: string; name: string; subdomain: string }
  /** The school was told in this same transaction; its pushes and emails go out after the commit. */
  notice: SupportAccessNotice
}

/** A team member asks to view a school. The school's admin decides (decideGrant). */
export async function requestAccess(
  tx: PlatformTx,
  actor: PlatformActor,
  input: { schoolId: string; reason: string; minutes: SupportAccessMinutes },
): Promise<NewGrant> {
  const member = await teamMember(tx, actor.platformUserId)
  const school = await schoolForRequest(tx, input.schoolId, 'consent')
  await refuseIfOpen(tx, school.id, member, actor.now)
  const id = uuidv7(actor.now.getTime())
  const lapses = new Date(actor.now.getTime() + SUPPORT_REQUEST_TTL_HOURS * 3_600_000 - 1000)
  const { rows } = await tx.execute<GrantRow>(sql`
    INSERT INTO support_grants AS g (id, school_id, kind, requested_by, requested_by_name, requested_by_role, reason,
                                     requested_minutes, requested_at, request_expires_at)
    VALUES (${id}, ${school.id}, 'consent', ${member.id}, ${member.name}, ${member.role}, ${input.reason},
            ${input.minutes}, ${actor.now.toISOString()}::timestamptz, ${lapses.toISOString()}::timestamptz)
    RETURNING ${COLUMNS}`)
  await auditBoth(
    tx,
    actor,
    'support.access_requested',
    { id, schoolId: school.id },
    { supportUser: member.name, minutes: input.minutes },
    input.reason,
  )
  const notice = await noticeSupportAccess(
    tx,
    actor.now,
    { id, schoolId: school.id, schoolName: school.name, requestedByName: member.name, minutes: input.minutes },
    false,
  )
  return { grant: { ...toDto(rows[0]!, actor.now), school }, school, notice }
}

/**
 * The platform owner opens access without the school's consent. Owner only (here, and again in the database);
 * `confirm` must be the school's subdomain, typed out; the reason is what the school reads.
 */
export async function openBreakGlass(
  tx: PlatformTx,
  actor: PlatformActor,
  input: { schoolId: string; reason: string; minutes: SupportAccessMinutes; confirm: string },
): Promise<NewGrant> {
  const member = await teamMember(tx, actor.platformUserId)
  if (member.role !== 'owner') {
    throw new AppError('forbidden', 'Only the platform owner can open access without the school’s consent.')
  }
  if (input.reason.trim().length < BREAK_GLASS_REASON_MIN) {
    throw new AppError(
      'bad_request',
      `Say why in at least ${BREAK_GLASS_REASON_MIN} characters: the school reads this.`,
    )
  }
  const school = await schoolForRequest(tx, input.schoolId, 'break_glass')
  if (input.confirm.trim().toLowerCase() !== school.subdomain) {
    throw new AppError('bad_request', `Type the school's address name (${school.subdomain}) to confirm.`)
  }
  await refuseIfOpen(tx, school.id, member, actor.now)
  const id = uuidv7(actor.now.getTime())
  const at = actor.now.toISOString()
  const expires = new Date(actor.now.getTime() + input.minutes * 60_000).toISOString()
  const { rows } = await tx.execute<GrantRow>(sql`
    INSERT INTO support_grants AS g (id, school_id, kind, requested_by, requested_by_name, requested_by_role, reason,
                                     requested_minutes, requested_at, request_expires_at, decision, decided_at,
                                     granted_minutes, expires_at)
    VALUES (${id}, ${school.id}, 'break_glass', ${member.id}, ${member.name}, 'owner', ${input.reason},
            ${input.minutes}, ${at}::timestamptz, ${at}::timestamptz + interval '1 hour', 'granted', ${at}::timestamptz,
            ${input.minutes}, ${expires}::timestamptz)
    RETURNING ${COLUMNS}`)
  await auditBoth(
    tx,
    actor,
    'support.break_glass',
    { id, schoolId: school.id },
    { supportUser: member.name, minutes: input.minutes, breakGlass: true, expiresAt: expires },
    input.reason,
  )
  // In this transaction: no access without consent exists unless the school's bell items were written with it.
  const notice = await noticeSupportAccess(
    tx,
    actor.now,
    { id, schoolId: school.id, schoolName: school.name, requestedByName: member.name, minutes: input.minutes },
    true,
  )
  return { grant: { ...toDto(rows[0]!, actor.now), school }, school, notice }
}

async function grantForPlatform(tx: PlatformTx, id: string, lock: boolean): Promise<GrantRow> {
  const { rows } = await tx.execute<GrantRow>(
    sql`SELECT ${COLUMNS}, s.name AS school_name, s.subdomain AS school_subdomain
          FROM support_grants g JOIN schools s ON s.id = g.school_id
         WHERE g.id = ${id} ${lock ? sql`FOR UPDATE OF g` : sql``}`,
  )
  const row = rows[0]
  if (!row) throw new AppError('not_found', 'No such access request.')
  return row
}

/**
 * The team member withdraws a request or ends an access early (their own; the owner may end anyone's). Its support
 * sessions stop with it.
 */
export async function endGrant(tx: PlatformTx, actor: PlatformActor, id: string): Promise<SupportGrantDto> {
  const member = await teamMember(tx, actor.platformUserId)
  const row = await grantForPlatform(tx, id, true)
  if (row.requested_by !== member.id && member.role !== 'owner') {
    throw new AppError('forbidden', 'Only the person who asked, or the platform owner, can end this.')
  }
  const status = toDto(row, actor.now).status
  if (status !== 'pending' && status !== 'active') return toDto(row, actor.now)
  const at = actor.now.toISOString()
  await tx.execute(sql`UPDATE support_grants SET ended_at = ${at}::timestamptz WHERE id = ${id} AND ended_at IS NULL`)
  await tx.execute(
    sql`UPDATE support_sessions SET revoked_at = ${at}::timestamptz
         WHERE school_id = ${row.school_id} AND grant_id = ${id} AND revoked_at IS NULL`,
  )
  await auditBoth(
    tx,
    actor,
    status === 'pending' ? 'support.request_withdrawn' : 'support.access_ended',
    { id, schoolId: row.school_id },
    { supportUser: member.name },
  )
  return toDto(await grantForPlatform(tx, id, false), actor.now)
}

/**
 * The caller's own grant, live right now, for opening the support view. Locked: a revocation in flight is waited for
 * and then seen. Anything else is refused with what happened to it.
 */
export async function grantForEntry(
  tx: PlatformTx,
  actor: PlatformActor,
  id: string,
): Promise<{ id: string; schoolId: string; subdomain: string; expiresAt: Date; member: TeamMember }> {
  const member = await teamMember(tx, actor.platformUserId)
  const row = await grantForPlatform(tx, id, true)
  if (row.requested_by !== member.id) {
    throw new AppError('forbidden', 'Only the person this access was given to can use it.')
  }
  if (row.kind === 'break_glass' && member.role !== 'owner') {
    throw new AppError('forbidden', 'Only the platform owner can use an access opened without consent.')
  }
  const status = toDto(row, actor.now).status
  if (status !== 'active' || !row.expires_at) {
    throw new AppError('conflict', 'This access is not active.', { details: { status } })
  }
  await platformAudit(
    tx,
    actor,
    'support.view_opened',
    { id, schoolId: row.school_id },
    { supportUser: member.name },
    null,
  )
  return {
    id,
    schoolId: row.school_id,
    subdomain: row.school_subdomain!,
    expiresAt: new Date(row.expires_at),
    member,
  }
}

/** The console's list: every school's, or one school's; the newest first. */
export async function listGrants(
  tx: PlatformTx,
  filter: { schoolId?: string; limit: number },
  now: Date,
): Promise<SupportGrantDto[]> {
  const { rows } = await tx.execute<GrantRow>(
    sql`SELECT ${COLUMNS}, s.name AS school_name, s.subdomain AS school_subdomain
          FROM support_grants g JOIN schools s ON s.id = g.school_id
         WHERE ${filter.schoolId ? sql`g.school_id = ${filter.schoolId}` : sql`true`}
         ORDER BY g.requested_at DESC, g.id DESC
         LIMIT ${filter.limit}`,
  )
  return rows.map((r) => toDto(r, now))
}

// ── The school ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SchoolDecider {
  userId: string
  name: string
}

/** Settings → Support access: every request and access this school has had, newest first. */
export async function listSchoolGrants({ tx }: SchoolScope, now: Date, limit = 100): Promise<SupportGrantDto[]> {
  const { rows } = await tx.execute<GrantRow>(
    sql`SELECT ${COLUMNS} FROM support_grants g ORDER BY g.requested_at DESC, g.id DESC LIMIT ${limit}`,
  )
  return rows.map((r) => toDto(r, now))
}

async function schoolGrant({ tx }: SchoolScope, id: string): Promise<GrantRow> {
  const { rows } = await tx.execute<GrantRow>(
    sql`SELECT ${COLUMNS} FROM support_grants g WHERE g.id = ${id} FOR UPDATE`,
  )
  const row = rows[0]
  // Another school's grant is not there at all (row-level security).
  if (!row) throw new AppError('not_found', 'No such support access request.')
  return row
}

/**
 * The school's admin grants a waiting request, for 15, 30 or 60 minutes from now, or declines it. Only a request
 * still waiting on the clock can be decided: not one already answered, withdrawn or lapsed.
 */
export async function decideGrant(
  scope: SchoolScope,
  ctx: AuditContext,
  decider: SchoolDecider,
  id: string,
  decision: { grant: SupportAccessMinutes } | 'decline',
  now: Date,
): Promise<SupportGrantDto> {
  const row = await schoolGrant(scope, id)
  const before = toDto(row, now)
  if (before.status !== 'pending') {
    throw new AppError('conflict', 'This request is no longer waiting for an answer.', {
      details: { status: before.status },
    })
  }
  const at = now.toISOString()
  if (decision === 'decline') {
    await scope.tx.execute(sql`
      UPDATE support_grants SET decision = 'declined', decided_at = ${at}::timestamptz, decided_by = ${decider.userId},
                                decided_by_name = ${decider.name}
       WHERE id = ${id}`)
  } else {
    const expires = new Date(now.getTime() + decision.grant * 60_000).toISOString()
    await scope.tx.execute(sql`
      UPDATE support_grants SET decision = 'granted', decided_at = ${at}::timestamptz, decided_by = ${decider.userId},
                                decided_by_name = ${decider.name}, granted_minutes = ${decision.grant},
                                expires_at = ${expires}::timestamptz
       WHERE id = ${id}`)
  }
  const after = toDto(await schoolGrant(scope, id), now)
  await audit(
    scope,
    ctx,
    decision === 'decline' ? 'support.access_declined' : 'support.access_granted',
    { type: 'support_access', id },
    { status: before.status },
    {
      status: after.status,
      supportUser: after.requestedBy.name,
      ...(decision === 'decline' ? {} : { minutes: after.grantedMinutes, expiresAt: after.expiresAt }),
    },
  )
  return after
}

/**
 * The school ends an access at once. The grant is marked revoked and its support sessions with it; the very next
 * request of the support view is refused (every request reads the grant again). Revoking a request still waiting
 * declines it.
 */
export async function revokeGrant(
  scope: SchoolScope,
  ctx: AuditContext,
  decider: SchoolDecider,
  id: string,
  now: Date,
): Promise<SupportGrantDto> {
  const row = await schoolGrant(scope, id)
  const before = toDto(row, now)
  if (before.status === 'pending') return decideGrant(scope, ctx, decider, id, 'decline', now)
  if (before.status !== 'active') {
    // Already over: nothing to revoke, and saying so twice is not an error.
    return before
  }
  const at = now.toISOString()
  await scope.tx.execute(sql`
    UPDATE support_grants SET revoked_at = ${at}::timestamptz, revoked_by = ${decider.userId},
                              revoked_by_name = ${decider.name}
     WHERE id = ${id} AND revoked_at IS NULL`)
  await scope.tx.execute(
    sql`UPDATE support_sessions SET revoked_at = ${at}::timestamptz WHERE grant_id = ${id} AND revoked_at IS NULL`,
  )
  const after = toDto(await schoolGrant(scope, id), now)
  await audit(
    scope,
    ctx,
    'support.access_revoked',
    { type: 'support_access', id },
    { status: before.status },
    { status: after.status, supportUser: after.requestedBy.name },
  )
  return after
}
