// The accounts support access and tickets tell (Prompt 33). Here because users is sign-in's table
// (auth-boundary.test.ts): the rest of the support code gets ids, names and an address to write to, nothing else.
import { sql } from 'drizzle-orm'
import type { PlatformTx, SchoolScope } from '../db/school-scope'

export interface LeaderAccount {
  userId: string
  name: string
  email: string | null
  /** The role the notice links for: an admin's Settings, or the principal's Today. */
  role: 'admin' | 'principal'
}

/**
 * The enabled admins of this school (who answer a support-access request), and with `withPrincipal` the principal
 * too (who is told when access is opened without consent). Someone who is both counts as an admin.
 */
export async function schoolLeaders(
  { tx, schoolId }: SchoolScope | { tx: PlatformTx; schoolId: string },
  withPrincipal: boolean,
): Promise<LeaderAccount[]> {
  const { rows } = await tx.execute<{ user_id: string; name: string; email: string | null; is_admin: boolean }>(sql`
    SELECT u.id AS user_id, u.name, u.email, bool_or(ur.role = 'admin') AS is_admin
      FROM user_roles ur
      JOIN users u ON u.id = ur.user_id AND u.disabled_at IS NULL
     WHERE ur.school_id = ${schoolId} AND ur.role IN ('principal', 'admin')
     GROUP BY u.id, u.name, u.email
     ORDER BY u.id`)
  return rows
    .filter((r) => r.is_admin || withPrincipal)
    .map((r) => ({ userId: r.user_id, name: r.name, email: r.email, role: r.is_admin ? 'admin' : 'principal' }))
}

/** One enabled member of this school, to tell about their ticket: null if they have no role here any more. */
export async function memberContact(
  { tx, schoolId }: SchoolScope | { tx: PlatformTx; schoolId: string },
  userId: string,
): Promise<{ userId: string; name: string; email: string | null } | null> {
  const { rows } = await tx.execute<{ user_id: string; name: string; email: string | null }>(sql`
    SELECT u.id AS user_id, u.name, u.email
      FROM users u
     WHERE u.id = ${userId} AND u.disabled_at IS NULL
       AND EXISTS (SELECT 1 FROM user_roles ur WHERE ur.school_id = ${schoolId} AND ur.user_id = u.id)`)
  const row = rows[0]
  return row ? { userId: row.user_id, name: row.name, email: row.email } : null
}
