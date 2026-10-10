// The accounts behind staff leave and claim notifications (Prompt 28). Lives in src/auth because it reads the identity
// table (users), which only sign-in code may touch (auth-boundary.test.ts); everything else it reads is school data
// under RLS, inside the caller's withSchool transaction.
import { sql } from 'drizzle-orm'
import type { SchoolScope } from '../db/school-scope'

export interface DeciderAccount {
  userId: string
  /** The role the notice links for: the principal's portal when they hold both. */
  role: 'principal' | 'admin'
}

/**
 * The enabled accounts that decide leave and claims at this school (the principal and the admins), without
 * `exceptUserId` (the applicant: nobody is asked to decide their own).
 */
export async function deciderAccounts(
  { tx, schoolId }: SchoolScope,
  exceptUserId: string | null,
): Promise<DeciderAccount[]> {
  const { rows } = await tx.execute<{ user_id: string; is_principal: boolean }>(sql`
    SELECT u.id AS user_id, bool_or(ur.role = 'principal') AS is_principal
      FROM user_roles ur
      JOIN users u ON u.id = ur.user_id AND u.disabled_at IS NULL
     WHERE ur.school_id = ${schoolId} AND ur.role IN ('principal', 'admin')
     GROUP BY u.id
     ORDER BY u.id`)
  return rows
    .filter((r) => r.user_id !== exceptUserId)
    .map((r) => ({ userId: r.user_id, role: r.is_principal ? 'principal' : 'admin' }))
}
