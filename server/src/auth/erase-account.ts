// A parent's sign-in at this school, removed when an erasure leaves the person with no guardian record here
// (Prompt 35). Lives in src/auth because it reads the identity tables (auth-boundary.test.ts).
//
// What goes: the person's bell items and devices at this school, their sessions here, and their parent role here. If
// that leaves the account tied to nothing at all (no role at any school, no staff record, no guardian record with its
// phone anywhere), the account itself is removed through delete_unlinked_account (migration 0034); otherwise it stays,
// because another school or another role still uses it.
import { sql } from 'drizzle-orm'
import type { SchoolScope } from '../db/school-scope'

/**
 * Removes the parent access of the people behind these phones, at this school. Call it only once no guardian record
 * with that phone is left here (the query checks again and skips a phone that still has one). Returns how many
 * accounts lost their access here and how many were removed altogether.
 */
export async function removeParentAccess(
  { tx, schoolId }: SchoolScope,
  phones: readonly string[],
): Promise<{ access: number; accounts: number }> {
  if (!phones.length) return { access: 0, accounts: 0 }
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT u.id
      FROM users u
     WHERE u.phone = ANY(${sql.param([...phones])}::text[])
       AND NOT EXISTS (SELECT 1 FROM guardians g WHERE g.phone = u.phone AND g.erased_at IS NULL)`)
  let accounts = 0
  for (const { id } of rows) {
    // Someone who also works here (a teacher whose child left) keeps their staff sign-in, devices and bell: only
    // the parent role goes. Their sessions are ended so none carries on as a parent.
    const { rows: other } = await tx.execute(sql`
      SELECT 1 FROM user_roles
       WHERE user_id = ${id}::uuid AND school_id = ${schoolId}::uuid AND role <> 'parent' LIMIT 1`)
    if (!other.length) {
      await tx.execute(sql`DELETE FROM notifications WHERE user_id = ${id}::uuid`)
      await tx.execute(sql`DELETE FROM push_subscriptions WHERE user_id = ${id}::uuid`)
      await tx.execute(sql`DELETE FROM push_devices WHERE user_id = ${id}::uuid`)
    }
    await tx.execute(sql`DELETE FROM sessions WHERE user_id = ${id}::uuid AND school_id = ${schoolId}::uuid`)
    await tx.execute(sql`DELETE FROM user_roles WHERE user_id = ${id}::uuid AND role = 'parent'`)
    const removed = await tx.execute<{ removed: boolean }>(sql`SELECT delete_unlinked_account(${id}::uuid) AS removed`)
    if (removed.rows[0]?.removed) accounts++
  }
  return { access: rows.length, accounts }
}

/** How many of these phones belong to a parent account at this school (for an erasure's plan). */
export async function parentAccountCount({ tx, schoolId }: SchoolScope, phones: readonly string[]): Promise<number> {
  if (!phones.length) return 0
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n
      FROM users u
      JOIN user_roles ur ON ur.user_id = u.id AND ur.school_id = ${schoolId}::uuid AND ur.role = 'parent'
     WHERE u.phone = ANY(${sql.param([...phones])}::text[])`)
  return rows[0]?.n ?? 0
}
