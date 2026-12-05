// Who a notification reaches (Prompt 15). Lives in src/auth because it reads the identity tables (users, sessions),
// which only sign-in code may touch (auth-boundary.test.ts); everything else it reads is school data under RLS, inside
// the caller's withSchool transaction.
import { sql } from 'drizzle-orm'
import type { SchoolScope } from '../db/school-scope'

export interface ParentAccount {
  userId: string
  phone: string
  email: string | null
}

/**
 * The enabled accounts that sign in as a parent at this school with one of these phones. A guardian is linked to an
 * account by phone (as GET /me finds a parent's children); a guardian who has never signed in has no account, and no
 * bell or device to notify yet.
 */
export async function parentAccountsByPhone(
  { tx, schoolId }: SchoolScope,
  phones: readonly string[],
): Promise<ParentAccount[]> {
  if (!phones.length) return []
  const { rows } = await tx.execute<{ id: string; phone: string; email: string | null }>(sql`
    SELECT DISTINCT u.id, u.phone, u.email
      FROM users u
      JOIN user_roles ur ON ur.user_id = u.id AND ur.role = 'parent' AND ur.school_id = ${schoolId}
     WHERE u.phone = ANY(${sql.param([...phones])}::text[]) AND u.disabled_at IS NULL`)
  return rows.map((r) => ({ userId: r.id, phone: r.phone, email: r.email }))
}

interface LiveDeviceBase {
  /** push_subscriptions.id or push_devices.id: the gateway's address for the device. */
  id: string
  userId: string
  /** The person's phone and email: the UAT whitelist is checked against them. */
  phone: string | null
  email: string | null
}

/** A browser's web push subscription, or an app install's FCM registration (native app Phase 0). */
export type LiveDevice =
  | (LiveDeviceBase & { kind: 'webpush'; endpoint: string; p256dh: string; auth: string })
  | (LiveDeviceBase & { kind: 'fcm'; fcmToken: string })

/**
 * These people's subscribed devices (browsers and installed apps) whose session is still live (active, not revoked, inside both its idle and
 * absolute limits). A device whose person signed out, had every session revoked (a password reset) or let it expire
 * gets nothing, even before its row is cleaned up.
 */
export async function liveDevicesOf({ tx }: SchoolScope, userIds: readonly string[], now: Date): Promise<LiveDevice[]> {
  if (!userIds.length) return []
  const at = now.toISOString()
  const people = sql.param([...userIds])
  // The same live-session conditions for both tables: the device's own session, its person, active, not revoked, inside
  // both its idle and absolute limits, and the person still enabled.
  const { rows } = await tx.execute<{
    kind: 'webpush' | 'fcm'
    id: string
    user_id: string
    endpoint: string | null
    p256dh: string | null
    auth: string | null
    fcm_token: string | null
    phone: string | null
    email: string | null
  }>(sql`
    SELECT 'webpush' AS kind, p.id, p.user_id, p.endpoint, p.p256dh, p.auth, NULL AS fcm_token, u.phone, u.email
      FROM push_subscriptions p
      JOIN sessions s ON s.id = p.session_id AND s.user_id = p.user_id AND s.school_id = p.school_id
      JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ANY(${people}::uuid[])
       AND s.state = 'active' AND s.revoked_at IS NULL
       AND s.expires_at > ${at}::timestamptz AND s.idle_expires_at > ${at}::timestamptz
       AND u.disabled_at IS NULL
    UNION ALL
    SELECT 'fcm', d.id, d.user_id, NULL, NULL, NULL, d.fcm_token, u.phone, u.email
      FROM push_devices d
      JOIN sessions s ON s.id = d.session_id AND s.user_id = d.user_id AND s.school_id = d.school_id
      JOIN users u ON u.id = d.user_id
     WHERE d.user_id = ANY(${people}::uuid[])
       AND s.state = 'active' AND s.revoked_at IS NULL
       AND s.expires_at > ${at}::timestamptz AND s.idle_expires_at > ${at}::timestamptz
       AND u.disabled_at IS NULL
     ORDER BY user_id, id`)
  return rows.map((r): LiveDevice => {
    const base = { id: r.id, userId: r.user_id, phone: r.phone, email: r.email }
    return r.kind === 'fcm'
      ? { ...base, kind: 'fcm', fcmToken: r.fcm_token ?? '' }
      : { ...base, kind: 'webpush', endpoint: r.endpoint ?? '', p256dh: r.p256dh ?? '', auth: r.auth ?? '' }
  })
}
