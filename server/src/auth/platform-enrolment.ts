// A platform team member's enrolment through the one-time link an operator issued (platform-owner.ts):
//
//   POST /api/platform/enrol/preview       { token }            who the link is for (does not use it)
//   POST /api/platform/enrol/password      { token, password }  uses the link: sets the password (scrypt, the same
//                                                               rules as everywhere) and opens a short 'enrolling'
//                                                               session; the link never works again
//   POST /api/platform/enrol/totp/setup                         a new authenticator key for that session to show
//   POST /api/platform/enrol/totp/confirm  { code }             a right code confirms the key and signs them in
//
// An 'enrolling' session can do nothing else: it is not a platform session (authenticatePlatform only sets the user
// for 'active'), and the sign-in code step accepts only 'mfa_pending'. Sign-in itself refuses an account until its
// authenticator is confirmed, so a password set through a link can't be used to enrol from anywhere but here.
// Recovery codes: the platform realm has none (lost authenticator = the operator reissues a link).
// Every step and every refusal is a platform_audit row; the token never is, nor the password or the key.
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { platformEnrolments, platformSessions, platformUsers } from '../db/auth-schema'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { auditPlatform } from './audit'
import { writeCookie } from './cookies'
import { decryptSecret, encryptSecret, hashToken, newToken, newTotpSecret, totpUri, verifyTotp } from './crypto'
import { limitVerify } from './limits'
import { clearFailures, reserveAttempt } from './lockout'
import { liveEnrolment } from './platform-owner'
import { LIFETIMES } from './sessions'
import { totpUnavailable } from './totp-keys'
import { assertNewPassword } from './password'

const plus = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000)

const badLink = () =>
  new AppError('invalid_code', 'This enrolment link has expired or was already used. Ask for a new one.')

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function enrolling(c: Context<AppEnv>) {
  const session = c.var.platformSession
  if (!session || session.state !== 'enrolling') {
    throw new AppError('unauthorized', 'Open your enrolment link again to continue.')
  }
  return session
}

/** Who the link is for, so the page can say so. Doesn't use the link. */
export async function previewEnrolment(c: Context<AppEnv>, token: string): Promise<{ name: string; email: string }> {
  const db = platformDb(c)
  await limitVerify(c)
  const row = await withPlatform(db, (tx) => liveEnrolment(tx, token, c.var.deps.clock.now()))
  if (!row) throw badLink()
  return { name: row.user.name, email: row.user.email }
}

/** Uses the link: the password, then a short enrolling session (its cookie replaces any platform cookie). */
export async function startEnrolment(
  c: Context<AppEnv>,
  input: { token: string; password: string },
): Promise<{ status: 'totp_setup_required' }> {
  const { clock, auth, config } = c.var.deps
  const db = platformDb(c)
  await limitVerify(c)
  const now = clock.now()
  // Checked before the (slow) hash, so a wrong link costs no scrypt; claimed again under a lock below.
  const found = await withPlatform(db, (tx) => liveEnrolment(tx, input.token, now))
  if (!found) {
    await auditPlatform(c, db, { action: 'auth.enrolment_failed', detail: { step: 'password', reason: 'bad_link' } })
    throw badLink()
  }
  // Not built on the team member's own name or email (Prompt 36).
  assertNewPassword(input.password, [found.user.name, found.user.email])
  const passwordHash = await auth.hasher.hash(input.password)
  const token = newToken()
  const life = LIFETIMES.platformEnrolling
  const userId = await withPlatform(db, async (tx) => {
    const row = await liveEnrolment(tx, input.token, now, { lock: true })
    // Single use: only one request can claim the link.
    const claimed = row
      ? await tx
          .update(platformEnrolments)
          .set({ usedAt: now })
          .where(
            and(
              eq(platformEnrolments.id, row.enrolment.id),
              isNull(platformEnrolments.usedAt),
              isNull(platformEnrolments.revokedAt),
            ),
          )
          .returning({ id: platformEnrolments.id })
      : []
    if (!row || claimed.length !== 1) return null
    const id = row.user.id
    // A fresh start: the new password, no authenticator until it is confirmed, every earlier session ended (a
    // reissued link is how an owner who lost their authenticator gets back in).
    await tx
      .update(platformUsers)
      .set({ passwordHash, totpSecret: null, totpEnabledAt: null, totpLastStep: null })
      .where(eq(platformUsers.id, id))
    await tx
      .update(platformSessions)
      .set({ revokedAt: now })
      .where(and(eq(platformSessions.platformUserId, id), isNull(platformSessions.revokedAt)))
    await tx.insert(platformSessions).values({
      id: uuidv7(now.getTime()),
      tokenHash: hashToken(token),
      platformUserId: id,
      state: 'enrolling',
      idleSeconds: life.idleSeconds,
      createdAt: now,
      lastSeenAt: now,
      idleExpiresAt: plus(now, life.idleSeconds),
      expiresAt: plus(now, life.absoluteSeconds),
    })
    return id
  })
  if (!userId) {
    await auditPlatform(c, db, {
      action: 'auth.enrolment_failed',
      platformUserId: found.user.id,
      detail: { step: 'password', reason: 'link_already_used' },
    })
    throw badLink()
  }
  writeCookie(c, config.auth, 'platform', token, plus(now, life.absoluteSeconds))
  c.set('log', c.var.log.child({ platform_user_id: userId }))
  await auditPlatform(c, db, {
    action: 'auth.enrolment_password_set',
    platformUserId: userId,
    detail: { enrolmentId: found.enrolment.id },
  })
  return { status: 'totp_setup_required' }
}

/** The authenticator key to show as a QR code: a new one, or the one already shown and not yet confirmed. */
export async function enrolTotpSetup(c: Context<AppEnv>): Promise<{ secret: string; uri: string }> {
  const { auth } = c.var.deps
  const db = platformDb(c)
  const session = enrolling(c)
  await limitVerify(c)
  const [current] = await withPlatform(db, (tx) =>
    tx.select().from(platformUsers).where(eq(platformUsers.id, session.platformUserId)),
  )
  if (!current || current.totpEnabledAt) {
    throw new AppError('conflict', 'An authenticator is already set up for this account.')
  }
  // The key already shown (a reload of the page) stays the same, so an app that scanned it keeps working.
  if (current.totpSecret) {
    const secret = decryptSecret(auth.secrets, current.totpSecret)
    return { secret, uri: totpUri(secret, current.email, 'School OS Platform') }
  }
  const secret = newTotpSecret()
  const [user] = await withPlatform(db, (tx) =>
    tx
      .update(platformUsers)
      .set({ totpSecret: encryptSecret(auth.secrets, secret), totpLastStep: null })
      .where(
        and(
          eq(platformUsers.id, session.platformUserId),
          isNull(platformUsers.totpEnabledAt),
          isNull(platformUsers.totpSecret),
        ),
      )
      .returning({ email: platformUsers.email }),
  )
  if (!user) throw new AppError('conflict', 'Your authenticator key changed. Reload the page to see it.')
  await auditPlatform(c, db, { action: 'auth.enrolment_totp_issued', platformUserId: session.platformUserId })
  return { secret, uri: totpUri(secret, user.email, 'School OS Platform') }
}

/** The code from the new authenticator: confirms it, and the enrolling session becomes a full platform session. */
export async function enrolTotpConfirm(c: Context<AppEnv>, code: string): Promise<{ status: 'signed_in' }> {
  const { db: appDb, clock, auth, config } = c.var.deps
  const db = platformDb(c)
  const session = enrolling(c)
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
  if (!user?.totpSecret || user.totpEnabledAt) {
    throw new AppError('totp_setup_required', 'Set up your authenticator app first.')
  }
  const sealed = user.totpSecret
  const step = verifyTotp(decryptSecret(auth.secrets, sealed), code, now, user.totpLastStep)
  const token = newToken()
  const life = LIFETIMES.platform
  const done =
    step !== null &&
    (await withPlatform(db, async (tx) => {
      // The key that was shown and checked, still unconfirmed (a setup in another tab would have replaced it).
      const confirmed = await tx
        .update(platformUsers)
        .set({ totpEnabledAt: now, totpLastStep: step })
        .where(
          and(
            eq(platformUsers.id, user.id),
            eq(platformUsers.totpSecret, sealed),
            isNull(platformUsers.totpEnabledAt),
            sql`${platformUsers.passwordHash} IS NOT NULL`,
          ),
        )
        .returning({ id: platformUsers.id })
      if (confirmed.length !== 1) return false
      // A new token for the full session (the enrolling one's token stops working).
      const activated = await tx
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
        .where(
          and(
            eq(platformSessions.id, session.id),
            eq(platformSessions.state, 'enrolling'),
            isNull(platformSessions.revokedAt),
          ),
        )
        .returning({ id: platformSessions.id })
      if (activated.length !== 1) throw new AppError('unauthorized', 'Open your enrolment link again to continue.')
      return true
    }))
  if (!done) {
    await auditPlatform(c, db, {
      action: 'auth.enrolment_failed',
      platformUserId: user.id,
      detail: { step: 'totp', reason: 'wrong_code' },
    })
    if (locks) await auditPlatform(c, db, { action: 'auth.lockout', platformUserId: user.id })
    throw new AppError('invalid_code', 'That code is wrong. Check the time on your phone and try the newest code.')
  }
  await clearFailures(appDb, subject)
  writeCookie(c, config.auth, 'platform', token, plus(now, life.absoluteSeconds))
  c.set('platformUserId', user.id)
  await auditPlatform(c, db, { action: 'auth.totp_enabled', platformUserId: user.id })
  await auditPlatform(c, db, { action: 'auth.enrolment_completed', platformUserId: user.id })
  await auditPlatform(c, db, { action: 'auth.sign_in', platformUserId: user.id, detail: { method: 'enrolment' } })
  return { status: 'signed_in' }
}
