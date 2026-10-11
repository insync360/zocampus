// Incidents and planned maintenance (Prompt 33, BILL-6): what the platform owner tells schools, and where it shows.
//
//   publicStatus          GET /api/status: anyone, no sign-in. Only notices for EVERY school (audience 'all'), and of
//                         those only what a notice says: its title, status, times and updates. Never a school, a
//                         count, an author or a version. Read as app_user with no school set, where row-level
//                         security (migration 0031) shows nothing but audience 'all' anyway; the SQL says so too.
//   schoolNotices         GET /api/v1/notices: the banners for one school (a notice for every school, or one that
//                         names this school), while shared/support.ts noticeShowsBanner holds on the injected clock.
//   listPlatformNotices, createNotice, addNoticeUpdate
//                         the platform console (platform_app). Writing is the owner's alone; every write is audited
//                         in platform_audit.
//
// A notice's history is its rows in platform_notice_updates (append-only): the first is what was said when it was
// created, each later one a new status with what to tell people.
import { sql, type SQL } from 'drizzle-orm'
import {
  isNoticeStatusOf,
  maintenanceOverran,
  NOTICE_FINISHED,
  noticeShowsBanner,
  overallStatus,
  STATUS_HISTORY_DAYS,
  type CreateNoticeRequest,
  type IncidentImpact,
  type NoticeKind,
  type NoticeStatus,
  type NoticeUpdateRequest,
  type PlatformNoticeDto,
  type PublicNotice,
  type PublicStatus,
} from '@shared/support'
import type { Database } from '../db/pool'
import type { PlatformTx, SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { orderedUuidv7, uuidv7 } from '../lib/uuid'
import { requireOwner } from '../platform/onboarding'

/** The most finished notices the public page lists. */
export const STATUS_HISTORY_MAX = 20
/** The most schools one notice names. */
export const NOTICE_SCHOOLS_MAX = 50

const FINISHED = sql`('resolved', 'completed', 'cancelled')`

interface NoticeRow extends Record<string, unknown> {
  id: string
  kind: NoticeKind
  title: string
  status: NoticeStatus
  impact: IncidentImpact | null
  audience: 'all' | 'schools'
  starts_at: Date
  ends_at: Date | null
  created_at: Date
  created_by_name?: string
}

interface UpdateRow extends Record<string, unknown> {
  notice_id: string
  status: NoticeStatus
  body: string
  created_at: Date
}

/** Anything that runs one statement: the app_user database, a school transaction or a platform transaction. */
type Reader = Pick<Database, 'execute'>

const iso = (d: Date) => new Date(d).toISOString()

const NOTICE_COLUMNS = sql`n.id, n.kind, n.title, n.status, n.impact, n.audience, n.starts_at, n.ends_at, n.created_at`

/** Each notice's updates, newest first. */
async function updatesOf(db: Reader, ids: readonly string[]): Promise<Map<string, PublicNotice['updates']>> {
  const byNotice = new Map<string, PublicNotice['updates']>()
  if (!ids.length) return byNotice
  const { rows } = await db.execute<UpdateRow>(
    sql`SELECT u.notice_id, u.status, u.body, u.created_at FROM platform_notice_updates u
         WHERE u.notice_id = ANY(${sql.param([...ids])}::uuid[])
         ORDER BY u.created_at DESC, u.id DESC`,
  )
  for (const u of rows) {
    const list = byNotice.get(u.notice_id) ?? []
    list.push({ status: u.status, body: u.body, at: iso(u.created_at) })
    byNotice.set(u.notice_id, list)
  }
  return byNotice
}

/** A notice as anyone may see it: exactly these fields. */
function toPublic(r: NoticeRow, updates: PublicNotice['updates']): PublicNotice {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    status: r.status,
    impact: r.impact,
    startsAt: iso(r.starts_at),
    endsAt: r.ends_at ? iso(r.ends_at) : null,
    updates,
  }
}

async function publicNotices(db: Reader, where: SQL, order: SQL, limit: number): Promise<PublicNotice[]> {
  const { rows } = await db.execute<NoticeRow>(
    sql`SELECT ${NOTICE_COLUMNS} FROM platform_notices n WHERE ${where} ORDER BY ${order} LIMIT ${limit}`,
  )
  const updates = await updatesOf(
    db,
    rows.map((r) => r.id),
  )
  return rows.map((r) => toPublic(r, updates.get(r.id) ?? []))
}

/** GET /api/status. `db` is the app_user database with no school set. */
export async function publicStatus(db: Database, now: Date): Promise<PublicStatus> {
  const since = new Date(now.getTime() - STATUS_HISTORY_DAYS * 24 * 3_600_000).toISOString()
  const open = await publicNotices(
    db,
    sql`n.audience = 'all' AND n.status NOT IN ${FINISHED}`,
    // Incidents first, then the newest: a pile of stale windows can never push an open incident off the page.
    sql`(n.kind = 'incident') DESC, n.starts_at DESC, n.id DESC`,
    50,
  )
  // Finished when its last update says so.
  const history = await publicNotices(
    db,
    sql`n.audience = 'all' AND n.status IN ${FINISHED}
        AND (SELECT max(u.created_at) FROM platform_notice_updates u WHERE u.notice_id = n.id) >= ${since}::timestamptz`,
    sql`(SELECT max(u.created_at) FROM platform_notice_updates u WHERE u.notice_id = n.id) DESC, n.id DESC`,
    STATUS_HISTORY_MAX,
  )
  const current = open.filter(
    (n) => n.kind === 'incident' || (n.status === 'in_progress' && !maintenanceOverran(n, now)),
  )
  // A window nobody closed is not "upcoming" once its planned end has passed.
  const upcoming = open.filter(
    (n) => n.kind === 'maintenance' && n.status === 'scheduled' && (!n.endsAt || Date.parse(n.endsAt) > now.getTime()),
  )
  return { overall: overallStatus(current), current, upcoming, history, updatedAt: now.toISOString() }
}

/** GET /api/v1/notices: this school's banners. Row-level security limits the rows to 'all' and this school's. */
export async function schoolNotices({ tx }: SchoolScope, now: Date): Promise<PublicNotice[]> {
  const open = await publicNotices(
    tx,
    sql`n.status NOT IN ${FINISHED}`,
    sql`(n.kind = 'incident') DESC, n.starts_at DESC, n.id DESC`,
    50,
  )
  return open.filter((n) => noticeShowsBanner(n, now))
}

// ── The platform console ────────────────────────────────────────────────────────────────────────────────────────────

export interface NoticeActor {
  platformUserId: string
  requestId: string
  now: Date
}

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

async function platformNotices(tx: PlatformTx, where: SQL, limit: number): Promise<PlatformNoticeDto[]> {
  const { rows } = await tx.execute<NoticeRow>(
    sql`SELECT ${NOTICE_COLUMNS}, pu.name AS created_by_name
          FROM platform_notices n JOIN platform_users pu ON pu.id = n.created_by
         WHERE ${where}
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT ${limit}`,
  )
  const ids = rows.map((r) => r.id)
  const updates = await updatesOf(tx, ids)
  const named = new Map<string, { id: string; name: string }[]>()
  if (ids.length) {
    const { rows: schools } = await tx.execute<{ notice_id: string; id: string; name: string }>(
      sql`SELECT m.notice_id, s.id, s.name FROM platform_notice_schools m JOIN schools s ON s.id = m.school_id
           WHERE m.notice_id = ANY(${sql.param(ids)}::uuid[]) ORDER BY s.name, s.id`,
    )
    for (const s of schools) {
      const list = named.get(s.notice_id) ?? []
      list.push({ id: s.id, name: s.name })
      named.set(s.notice_id, list)
    }
  }
  return rows.map((r) => ({
    ...toPublic(r, updates.get(r.id) ?? []),
    audience: r.audience,
    schools: named.get(r.id) ?? [],
    createdBy: r.created_by_name ?? '',
    createdAt: iso(r.created_at),
  }))
}

/** GET /api/platform/support/notices: every notice, newest first. */
export function listPlatformNotices(tx: PlatformTx, limit = 200): Promise<PlatformNoticeDto[]> {
  return platformNotices(tx, sql`true`, limit)
}

async function noticeById(tx: PlatformTx, id: string): Promise<PlatformNoticeDto> {
  const [notice] = await platformNotices(tx, sql`n.id = ${id}`, 1)
  if (!notice) throw new AppError('not_found', 'No such notice.')
  return notice
}

async function auditNotice(tx: PlatformTx, actor: NoticeActor, action: string, n: PlatformNoticeDto): Promise<void> {
  const after = { kind: n.kind, title: n.title, status: n.status, audience: n.audience, schools: n.schools.length }
  await tx.execute(sql`
    INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, after, request_id)
    VALUES (gen_random_uuid(), 'platform', 'platform', ${actor.platformUserId}, ${action}, 'platform_notice', ${n.id},
            ${JSON.stringify(after)}::jsonb, ${actor.requestId.slice(0, 128)})`)
}

function instant(value: string | undefined, path: string): Date {
  const at = value ? Date.parse(value) : Number.NaN
  if (!Number.isFinite(at)) throw invalid(path, 'Give a date and time.')
  return new Date(at)
}

/**
 * POST /api/platform/support/notices (the owner only). An incident starts now, as "investigating"; maintenance has a
 * planned window that ends in the future, and is "scheduled" (or "in progress" if its start has passed). A notice is
 * for every school, or for the schools named (which keeps it off the public page).
 */
export async function createNotice(
  tx: PlatformTx,
  actor: NoticeActor,
  input: CreateNoticeRequest,
): Promise<PlatformNoticeDto> {
  await requireOwner(tx, actor.platformUserId, 'post an incident or maintenance notice')
  const { now } = actor
  let startsAt = now
  let endsAt: Date | null = null
  let status: NoticeStatus = 'investigating'
  let impact: IncidentImpact | null = null
  if (input.kind === 'incident') {
    if (!input.impact) throw invalid('impact', 'Say how bad it is: degraded, or an outage.')
    if (input.startsAt || input.endsAt) throw invalid('startsAt', 'An incident starts now; it has no planned window.')
    impact = input.impact
  } else {
    if (input.impact) throw invalid('impact', 'Planned maintenance has no impact level.')
    startsAt = instant(input.startsAt, 'startsAt')
    endsAt = instant(input.endsAt, 'endsAt')
    if (endsAt.getTime() <= startsAt.getTime()) throw invalid('endsAt', 'The window must end after it starts.')
    if (endsAt.getTime() <= now.getTime()) throw invalid('endsAt', 'The window has already ended.')
    status = startsAt.getTime() <= now.getTime() ? 'in_progress' : 'scheduled'
  }
  const schoolIds = [...new Set(input.schoolIds ?? [])]
  if (input.audience === 'all') {
    if (schoolIds.length) throw invalid('schoolIds', 'A notice for every school names none.')
  } else {
    if (!schoolIds.length) throw invalid('schoolIds', 'Choose the schools this notice is for.')
    if (schoolIds.length > NOTICE_SCHOOLS_MAX) {
      throw invalid('schoolIds', `Name at most ${NOTICE_SCHOOLS_MAX} schools, or make it for every school.`)
    }
    const { rows } = await tx.execute<{ id: string }>(
      sql`SELECT id FROM schools WHERE id = ANY(${sql.param(schoolIds)}::uuid[])`,
    )
    if (rows.length !== schoolIds.length) throw invalid('schoolIds', 'One of those schools does not exist.')
  }
  const id = uuidv7(now.getTime())
  const at = now.toISOString()
  await tx.execute(sql`
    INSERT INTO platform_notices (id, kind, title, status, impact, audience, starts_at, ends_at, created_by, created_at)
    VALUES (${id}, ${input.kind}, ${input.title}, ${status}, ${impact}, ${input.audience},
            ${startsAt.toISOString()}::timestamptz, ${endsAt ? endsAt.toISOString() : null}::timestamptz,
            ${actor.platformUserId}, ${at}::timestamptz)`)
  await tx.execute(sql`
    INSERT INTO platform_notice_updates (id, notice_id, status, body, created_by, created_at)
    VALUES (${orderedUuidv7(now.getTime())}, ${id}, ${status}, ${input.body}, ${actor.platformUserId}, ${at}::timestamptz)`)
  for (const schoolId of schoolIds) {
    await tx.execute(sql`INSERT INTO platform_notice_schools (school_id, notice_id) VALUES (${schoolId}, ${id})`)
  }
  const notice = await noticeById(tx, id)
  await auditNotice(tx, actor, 'notice.created', notice)
  return notice
}

/**
 * POST /api/platform/support/notices/:id/updates (the owner only): a new status and what to tell people. The status
 * must be one of the notice's kind; a finished notice takes no more. Resolving an incident ends it now; completing
 * maintenance before its planned end ends the window now.
 */
export async function addNoticeUpdate(
  tx: PlatformTx,
  actor: NoticeActor,
  id: string,
  input: NoticeUpdateRequest,
): Promise<PlatformNoticeDto> {
  await requireOwner(tx, actor.platformUserId, 'update an incident or maintenance notice')
  const { rows } = await tx.execute<{ kind: NoticeKind; status: NoticeStatus; starts_at: Date; ends_at: Date | null }>(
    sql`SELECT kind, status, starts_at, ends_at FROM platform_notices WHERE id = ${id} FOR UPDATE`,
  )
  const current = rows[0]
  if (!current) throw new AppError('not_found', 'No such notice.')
  if (NOTICE_FINISHED.includes(current.status)) {
    throw new AppError('conflict', 'This notice is finished and takes no more updates. Post a new one.')
  }
  if (!isNoticeStatusOf(current.kind, input.status)) {
    throw invalid('status', `That is not a status of ${current.kind === 'incident' ? 'an incident' : 'maintenance'}.`)
  }
  const { now } = actor
  if (input.status === 'completed' && now.getTime() < new Date(current.starts_at).getTime()) {
    throw new AppError('conflict', 'This maintenance has not started yet. Cancel it instead.')
  }
  const at = now.toISOString()
  const endsNow =
    input.status === 'resolved' ||
    (input.status === 'completed' && current.ends_at !== null && now.getTime() < new Date(current.ends_at).getTime())
  await tx.execute(
    endsNow
      ? sql`UPDATE platform_notices SET status = ${input.status}, ends_at = ${at}::timestamptz WHERE id = ${id}`
      : sql`UPDATE platform_notices SET status = ${input.status} WHERE id = ${id}`,
  )
  await tx.execute(sql`
    INSERT INTO platform_notice_updates (id, notice_id, status, body, created_by, created_at)
    VALUES (${orderedUuidv7(now.getTime())}, ${id}, ${input.status}, ${input.body}, ${actor.platformUserId},
            ${at}::timestamptz)`)
  const notice = await noticeById(tx, id)
  await auditNotice(tx, actor, 'notice.updated', notice)
  return notice
}
