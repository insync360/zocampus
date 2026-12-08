// People and their roles. users and user_credentials are platform-level (no RLS): only src/auth/** reads them (a
// source scan, auth-boundary.test.ts, checks). Roles are school data, read and written inside withSchool.
import { and, eq, inArray, sql } from 'drizzle-orm'
import { DEFAULT_SCOPE, ROLE_PRIORITY, type RoleScope, type SchoolRole } from '@shared/auth'
import type { Database, Transaction } from '../db/pool'
import { userCredentials, userRoles, users } from '../db/auth-schema'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'

export type UserRow = typeof users.$inferSelect
export type CredentialRow = typeof userCredentials.$inferSelect

export async function findUserBy(db: Database, by: { phone?: string; email?: string }): Promise<UserRow | undefined> {
  const where = by.phone ? eq(users.phone, by.phone) : by.email ? eq(users.email, by.email) : undefined
  if (!where) return undefined
  const [row] = await db.select().from(users).where(where)
  return row
}

export async function findUserById(db: Database, id: string): Promise<UserRow | undefined> {
  const [row] = await db.select().from(users).where(eq(users.id, id))
  return row
}

/** The person with this phone, created (with `name`) if there is none yet. Safe under concurrent sign-ins. */
export async function findOrCreateUserByPhone(db: Database, phone: string, name: string, now: Date): Promise<UserRow> {
  await db
    .insert(users)
    .values({ id: uuidv7(now.getTime()), name, phone })
    .onConflictDoNothing({ target: users.phone })
  return (await findUserBy(db, { phone }))!
}

export async function credentialsOf(db: Database, userId: string): Promise<CredentialRow | undefined> {
  const [row] = await db.select().from(userCredentials).where(eq(userCredentials.userId, userId))
  return row
}

export async function setPasswordHash(db: Database, userId: string, hash: string, now: Date): Promise<void> {
  await db
    .insert(userCredentials)
    .values({ userId, passwordHash: hash, passwordChangedAt: now })
    .onConflictDoUpdate({ target: userCredentials.userId, set: { passwordHash: hash, passwordChangedAt: now } })
}

/** Stores a new (not yet confirmed) authenticator secret. */
export async function setPendingTotp(db: Database, userId: string, sealed: string): Promise<void> {
  await db
    .insert(userCredentials)
    .values({ userId, totpSecret: sealed })
    .onConflictDoUpdate({
      target: userCredentials.userId,
      set: { totpSecret: sealed, totpEnabledAt: null, totpLastStep: null },
    })
}

/**
 * Replaces an enrolled authenticator secret with the same secret sealed under the current key (rotation), only if it
 * is still the one just verified: a re-enrolment in between is never overwritten with the old secret.
 */
export async function resealTotp(db: Database, userId: string, verified: string, sealed: string): Promise<void> {
  await db
    .update(userCredentials)
    .set({ totpSecret: sealed })
    .where(and(eq(userCredentials.userId, userId), eq(userCredentials.totpSecret, verified)))
}

/**
 * Records that a code for `step` was accepted, only if no code for this step or a later one was accepted before: two
 * requests racing with the same code can't both succeed. Enables the authenticator the first time.
 */
export async function acceptTotpStep(db: Database, userId: string, step: number, now: Date): Promise<boolean> {
  const t = userCredentials
  const result = await db
    .update(t)
    .set({ totpLastStep: step, totpEnabledAt: sql`coalesce(${t.totpEnabledAt}, ${now})` })
    .where(and(eq(t.userId, userId), sql`(${t.totpLastStep} IS NULL OR ${t.totpLastStep} < ${step})`))
  return (result.rowCount ?? 0) === 1
}

export interface HeldRole {
  role: SchoolRole
  scope: RoleScope
}

/** The roles a person holds in the scope's school. */
export async function rolesIn({ tx }: SchoolScope, userId: string): Promise<HeldRole[]> {
  const rows = await tx
    .select({ role: userRoles.role, scope: userRoles.scope })
    .from(userRoles)
    .where(eq(userRoles.userId, userId))
  return rows.sort((a, b) => ROLE_PRIORITY.indexOf(a.role) - ROLE_PRIORITY.indexOf(b.role))
}

export async function grantRoles(
  { tx, schoolId }: SchoolScope,
  userId: string,
  roles: readonly SchoolRole[],
  now: Date,
): Promise<void> {
  if (!roles.length) return
  await tx
    .insert(userRoles)
    .values(roles.map((role) => ({ id: uuidv7(now.getTime()), schoolId, userId, role, scope: DEFAULT_SCOPE[role] })))
    .onConflictDoNothing({ target: [userRoles.schoolId, userRoles.userId, userRoles.role] })
}

/** The first role by priority (principal before teacher before parent, ...). */
export function landingRole(roles: readonly SchoolRole[]): SchoolRole | undefined {
  return [...roles].sort((a, b) => ROLE_PRIORITY.indexOf(a) - ROLE_PRIORITY.indexOf(b))[0]
}

/** People's display names by id (the audit log's actors). Platform-level, so only src/auth/** reads it. */
export async function userNames(db: Database | Transaction, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...ids]))
  return new Map(rows.map((r) => [r.id, r.name]))
}

/**
 * Parent accounts at this school that hold their role only through these guardians: their phone matches one of them
 * and no other guardian of the school (Prompt 10: an import's undo must not leave a signed-in parent with no children).
 * Here because users is sign-in's table (auth-boundary.test.ts).
 */
export async function parentAccountsOnlyThrough({ tx }: SchoolScope, guardianIds: readonly string[]): Promise<number> {
  if (!guardianIds.length) return 0
  const ids = sql`${sql.param([...guardianIds])}::uuid[]`
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(DISTINCT ur.user_id)::int AS n
      FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.role = 'parent'
       AND u.phone IN (SELECT phone FROM guardians WHERE id = ANY(${ids}))
       AND NOT EXISTS (SELECT 1 FROM guardians g WHERE g.phone = u.phone AND NOT (g.id = ANY(${ids})))`)
  return rows[0]?.n ?? 0
}
