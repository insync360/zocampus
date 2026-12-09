// The platform team (PLAT-1): a realm of its own. platform_users and platform_sessions are reachable only as
// platform_app (withPlatform), never by app_user; their cookie has its own name; school users can't sign in here and
// platform users can't sign in to a school. Email + password, then an authenticator code, always. 8-hour sessions
// (idle 2 hours).
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Context, MiddlewareHandler } from 'hono'
import type { PlatformMeResponse } from '@shared/auth'
import { platformSessions, platformUsers } from '../db/auth-schema'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { totpUnavailable } from './totp-keys'
import { uuidv7 } from '../lib/uuid'
import { auditPlatform } from './audit'
import { clearCookie, readCookie, writeCookie } from './cookies'
import { decryptSecret, encryptSecret, hashToken, keyIdOfSealed, newToken, verifyTotp } from './crypto'
import { limitVerify } from './limits'
import { clearFailures, reserveAttempt } from './lockout'
import { normalizeEmail } from './phone'
import { LIFETIMES } from './sessions'

export type PlatformSessionRow = typeof platformSessions.$inferSelect

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

const plus = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000)

async function findPlatformSession(db: PlatformDatabase, token: string, now: Date) {
  return withPlatform(db, async (tx) => {
    const [row] = await tx
      .select()
      .from(platformSessions)
      .where(
        and(
          eq(platformSessions.tokenHash, hashToken(token)),
          isNull(platformSessions.revokedAt),
          sql`${platformSessions.idleExpiresAt} > ${now}`,
          sql`${platformSessions.expiresAt} > ${now}`,
          // A disabled team member's open sessions stop working at once.
          sql`EXISTS (SELECT 1 FROM platform_users u WHERE u.id = ${platformSessions.platformUserId} AND u.disabled_at IS NULL)`,
        ),
      )
    if (row && row.state === 'active' && now.getTime() - row.lastSeenAt.getTime() >= 60_000) {
      const idle = new Date(Math.min(now.getTime() + row.idleSeconds * 1000, row.expiresAt.getTime()))
      await tx
        .update(platformSessions)
        .set({ lastSeenAt: now, idleExpiresAt: idle })
        .where(eq(platformSessions.id, row.id))
      return { ...row, lastSeenAt: now, idleExpiresAt: idle }
    }
    return row
  })
}

/** /api/platform/*: the platform session from its cookie (never throws). */
export function authenticatePlatform(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const { config, clock, platformDb: db } = c.var.deps
    const token = readCookie(c, config.auth, 'platform')
    if (token && db) {
      const row = await findPlatformSession(db, token, clock.now())
      if (row) {
        c.set('platformSession', row)
        if (row.state === 'active') {
          c.set('platformUserId', row.platformUserId)
          c.set('log', c.var.log.child({ platform_user_id: row.platformUserId }))
        }
      }
    }
    await next()
  }
}

export function requirePlatformUser(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.var.platformUserId) throw new AppError('unauthorized', 'Sign in to the platform console.')
    await next()
  }
}

const invalid = () => new AppError('invalid_credentials', 'That email or password is wrong.')

export async function platformSignIn(c: Context<AppEnv>, input: { email: string; password: string }) {
  const { db: appDb, clock, auth, config } = c.var.deps
  const db = platformDb(c)
  // The platform console keeps the strict limits (5 failures, 30 checks per IP, successes included): a handful of
  // people, the most privileged sign-in, and no shared school router to allow for.
  await limitVerify(c)
  const email = normalizeEmail(input.email) ?? input.email.trim().toLowerCase()
  const subject = auth.secrets.subject(`platform:${email}`)
  const now = clock.now()
  const { locks } = await reserveAttempt(appDb, subject, now)
  const [user] = await withPlatform(db, (tx) => tx.select().from(platformUsers).where(eq(platformUsers.email, email)))
  const check = await auth.hasher.verify(user?.passwordHash ?? null, input.password)
  // Only an enrolled account signs in: a password and a confirmed authenticator (migration 0009). One whose enrolment
  // link was used but whose authenticator isn't confirmed yet finishes through that link's session, never here.
  const enrolled = Boolean(user?.passwordHash && user.totpSecret && user.totpEnabledAt)
  if (!user || !check.ok || user.disabledAt || !enrolled) {
    const locked = locks
    const reason = !user ? 'unknown' : !check.ok ? 'wrong_password' : user.disabledAt ? 'disabled' : 'not_enrolled'
    await auditPlatform(c, db, {
      action: 'auth.sign_in_failed',
      platformUserId: user?.id ?? null,
      detail: { method: 'password', reason },
    })
    if (locked) await auditPlatform(c, db, { action: 'auth.lockout', platformUserId: user?.id ?? null })
    throw invalid()
  }
  await clearFailures(appDb, subject)
  if (check.needsRehash) {
    const hash = await auth.hasher.hash(input.password)
    await withPlatform(db, (tx) =>
      tx.update(platformUsers).set({ passwordHash: hash }).where(eq(platformUsers.id, user.id)),
    )
  }
  const token = newToken()
  const life = LIFETIMES.platformMfaPending
  const row = await withPlatform(db, async (tx) => {
    // Signing in again replaces this browser's previous console session rather than leaving it alive behind the new
    // cookie (as school sign-in does: auth/middleware.ts startSession).
    const previous = c.var.platformSession
    if (previous) {
      await tx
        .update(platformSessions)
        .set({ revokedAt: now })
        .where(and(eq(platformSessions.id, previous.id), isNull(platformSessions.revokedAt)))
    }
    const [inserted] = await tx
      .insert(platformSessions)
      .values({
        id: uuidv7(now.getTime()),
        tokenHash: hashToken(token),
        platformUserId: user.id,
        state: 'mfa_pending',
        idleSeconds: life.idleSeconds,
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: plus(now, life.idleSeconds),
        expiresAt: plus(now, life.absoluteSeconds),
      })
      .returning()
    return inserted!
  })
  writeCookie(c, config.auth, 'platform', token, row.expiresAt)
  return { status: 'totp_required' as const }
}

export async function platformVerifyTotp(c: Context<AppEnv>, code: string) {
  const { db: appDb, clock, auth, config } = c.var.deps
  const db = platformDb(c)
  const session = c.var.platformSession
  if (!session || session.state !== 'mfa_pending')
    throw new AppError('unauthorized', 'Sign in with your password first.')
  if (totpUnavailable(c.var.deps)) {
    throw new AppError('service_unavailable', 'Authenticator sign-in is unavailable right now. Please try again later.')
  }
  await limitVerify(c)
  const now = clock.now()
  const subject = auth.secrets.subject(`platform-totp:${session.platformUserId}`)
  const { locks } = await reserveAttempt(appDb, subject, now)
  const [user] = await withPlatform(db, (tx) =>
    tx.select().from(platformUsers).where(eq(platformUsers.id, session.platformUserId)),
  )
  const step =
    user?.totpSecret && user.totpEnabledAt
      ? verifyTotp(decryptSecret(auth.secrets, user.totpSecret), code, now, user.totpLastStep)
      : null
  const accepted =
    step !== null &&
    (
      await withPlatform(db, (tx) =>
        tx
          .update(platformUsers)
          .set({ totpLastStep: step })
          .where(
            and(
              eq(platformUsers.id, session.platformUserId),
              sql`(${platformUsers.totpLastStep} IS NULL OR ${platformUsers.totpLastStep} < ${step})`,
            ),
          )
          .returning({ id: platformUsers.id }),
      )
    ).length === 1
  if (!accepted) {
    const locked = locks
    await auditPlatform(c, db, {
      action: 'auth.sign_in_failed',
      platformUserId: session.platformUserId,
      detail: { method: 'totp', reason: 'wrong_code' },
    })
    if (locked) await auditPlatform(c, db, { action: 'auth.lockout', platformUserId: session.platformUserId })
    throw new AppError('invalid_code', 'That code is wrong. Use the newest code from your authenticator app.')
  }
  await clearFailures(appDb, subject)
  // Sealed under a key from before a rotation: re-seal it under the current one.
  const sealed = user?.totpSecret
  if (user && sealed && keyIdOfSealed(sealed) !== auth.secrets.keyId) {
    const resealed = encryptSecret(auth.secrets, decryptSecret(auth.secrets, sealed))
    await withPlatform(db, (tx) =>
      tx
        .update(platformUsers)
        .set({ totpSecret: resealed })
        .where(and(eq(platformUsers.id, user.id), eq(platformUsers.totpSecret, sealed))),
    )
  }
  // A new token for the full session.
  const token = newToken()
  const life = LIFETIMES.platform
  const [row] = await withPlatform(db, (tx) =>
    tx
      .update(platformSessions)
      .set({
        tokenHash: hashToken(token),
        state: 'active',
        mfaVerifiedAt: now,
        lastSeenAt: now,
        idleSeconds: life.idleSeconds,
        idleExpiresAt: plus(now, life.idleSeconds),
        expiresAt: plus(now, life.absoluteSeconds),
      })
      .where(and(eq(platformSessions.id, session.id), isNull(platformSessions.revokedAt)))
      .returning(),
  )
  if (!row) throw new AppError('unauthorized', 'Sign in with your password first.')
  writeCookie(c, config.auth, 'platform', token, row.expiresAt)
  c.set('platformUserId', row.platformUserId)
  await auditPlatform(c, db, { action: 'auth.sign_in', platformUserId: row.platformUserId, detail: { totp: true } })
  return { status: 'signed_in' as const }
}

export async function platformMe(c: Context<AppEnv>): Promise<PlatformMeResponse> {
  const db = platformDb(c)
  const session = c.var.platformSession!
  const [user] = await withPlatform(db, (tx) =>
    tx.select().from(platformUsers).where(eq(platformUsers.id, session.platformUserId)),
  )
  if (!user) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return {
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
    session: { expiresAt: session.expiresAt.toISOString(), idleExpiresAt: session.idleExpiresAt.toISOString() },
  }
}

export async function platformSignOut(c: Context<AppEnv>) {
  const { clock, config } = c.var.deps
  const session = c.var.platformSession
  if (session) {
    const db = platformDb(c)
    await withPlatform(db, async (tx) => {
      await tx.update(platformSessions).set({ revokedAt: clock.now() }).where(eq(platformSessions.id, session.id))
      // Prompt 33: a support view was opened from this console; it does not outlive the sign-out. (The grant stays:
      // signing in again can open a new view while it lasts.)
      await tx.execute(
        sql`UPDATE support_sessions SET revoked_at = ${clock.now().toISOString()}::timestamptz
             WHERE platform_user_id = ${session.platformUserId} AND revoked_at IS NULL`,
      )
    })
    await auditPlatform(c, db, { action: 'auth.sign_out', platformUserId: session.platformUserId })
  }
  clearCookie(c, config.auth, 'platform')
  return { status: 'signed_out' as const }
}
