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

export interface LiveDevice {
  /** push_subscriptions.id: the gateway's address for the device. */
  id: string
  userId: string
  endpoint: string
  p256dh: string
  auth: string
  /** The person's phone and email: the UAT whitelist is checked against them. */
  phone: string | null
  email: string | null
}

/**
 * These people's subscribed devices whose session is still live (active, not revoked, inside both its idle and
 * absolute limits). A device whose person signed out, had every session revoked (a password reset) or let it expire
 * gets nothing, even before its row is cleaned up.
 */
export async function liveDevicesOf({ tx }: SchoolScope, userIds: readonly string[], now: Date): Promise<LiveDevice[]> {
  if (!userIds.length) return []
  const at = now.toISOString()
  const { rows } = await tx.execute<{
    id: string
    user_id: string
    endpoint: string
    p256dh: string
    auth: string
    phone: string | null
    email: string | null
  }>(sql`
    SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth, u.phone, u.email
      FROM push_subscriptions p
      JOIN sessions s ON s.id = p.session_id AND s.user_id = p.user_id AND s.school_id = p.school_id
      JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ANY(${sql.param([...userIds])}::uuid[])
       AND s.state = 'active' AND s.revoked_at IS NULL
       AND s.expires_at > ${at}::timestamptz AND s.idle_expires_at > ${at}::timestamptz
       AND u.disabled_at IS NULL
     ORDER BY p.user_id, p.id`)
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    phone: r.phone,
    email: r.email,
  }))
}
