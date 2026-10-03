// The accounts behind a circular's staff recipients (Prompt 22). Lives in src/auth because it reads the identity table
// (users), which only sign-in code may touch (auth-boundary.test.ts); everything else it reads is school data under
// RLS, inside the caller's withSchool transaction. A parent's account is found by phone (push-recipients.ts
// parentAccountsByPhone); a staff member's is the one their staff record is linked to.
import { sql } from 'drizzle-orm'
import type { SchoolScope } from '../db/school-scope'

export interface StaffAccount {
  staffId: string
  userId: string
}

/** The enabled accounts linked to these staff records that hold a staff role at this school. */
export async function staffAccounts(
  { tx, schoolId }: SchoolScope,
  staffIds: readonly string[],
): Promise<StaffAccount[]> {
  if (!staffIds.length) return []
  const { rows } = await tx.execute<{ staff_id: string; user_id: string }>(sql`
    SELECT DISTINCT st.id AS staff_id, u.id AS user_id
      FROM staff st
      JOIN users u ON u.id = st.user_id AND u.disabled_at IS NULL
      JOIN user_roles ur ON ur.user_id = u.id AND ur.school_id = ${schoolId} AND ur.role <> 'parent'
     WHERE st.id = ANY(${sql.param([...staffIds])}::uuid[])`)
  return rows.map((r) => ({ staffId: r.staff_id, userId: r.user_id }))
}

/** The phone of a signed-in person (a parent's guardian records are found by it), or null. */
export async function accountPhone({ tx }: SchoolScope, userId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ phone: string | null }>(
    sql`SELECT phone FROM users WHERE id = ${userId} AND disabled_at IS NULL`,
  )
  return rows[0]?.phone ?? null
}
