// People who can sign in, for the demo school and tests: users (as app_user; a platform-level table), their roles
// and staff links (inside withSchool, through RLS), and the platform team (as platform_app). Idempotent: people are
// found by phone or email, roles are upserted, and a password is only (re)set when one is given.
import { eq, sql } from 'drizzle-orm'
import { DEFAULT_SCOPE, type SchoolRole } from '@shared/auth'
import { encryptSecret, type AuthSecrets } from '../../auth/crypto'
import type { PasswordHasher } from '../../auth/password'
import { platformUsers, userCredentials, userRoles, users } from '../auth-schema'
import { staff } from '../core-schema'
import type { Database } from '../pool'
import { withPlatform, withSchool, type PlatformDatabase } from '../school-scope'
import { uuidv7 } from '../../lib/uuid'

export interface SeedUser {
  name: string
  phone?: string | null
  email?: string | null
  roles: SchoolRole[]
  /** The staff record this person is. */
  staffId?: string
  /** Sets (or replaces) the password. */
  password?: string
}

export async function seedSchoolUsers(
  app: Database,
  schoolId: string,
  people: SeedUser[],
  { hasher, now = new Date() }: { hasher: PasswordHasher; now?: Date },
): Promise<{ userIds: string[] }> {
  const userIds: string[] = []
  for (const person of people) {
    const email = person.email?.toLowerCase() ?? null
    const phone = person.phone ?? null
    const found = await app
      .select({ id: users.id })
      .from(users)
      .where(sql`${users.phone} = ${phone} OR ${users.email} = ${email}`)
    let userId = found[0]?.id
    if (!userId) {
      userId = uuidv7(now.getTime())
      await app.insert(users).values({ id: userId, name: person.name, phone, email })
    } else {
      await app.update(users).set({ name: person.name }).where(eq(users.id, userId))
    }
    if (person.password) {
      const hash = await hasher.hash(person.password)
      await app
        .insert(userCredentials)
        .values({ userId, passwordHash: hash, passwordChangedAt: now })
        .onConflictDoUpdate({ target: userCredentials.userId, set: { passwordHash: hash, passwordChangedAt: now } })
    }
    const id = userId
    await withSchool(app, schoolId, async ({ tx }) => {
      if (person.roles.length) {
        await tx
          .insert(userRoles)
          .values(
            person.roles.map((role) => ({
              id: uuidv7(now.getTime()),
              schoolId,
              userId: id,
              role,
              scope: DEFAULT_SCOPE[role],
            })),
          )
          .onConflictDoNothing({ target: [userRoles.schoolId, userRoles.userId, userRoles.role] })
      }
      if (person.staffId) await tx.update(staff).set({ userId: id }).where(eq(staff.id, person.staffId))
    })
    userIds.push(id)
  }
  return { userIds }
}

/**
 * After a reset (the platform's demo-school reset, Prompt 11): links the people who already have accounts to their
 * roles and staff records again. Never creates an account or touches a password (the demo sign-ins are made by db:seed
 * with DEMO_STAFF_PASSWORD); people without an account are skipped. An account is linked only when it is exactly the
 * demo person: one account matches, and it has the same phone and email (so a real person who happens to share one
 * of the mock's numbers or addresses is never given a role at the demo school). Returns how many were linked.
 */
export async function relinkExistingUsers(
  app: Database,
  schoolId: string,
  people: SeedUser[],
  { now = new Date() }: { now?: Date } = {},
): Promise<number> {
  let linked = 0
  for (const person of people) {
    const email = person.email?.toLowerCase() ?? null
    const phone = person.phone ?? null
    const found = await app
      .select({ id: users.id, phone: users.phone, email: users.email })
      .from(users)
      .where(sql`${users.phone} = ${phone} OR ${users.email} = ${email}`)
    const only = found.length === 1 ? found[0] : undefined
    if (!only || only.phone !== phone || only.email !== email) continue
    const userId = only.id
    await withSchool(app, schoolId, async ({ tx }) => {
      if (person.roles.length) {
        await tx
          .insert(userRoles)
          .values(
            person.roles.map((role) => ({
              id: uuidv7(now.getTime()),
              schoolId,
              userId,
              role,
              scope: DEFAULT_SCOPE[role],
            })),
          )
          .onConflictDoNothing({ target: [userRoles.schoolId, userRoles.userId, userRoles.role] })
      }
      if (person.staffId) await tx.update(staff).set({ userId }).where(eq(staff.id, person.staffId))
    })
    linked++
  }
  return linked
}

export interface SeedPlatformUser {
  email: string
  name: string
  role: 'owner' | 'support'
  password: string
  /** Base32 TOTP secret. */
  totpSecret: string
}

export async function seedPlatformUser(
  platform: PlatformDatabase,
  person: SeedPlatformUser,
  { hasher, secrets, now = new Date() }: { hasher: PasswordHasher; secrets: AuthSecrets; now?: Date },
): Promise<string> {
  const passwordHash = await hasher.hash(person.password)
  const totpSecret = encryptSecret(secrets, person.totpSecret)
  return withPlatform(platform, async (tx) => {
    const [row] = await tx
      .insert(platformUsers)
      .values({
        id: uuidv7(now.getTime()),
        email: person.email.toLowerCase(),
        name: person.name,
        role: person.role,
        passwordHash,
        totpSecret,
        // Enrolled from the start: the authenticator secret is known (local development and tests only).
        totpEnabledAt: now,
      })
      .onConflictDoUpdate({
        target: platformUsers.email,
        set: { name: person.name, role: person.role, passwordHash, totpSecret, totpLastStep: null, totpEnabledAt: now },
      })
      .returning({ id: platformUsers.id })
    return row!.id
  })
}
