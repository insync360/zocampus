// The platform audit page (Prompt 7; spec §10.7): every action in the console and the platform team's sign-ins, plus
// the school-realm sign-in failures recorded before a school was known. Newest first, keyset pages on
// (occurred_at, id), served by platform_audit_time_id_idx and, for one school, platform_audit_school_time_idx.
import { sql, type SQL } from 'drizzle-orm'
import type { PlatformAuditEntry, PlatformAuditPage } from '@shared/platform'
import { accountNames } from '../auth/platform-directory'
import type { PlatformTx } from '../db/school-scope'
import { decodeCursor, encodeCursor } from '../http/cursor'

export interface PlatformAuditQuery {
  school?: string
  actor?: string
  /** Exact, or a prefix with a trailing * ("school.*"). */
  action?: string
  realm?: 'school' | 'platform'
  from?: string
  to?: string
  limit: number
  cursor?: string
}

export async function listPlatformAudit(tx: PlatformTx, q: PlatformAuditQuery): Promise<PlatformAuditPage> {
  const where: SQL[] = [sql`true`]
  if (q.school) where.push(sql`a.school_id = ${q.school}`)
  if (q.actor) where.push(sql`a.actor_id = ${q.actor}`)
  if (q.realm) where.push(sql`a.realm = ${q.realm}`)
  if (q.action) {
    where.push(
      q.action.endsWith('.*')
        ? sql`a.action LIKE ${`${q.action.slice(0, -1).replaceAll('_', '\\_')}%`}`
        : sql`a.action = ${q.action}`,
    )
  }
  if (q.from) where.push(sql`a.occurred_at >= (${q.from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`)
  if (q.to) where.push(sql`a.occurred_at < ((${q.to}::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`)
  if (q.cursor) {
    const { time, id } = decodeCursor(q.cursor)
    where.push(sql`(a.occurred_at, a.id) < (${time}::timestamptz, ${id}::uuid)`)
  }
  const { rows } = await tx.execute<{
    id: string
    time: string
    realm: 'school' | 'platform'
    actor_type: 'user' | 'platform' | 'system'
    actor_id: string | null
    actor_name: string | null
    action: string
    school_id: string | null
    school_name: string | null
    entity_type: string
    entity_id: string | null
    before: Record<string, unknown> | null
    after: Record<string, unknown> | null
    reason: string | null
    detail: Record<string, unknown> | null
  }>(sql`
    SELECT a.id, to_char(a.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time, a.realm,
           a.actor_type, a.actor_id,
           CASE a.actor_type WHEN 'platform' THEN pu.name END AS actor_name,
           a.action, a.school_id, s.name AS school_name, a.entity_type, a.entity_id, a.before, a.after, a.reason,
           a.detail
      FROM platform_audit a
      LEFT JOIN platform_users pu ON a.actor_type = 'platform' AND pu.id = a.actor_id
      LEFT JOIN schools s ON s.id = a.school_id
     WHERE ${sql.join(where, sql` AND `)}
     ORDER BY a.occurred_at DESC, a.id DESC
     LIMIT ${q.limit + 1}`)
  const page = rows.slice(0, q.limit)
  // School accounts' names come through sign-in's directory (the identity tables are src/auth's).
  const names = await accountNames(tx, [
    ...new Set(page.flatMap((r) => (r.actor_type === 'user' && r.actor_id ? [r.actor_id] : []))),
  ])
  const entries: PlatformAuditEntry[] = page.map((r) => ({
    id: r.id,
    occurredAt: new Date(r.time).toISOString(),
    realm: r.realm,
    actor: {
      type: r.actor_type,
      id: r.actor_id,
      name: r.actor_type === 'user' && r.actor_id ? (names.get(r.actor_id) ?? null) : r.actor_name,
    },
    action: r.action,
    school: r.school_id ? { id: r.school_id, name: r.school_name ?? '' } : null,
    entityType: r.entity_type,
    entityId: r.entity_id,
    before: r.before,
    after: r.after,
    reason: r.reason,
    detail: r.detail,
  }))
  const last = page.at(-1)
  return { entries, nextCursor: rows.length > q.limit && last ? encodeCursor(last.time, last.id) : null }
}
