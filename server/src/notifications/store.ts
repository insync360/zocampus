// The notification centre's queries (Prompt 15): a person's items, read state, and their devices' push subscriptions.
// Every function takes a SchoolScope (withSchool) and the person's user id from the session: one person never reads
// or changes another's items or devices (the queries filter by user, and migration 0014's RESTRICTIVE policy does the
// same for notifications whenever the transaction names its actor).
import { sql } from 'drizzle-orm'
import { MODULE_KEYS, type ModuleKey } from '@shared/modules'
import { isNotificationKey, type NotificationEntry, type NotificationPage } from '@shared/notifications'
import type { SchoolScope } from '../db/school-scope'
import { decodeCursor, encodeCursor } from '../http/cursor'
import { uuidv7 } from '../lib/uuid'

type NotificationRow = {
  id: string
  title_key: string
  title_vars: Record<string, unknown> | null
  params: Record<string, unknown> | null
  link: string
  module: string
  created_at: string
  exact: string
  read_at: string | null
}

const isModuleKey = (value: string): value is ModuleKey => (MODULE_KEYS as readonly string[]).includes(value)

const strings = (value: Record<string, unknown> | null): Record<string, string> =>
  Object.fromEntries(Object.entries(value ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'))

function toEntry(row: NotificationRow): NotificationEntry | null {
  // A key or module this build doesn't know (a newer release wrote it) is left out rather than shown wrongly.
  if (!isNotificationKey(row.title_key) || !isModuleKey(row.module)) return null
  return {
    id: row.id,
    titleKey: row.title_key,
    titleVars: strings(row.title_vars),
    params: strings(row.params),
    link: row.link,
    module: row.module,
    createdAt: new Date(row.created_at).toISOString(),
    readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
  }
}

export async function unreadCount({ tx }: SchoolScope, userId: string): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${userId} AND read_at IS NULL`,
  )
  return rows[0]?.n ?? 0
}

/** The person's items, newest first, in keyset pages over (created_at, id). */
export async function listNotifications(
  scope: SchoolScope,
  userId: string,
  { limit, cursor }: { limit: number; cursor?: string },
): Promise<NotificationPage> {
  const after = cursor ? decodeCursor(cursor) : null
  const { rows } = await scope.tx.execute<NotificationRow>(sql`
    SELECT id, title_key, title_vars, params, link, module, created_at, read_at,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact
      FROM notifications
     WHERE user_id = ${userId}
       ${after ? sql`AND (created_at, id) < (${after.time}::timestamptz, ${after.id}::uuid)` : sql``}
     ORDER BY created_at DESC, id DESC
     LIMIT ${limit + 1}`)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    entries: page.map(toEntry).filter((e): e is NotificationEntry => e !== null),
    unread: await unreadCount(scope, userId),
    nextCursor: rows.length > limit && last ? encodeCursor(last.exact, last.id) : null,
  }
}

/** Marks one item read (once: the first time stays). Null when the person has no such item. */
export async function markRead(
  { tx }: SchoolScope,
  userId: string,
  id: string,
  now: Date,
): Promise<{ id: string; readAt: string } | null> {
  const { rows } = await tx.execute<{ read_at: string }>(sql`
    UPDATE notifications SET read_at = coalesce(read_at, ${now.toISOString()}::timestamptz)
     WHERE id = ${id} AND user_id = ${userId}
     RETURNING read_at`)
  const row = rows[0]
  return row ? { id, readAt: new Date(row.read_at).toISOString() } : null
}

export async function markAllRead({ tx }: SchoolScope, userId: string, now: Date): Promise<number> {
  const result = await tx.execute(sql`
    UPDATE notifications SET read_at = ${now.toISOString()}::timestamptz
     WHERE user_id = ${userId} AND read_at IS NULL`)
  return result.rowCount ?? 0
}

// ── Push subscriptions ──────────────────────────────────────────────────────────────────────────────────────────────

/** A person's devices at one school: a new one past this many replaces their oldest. */
export const MAX_DEVICES_PER_PERSON = 10

/**
 * Saves this device's subscription for the person and their current session; null when the endpoint is already
 * another person's with different keys. The same browser subscribing again (another sign-in, or another person on a
 * shared device) takes the row over, so the previous person's alerts stop reaching it; a browser proves it is that
 * browser by sending the same keys. Someone who only learnt another device's endpoint can't move it to themselves.
 * Run without an actor (the takeover updates another person's row); every condition here names the person instead.
 */
export async function saveSubscription(
  { tx, schoolId }: SchoolScope,
  input: { userId: string; sessionId: string; endpoint: string; p256dh: string; auth: string },
  now: Date,
): Promise<{ id: string } | null> {
  const at = now.toISOString()
  const { rows } = await tx.execute<{ id: string }>(sql`
    INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
    VALUES (${uuidv7(now.getTime())}, ${schoolId}, ${input.userId}, ${input.sessionId}, ${input.endpoint},
            ${input.p256dh}, ${input.auth}, ${at}::timestamptz, ${at}::timestamptz)
    ON CONFLICT (school_id, endpoint) DO UPDATE
       SET user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh,
           auth = excluded.auth, updated_at = excluded.updated_at
     WHERE push_subscriptions.user_id = excluded.user_id
        OR (push_subscriptions.p256dh = excluded.p256dh AND push_subscriptions.auth = excluded.auth)
    RETURNING id`)
  const row = rows[0]
  if (!row) return null
  // Keep the person's newest devices only: every push fans out to all of them.
  await tx.execute(sql`
    DELETE FROM push_subscriptions
     WHERE user_id = ${input.userId}
       AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = ${input.userId}
                       ORDER BY updated_at DESC, id DESC LIMIT ${MAX_DEVICES_PER_PERSON})`)
  return { id: row.id }
}

/** Removes this device's subscription, only if it is the person's own. */
export async function removeSubscription({ tx }: SchoolScope, userId: string, endpoint: string): Promise<number> {
  const result = await tx.execute(
    sql`DELETE FROM push_subscriptions WHERE user_id = ${userId} AND endpoint = ${endpoint}`,
  )
  return result.rowCount ?? 0
}

/** Removes every subscription made in a session (its sign-out). */
export async function removeSessionSubscriptions({ tx }: SchoolScope, sessionId: string): Promise<number> {
  const result = await tx.execute(sql`DELETE FROM push_subscriptions WHERE session_id = ${sessionId}`)
  return result.rowCount ?? 0
}
