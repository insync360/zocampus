// Staff sign in at their school's address with an email address or phone number and a password (AUTH-3), then an
// authenticator code when they have one set up or the school requires one for admin and accountant (AUTH-4).
// Forgotten passwords are reset with a 6-digit code sent to the person's phone (or email).
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { OTP_TTL_SECONDS, rolesAllowedFor, TOTP_ELIGIBLE_ROLES, type SchoolRole, type SignInResult } from '@shared/auth'
import { otpChallenges } from '../db/auth-schema'
import { schools } from '../db/core-schema'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { totpUnavailable } from './totp-keys'
import { uuidv7 } from '../lib/uuid'
import { auditAuth } from './audit'
import { decryptSecret, encryptSecret, keyIdOfSealed, newTotpSecret, totpUri, verifyTotp } from './crypto'
import { limitCodeRequest, limitPasswordAttempt } from './limits'
import { assertNotLocked, clearFailures, PASSWORD_MAX_FAILURES, reserveAttempt } from './lockout'
import { deviceOf, setSessionCookie, startSession } from './middleware'
import { checkCode, newCode } from './parent'
import { maskPhone, normalizeIdentifier } from './phone'
import { assertOpen, requireOpenSchool, schoolOfRequest, type SchoolInfo } from './school-context'
import { revokeUserSessions, rotateSession, type Device } from './sessions'
import {
  acceptTotpStep,
  credentialsOf,
  findUserBy,
  findUserById,
  landingRole,
  resealTotp,
  rolesIn,
  setPasswordHash,
  setPendingTotp,
  type CredentialRow,
  type UserRow,
} from './users'
import { assertNewPassword } from './password'

/** A user id no account has: the lookups for a sign-in name nobody has still run, and find nothing. */
const NO_USER = '00000000-0000-0000-0000-000000000000'

const invalidCredentials = () =>
  new AppError('invalid_credentials', 'That sign-in name or password is wrong. Check them and try again.')

/** AUTH-4: schools.settings.auth.requireTotpForAdminAndAccountant, the school's own setting. */
/** schools_for_user (SECURITY DEFINER, on the allowlist): open schools the person holds a role in. */
async function schoolsForUser(db: Database, userId: string): Promise<string[]> {
  const result = await db.execute<{ id: string }>(sql`SELECT id::text AS id FROM schools_for_user(${userId}::uuid)`)
  return result.rows.map((r) => r.id)
}

export async function schoolRequiresTotp(scope: SchoolScope): Promise<boolean> {
  const [row] = await scope.tx.select({ settings: schools.settings }).from(schools)
  const auth = (row?.settings as { auth?: { requireTotpForAdminAndAccountant?: unknown } } | undefined)?.auth
  return auth?.requireTotpForAdminAndAccountant === true
}

export async function signInWithPassword(
  c: Context<AppEnv>,
  input: { identifier: string; password: string; device?: Device; remember: boolean },
): Promise<SignInResult> {
  const { db } = c.var.deps
  const school = await requireOpenSchool(c)
  const { user, roles, credentials } = await checkStaffPassword(c, school, input)
  const enrolled = Boolean(credentials?.totpEnabledAt)
  const required =
    roles.some((r) => TOTP_ELIGIBLE_ROLES.includes(r)) &&
    (await withSchool(db, school.id, (scope) => schoolRequiresTotp(scope)))
  const needsTotp = enrolled || required
  const activeRole = landingRole(roles)!
  await startSession(c, {
    userId: user.id,
    schoolId: school.id,
    method: 'password',
    activeRole,
    state: needsTotp ? 'mfa_pending' : 'active',
    device: deviceOf(c, input.device),
    remember: input.remember,
  })
  if (needsTotp) return { status: enrolled ? 'totp_required' : 'totp_setup_required' }
  await auditAuth(c, { action: 'auth.sign_in', schoolId: school.id, userId: user.id, detail: { method: 'password' } })
  return { status: 'signed_in', activeRole }
}

/**
 * The password step, before any session (web or app): the sign-in name, password, lockouts and limits, and a role at
 * this school. Every failure is the same invalid_credentials (and is audited). Returns the person, the roles they may
 * use here with a password, and their credentials (for the authenticator step).
 */
export async function checkStaffPassword(
  c: Context<AppEnv>,
  school: SchoolInfo,
  input: { identifier: string; password: string },
): Promise<{ user: UserRow; roles: SchoolRole[]; credentials: CredentialRow | undefined }> {
  const { db, clock, auth } = c.var.deps
  // Per person: the lockouts below (10 failed passwords per sign-in name and per account). Per network address only
  // failed attempts count, as a backstop: 60 staff behind one school router all sign in at 8 am.
  const attempt = await limitPasswordAttempt(c)
  const id = normalizeIdentifier(input.identifier)
  const subject = auth.secrets.subject(`login:${id?.value ?? input.identifier.trim().toLowerCase()}`)
  const user = id ? await findUserBy(db, id.kind === 'email' ? { email: id.value } : { phone: id.value }) : undefined
  // Reserved before the check (parallel guesses can't outrun the lockout): per sign-in name, and per account, so the
  // email and the phone don't each get their own 10 tries. A name nobody has gets an "account" of its own, so both
  // cases make the same reservations and the same queries (Prompt 36: no timing difference to tell them apart).
  const account = auth.secrets.subject(user ? `account:${user.id}` : `account:none:${id?.value ?? input.identifier}`)
  const tries = { maxFailures: PASSWORD_MAX_FAILURES }
  const { locks: nameLocks } = await reserveAttempt(db, subject, clock.now(), tries)
  // The sign-in name's own lock answers "locked" (it is the same for a name nobody has). The ACCOUNT's lock, reached
  // through another of its names, is answered like a wrong password: "locked" there would tell whoever locked the
  // email that this phone is the same person's.
  let accountLocked = false
  let locks = nameLocks
  try {
    locks = (await reserveAttempt(db, account, clock.now(), tries)).locks || locks
  } catch (error) {
    if (!(error instanceof AppError && error.code === 'account_locked')) throw error
    accountLocked = true
  }
  const credentials = await credentialsOf(db, user?.id ?? NO_USER)
  // Always one scrypt: against the stored hash, or a dummy for an unknown person (same time either way).
  const check = await auth.hasher.verify(credentials?.passwordHash ?? null, input.password)
  // Membership is read whatever the password result, so a member's wrong password is logged as one (below).
  const held = await withSchool(db, school.id, (scope) => rolesIn(scope, user?.id ?? NO_USER))
  const roles = rolesAllowedFor(
    'password',
    held.map((r) => r.role),
  )
  if (!user || !check.ok || !roles.length || user.disabledAt || accountLocked) {
    const locked = locks
    // An account with no role here is "unknown" to this school's log: saying "wrong password" would tell the school
    // that an account exists for that email or phone elsewhere. A member's wrong password is "wrong_password".
    const reason =
      !user || !roles.length ? 'unknown' : accountLocked ? 'locked' : !check.ok ? 'wrong_password' : 'disabled'
    await auditAuth(c, {
      action: 'auth.sign_in_failed',
      schoolId: school.id,
      userId: user?.id ?? null,
      detail: { method: 'password', reason },
    })
    if (locked) await auditAuth(c, { action: 'auth.lockout', schoolId: school.id, userId: user?.id ?? null })
    throw invalidCredentials()
  }
  await clearFailures(db, subject)
  await clearFailures(db, account)
  await attempt.succeeded(`password:${user.id}`)
  if (check.needsRehash) await setPasswordHash(db, user.id, await auth.hasher.hash(input.password), clock.now())
  return { user, roles, credentials }
}

function pending(c: Context<AppEnv>) {
  const session = c.var.pendingSession
  if (!session) throw new AppError('unauthorized', 'Sign in with your password first.')
  return session
}

/** A new authenticator secret for someone who has none yet (only between the password and the code). */
export async function setUpTotp(c: Context<AppEnv>): Promise<{ secret: string; uri: string }> {
  const { db, auth } = c.var.deps
  const session = pending(c)
  const credentials = await credentialsOf(db, session.userId)
  if (credentials?.totpEnabledAt) {
    throw new AppError('conflict', 'An authenticator is already set up for this account.')
  }
  const user = (await findUserById(db, session.userId))!
  const secret = newTotpSecret()
  await setPendingTotp(db, user.id, encryptSecret(auth.secrets, secret))
  return { secret, uri: totpUri(secret, user.email ?? user.phone ?? user.id, 'ZoCampus') }
}

/** The authenticator step: a right code activates the session (with a new token) for its full lifetime. */
export async function verifyStaffTotp(c: Context<AppEnv>, code: string): Promise<SignInResult> {
  const { db, clock, auth } = c.var.deps
  if (totpUnavailable(c.var.deps)) {
    throw new AppError('service_unavailable', 'Authenticator sign-in is unavailable right now. Please try again later.')
  }
  const session = pending(c)
  const now = clock.now()
  const attempt = await limitPasswordAttempt(c)
  const subject = auth.secrets.subject(`totp:${session.userId}`)
  const { locks } = await reserveAttempt(db, subject, now)
  const credentials = await credentialsOf(db, session.userId)
  if (!credentials?.totpSecret) throw new AppError('totp_setup_required', 'Set up an authenticator app first.')
  const step = verifyTotp(decryptSecret(auth.secrets, credentials.totpSecret), code, now, credentials.totpLastStep)
  const accepted = step !== null && (await acceptTotpStep(db, session.userId, step, now))
  if (!accepted) {
    const locked = locks
    await auditAuth(c, {
      action: 'auth.sign_in_failed',
      schoolId: session.schoolId,
      userId: session.userId,
      detail: { method: 'totp', reason: 'wrong_code' },
    })
    if (locked) await auditAuth(c, { action: 'auth.lockout', schoolId: session.schoolId, userId: session.userId })
    throw new AppError('invalid_code', 'That code is wrong. Check the time on your phone and try the newest code.')
  }
  await clearFailures(db, subject)
  await attempt.succeeded(`totp:${session.userId}`)
  // Sealed under a key from before a rotation: re-seal it under the current one, so the old key can be retired.
  if (keyIdOfSealed(credentials.totpSecret) !== auth.secrets.keyId) {
    const plain = decryptSecret(auth.secrets, credentials.totpSecret)
    await resealTotp(db, session.userId, credentials.totpSecret, encryptSecret(auth.secrets, plain))
  }
  const { token, row } = await rotateSession(db, session, now, { activate: true })
  setSessionCookie(c, token, row)
  c.set('pendingSession', undefined)
  if (!credentials.totpEnabledAt) {
    await auditAuth(c, { action: 'auth.totp_enabled', schoolId: row.schoolId, userId: row.userId })
  }
  await auditAuth(c, {
    action: 'auth.sign_in',
    schoolId: row.schoolId,
    userId: row.userId,
    detail: { method: 'password', totp: true },
  })
  return { status: 'signed_in', activeRole: row.activeRole }
}

/** Sends a reset code when the sign-in name belongs to someone with a password. The answer never says which. */
export async function requestPasswordReset(c: Context<AppEnv>, identifier: string): Promise<{ status: 'sent' }> {
  const { db, clock, auth } = c.var.deps
  const now = clock.now()
  const school = await schoolOfRequest(c)
  if (school) assertOpen(school)
  const id = normalizeIdentifier(identifier)
  const subject = auth.secrets.subject(`reset:${id?.value ?? identifier.trim().toLowerCase()}`)
  await limitCodeRequest(c, subject.hash)
  await assertNotLocked(db, subject, now)
  const user = id ? await findUserBy(db, id.kind === 'email' ? { email: id.value } : { phone: id.value }) : undefined
  // The same queries whether or not the person exists (Prompt 36: no timing difference to tell them apart).
  const credentials = await credentialsOf(db, user?.id ?? NO_USER)
  const schoolIdsAtRoot = school ? [] : await schoolsForUser(db, user?.id ?? NO_USER)
  const code = newCode()
  await db.transaction(async (tx) => {
    await tx
      .update(otpChallenges)
      .set({ consumedAt: now })
      .where(
        and(
          inArray(otpChallenges.subjectHash, subject.hashes),
          eq(otpChallenges.purpose, 'password_reset'),
          isNull(otpChallenges.consumedAt),
        ),
      )
    await tx.insert(otpChallenges).values({
      id: uuidv7(now.getTime()),
      purpose: 'password_reset',
      subjectHash: subject.hash,
      schoolId: school?.id ?? null,
      codeHash: auth.secrets.codeHash(code),
      createdAt: now,
      expiresAt: new Date(now.getTime() + OTP_TTL_SECONDS * 1000),
    })
  })
  if (user && credentials?.passwordHash && !user.disabledAt) {
    const to = user.phone ?? user.email!
    // At the root address: the schools the person holds a role in, so a school in UAT still guards the code.
    const schoolIds = school ? [school.id] : schoolIdsAtRoot
    void auth.sender
      .deliver({
        channel: user.phone ? 'sms' : 'email',
        to,
        purpose: 'reset_code',
        code,
        schoolName: school?.name,
        // Empty only for a person with no role at any open school: the gateway then delivers (their own reset).
        schoolIds,
      })
      .catch((error: unknown) => c.var.log.error({ err: error, recipient: maskPhone(to) }, 'sending a code failed'))
  }
  return { status: 'sent' }
}

/** Sets a new password with a reset code, and ends every session the person had. */
export async function resetPassword(
  c: Context<AppEnv>,
  input: { identifier: string; code: string; password: string },
): Promise<{ status: 'reset' }> {
  const { db, clock, auth } = c.var.deps
  const school = await schoolOfRequest(c)
  if (school) assertOpen(school)
  const id = normalizeIdentifier(input.identifier)
  const subject = auth.secrets.subject(`reset:${id?.value ?? input.identifier.trim().toLowerCase()}`)
  // Before the code is used up: a refused password leaves the code for the next try. Only what the caller typed and the
  // school are context here (checking the account's own name before the code would tell its name to a guesser).
  assertNewPassword(input.password, [input.identifier, school?.name, school?.subdomain])
  await checkCode(c, { purpose: 'password_reset', subject, code: input.code, schoolId: school?.id ?? null })
  const user = id ? await findUserBy(db, id.kind === 'email' ? { email: id.value } : { phone: id.value }) : undefined
  const credentials = user ? await credentialsOf(db, user.id) : undefined
  if (!user || !credentials?.passwordHash || user.disabledAt) {
    throw new AppError('invalid_code', 'That code is wrong or has expired. Check it or ask for a new one.')
  }
  const now = clock.now()
  await setPasswordHash(db, user.id, await auth.hasher.hash(input.password), now)
  const ended = await revokeUserSessions(db, user.id, now)
  // A fresh start for the sign-in name as well.
  await clearFailures(db, auth.secrets.subject(`login:${id!.value}`))
  await auditAuth(c, {
    action: 'auth.password_reset',
    schoolId: school?.id ?? null,
    userId: user.id,
    detail: { sessionsEnded: ended },
  })
  return { status: 'reset' }
}
