// What the platform console may know about a school's accounts (Prompt 7), as platform_app. The identity tables are
// sign-in's (auth-boundary.test.ts), so the console reads them only through here: names, roles and whether an account
// is disabled. Never phones, emails, credentials or sessions.
import { sql } from 'drizzle-orm'
import type { SchoolRole } from '@shared/auth'
import type { PlatformTx } from '../db/school-scope'

/** Enabled people holding the admin role at the school (the UAT check). */
export async function enabledAdmins(tx: PlatformTx, schoolId: string): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(DISTINCT ur.user_id)::int AS n
      FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.school_id = ${schoolId} AND ur.role = 'admin' AND u.disabled_at IS NULL`)
  return rows[0]?.n ?? 0
}

export interface SchoolAccounts {
  /** Staff accounts (every role but parent), up to 200, by name. */
  staff: { id: string; name: string; roles: SchoolRole[]; disabled: boolean }[]
  /** Parent accounts, counted (a school has hundreds). */
  parents: number
}

export async function schoolAccounts(tx: PlatformTx, schoolId: string): Promise<SchoolAccounts> {
  const { rows: staff } = await tx.execute<{ id: string; name: string; roles: SchoolRole[]; disabled: boolean }>(sql`
    SELECT u.id, u.name, array_agg(ur.role ORDER BY ur.role) AS roles, (u.disabled_at IS NOT NULL) AS disabled
      FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.school_id = ${schoolId} AND ur.role <> 'parent'
     GROUP BY u.id, u.name, u.disabled_at
     ORDER BY u.name, u.id
     LIMIT 200`)
  const { rows: parents } = await tx.execute<{ n: number }>(
    sql`SELECT count(DISTINCT user_id)::int AS n FROM user_roles WHERE school_id = ${schoolId} AND role = 'parent'`,
  )
  return { staff, parents: parents[0]?.n ?? 0 }
}

/** Names of school accounts by id (the platform audit's school-realm actors). */
export async function accountNames(tx: PlatformTx, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<{ id: string; name: string }>(
    sql`SELECT id, name FROM users WHERE id = ANY(${sql.param([...ids])}::uuid[])`,
  )
  return new Map(rows.map((r) => [r.id, r.name]))
}
