// Parents sign in with their mobile number and a 6-digit code (AUTH-1, AUTH-2).
//
// - Requesting a code always answers the same ("if this number is registered, we sent a code"), and does the same
//   work either way: the guardian lookup runs, a challenge row is written, and the message is sent without waiting
//   for it. Nothing in the response or its timing says whether a number belongs to a parent.
// - Except for one case (WhatsApp sign-in codes, Dec 2026): with WhatsApp wired and no SMS fallback
//   (OtpSender.confirmsCodeDelivery), a known parent whose number WhatsApp refused (not a WhatsApp user) gets 422
//   code_undeliverable ("check the number, or contact your school") instead of waiting for a code that will never
//   come. That answer exists only for a number that IS a parent's and that WhatsApp itself refused, which the owner
//   accepted (spec); the platform's own faults (token, template) never produce it. In that mode every code request,
//   known number or not, answers at exactly CODE_ANSWER_MS after its checks: a known parent's request waits for the
//   send until then, answers 422 only if WhatsApp refused the number by then, else 202, and the send carries on.
// - The code: 6 digits from crypto.randomInt, stored as an HMAC under AUTH_SECRET, single use, 5 minutes, at most 5
//   tries; a new request replaces the previous code. Five wrong codes in a row lock the number for 15 minutes.
// - At a school's address the number must match a guardian there; every guardian row with it links its children.
//   At the root address the number may belong to guardians at several schools: only once the code is verified does
//   the person see those schools (schools_for_phone), as a single-use 5-minute ticket for the school picker. Before
//   that, schools_for_phone only decides whether to send a code.
import { randomInt } from 'node:crypto'
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { OTP_TTL_SECONDS, type SignInResult } from '@shared/auth'
import { isLifecycleState, isReadOnly } from '@shared/lifecycle'
import { otpChallenges } from '../db/auth-schema'
import { guardians } from '../db/core-schema'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError, pgCodeOf } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { auditAuth } from './audit'
import { hashToken, newToken, type SubjectKey } from './crypto'
import { limitCodeRequest, limitVerify } from './limits'
import { assertNotLocked, clearFailures, reserveAttempt } from './lockout'
import { deviceOf, startSession } from './middleware'
import { maskPhone } from './phone'
import { assertOpen, schoolOfRequest, SIGN_IN_STATES, type SchoolInfo } from './school-context'
import type { Device } from './sessions'
import { findOrCreateUserByPhone, findUserById, grantRoles, rolesIn, type UserRow } from './users'

export const MAX_CODE_ATTEMPTS = 5
const TICKET_TTL_MS = 5 * 60_000
/**
 * With delivery confirmed (WhatsApp only): when every code request answers, known number or not (the owner's ruling,
 * 6 Dec 2026). A send still going then carries on, and the answer is 202.
 */
export const CODE_ANSWER_MS = 3_000

/** What `sending` resolved to by the time `deadline` resolves, or `fallback` if it hadn't by then. */
export async function outcomeBy<T>(sending: Promise<T>, deadline: Promise<void>, fallback: T): Promise<T> {
  let settled: { value: T } | undefined
  void sending.then((value) => {
    settled = { value }
  })
  await deadline
  return settled ? settled.value : fallback
}

const undeliverable = () =>
  new AppError('code_undeliverable', "We couldn't send the code on WhatsApp. Check the number, or contact your school.")

const invalidCode = () =>
  new AppError('invalid_code', 'That code is wrong or has expired. Check it or ask for a new one.')

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

/** The first guardian row with this phone in the school (as the school, through RLS), if any: name and language. */
async function guardianOf(
  db: Database,
  schoolId: string,
  phone: string,
): Promise<{ name: string; language: string } | undefined> {
  return withSchool(db, schoolId, async ({ tx }) => {
    const [row] = await tx
      .select({ name: guardians.name, language: guardians.language })
      .from(guardians)
      .where(eq(guardians.phone, phone))
      .orderBy(guardians.createdAt)
      .limit(1)
    return row
  })
}

export interface PhoneSchool {
  id: string
  name: string
  subdomain: string
}

/** schools_for_phone (SECURITY DEFINER, on the allowlist): open schools with a guardian holding this phone. */
export async function schoolsForPhone(db: Database, phone: string): Promise<PhoneSchool[]> {
  const result = await db.execute<{ id: string; name: string; subdomain: string }>(
    sql`SELECT id::text AS id, name, subdomain FROM schools_for_phone(${phone}) ORDER BY name`,
  )
  return result.rows
}

export async function requestParentCode(c: Context<AppEnv>, phone: string): Promise<{ status: 'sent' }> {
  const { db, clock, auth } = c.var.deps
  const now = clock.now()
  const school = await schoolOfRequest(c)
  if (school) assertOpen(school)
  const subject = auth.secrets.subject(`phone:${phone}`)
  await limitCodeRequest(c, subject.hash)
  await assertNotLocked(db, subject, now)

  // The schools this number belongs to: the request's school, or at the root address every school with a guardian
  // holding it. The gateway checks the message against each (a school in UAT delivers only to its whitelist).
  const confirm = auth.sender.confirmsCodeDelivery
  // Started before anything that depends on whether the number is a parent's (see the header).
  const answerAt = confirm ? auth.wait(CODE_ANSWER_MS) : undefined
  const guardian = school ? await guardianOf(db, school.id, phone) : undefined
  const schoolIds = school
    ? guardian !== undefined
      ? [school.id]
      : []
    : (await schoolsForPhone(db, phone)).map((s) => s.id)
  const registered = schoolIds.length > 0
  // The code goes in the parent's language (at the root address, as the first of their schools has it).
  const language =
    guardian?.language ?? (registered && !school ? (await guardianOf(db, schoolIds[0]!, phone))?.language : undefined)
  const code = newCode()
  await db.transaction(async (tx) => {
    // A new code replaces any earlier one for this number.
    await tx
      .update(otpChallenges)
      .set({ consumedAt: now })
      .where(
        and(
          inArray(otpChallenges.subjectHash, subject.hashes),
          eq(otpChallenges.purpose, 'parent_sign_in'),
          isNull(otpChallenges.consumedAt),
        ),
      )
    await tx.insert(otpChallenges).values({
      id: uuidv7(now.getTime()),
      purpose: 'parent_sign_in',
      subjectHash: subject.hash,
      schoolId: school?.id ?? null,
      codeHash: auth.secrets.codeHash(code),
      createdAt: now,
      expiresAt: new Date(now.getTime() + OTP_TTL_SECONDS * 1000),
    })
  })
  let outcome: 'sent' | 'undeliverable' = 'sent'
  if (registered) {
    const sending = auth.sender
      .deliver({
        channel: 'sms',
        to: phone,
        purpose: 'sign_in_code',
        code,
        schoolName: school?.name,
        schoolIds,
        language,
      })
      .catch((error: unknown) => {
        c.var.log.error({ err: error, recipient: maskPhone(phone) }, 'sending a code failed')
        return 'sent' as const
      })
    // Not awaited unless delivery is confirmed (see the header): the response must not wait on (or reveal) the send.
    if (answerAt) outcome = await outcomeBy(sending, answerAt, 'sent')
  }
  await answerAt
  if (outcome === 'undeliverable') throw undeliverable()
  return { status: 'sent' }
}

/**
 * Checks a code against the newest live challenge for the subject (and school). The attempt is reserved against the
 * subject (lockout) and claimed on the challenge (5 tries) *before* the comparison, both atomically, so parallel
 * guesses can't get more tries than sequential ones. A failure is audited. Returns the consumed challenge.
 */
export async function checkCode(
  c: Context<AppEnv>,
  opts: {
    purpose: 'parent_sign_in' | 'password_reset' | 'invite_address'
    subject: SubjectKey
    code: string
    schoolId: string | null
  },
): Promise<typeof otpChallenges.$inferSelect> {
  const { db, clock, auth } = c.var.deps
  const now = clock.now()
  await limitVerify(c)
  const { locks } = await reserveAttempt(db, opts.subject, now)
  const t = otpChallenges
  const live = and(
    inArray(t.subjectHash, opts.subject.hashes),
    eq(t.purpose, opts.purpose),
    isNull(t.consumedAt),
    gt(t.expiresAt, now),
    sql`${t.attempts} < ${MAX_CODE_ATTEMPTS}`,
    // A sign-in code, or a copied invite link's address code (invites.ts), is for the school it was asked at.
    opts.purpose === 'parent_sign_in' || opts.purpose === 'invite_address'
      ? opts.schoolId
        ? eq(t.schoolId, opts.schoolId)
        : isNull(t.schoolId)
      : undefined,
  )
  // Claim one try on the newest live challenge (a challenge with 5 tries used is no longer live).
  const [challenge] = await db
    .update(t)
    .set({ attempts: sql`${t.attempts} + 1` })
    .where(eq(t.id, sql`(SELECT ${t.id} FROM ${t} WHERE ${live} ORDER BY ${t.createdAt} DESC LIMIT 1 FOR UPDATE)`))
    .returning()
  const matches = challenge !== undefined && auth.secrets.codeMatches(opts.code, challenge.codeHash)
  if (!matches) {
    const action = opts.purpose === 'password_reset' ? 'auth.password_reset_failed' : 'auth.sign_in_failed'
    await auditAuth(c, { action, schoolId: opts.schoolId, detail: { method: 'otp', reason: 'wrong_code' } })
    if (locks) await auditAuth(c, { action: 'auth.lockout', schoolId: opts.schoolId, detail: { method: 'otp' } })
    throw invalidCode()
  }
  // Single use, even under concurrent requests with the same code: only one UPDATE consumes it.
  const consumed = await db
    .update(t)
    .set({ consumedAt: now })
    .where(and(eq(t.id, challenge.id), isNull(t.consumedAt)))
    .returning({ id: t.id })
  if (!consumed.length) throw invalidCode()
  await clearFailures(db, opts.subject)
  return challenge
}

export async function verifyParentCode(
  c: Context<AppEnv>,
  input: { phone: string; code: string; device?: Device },
): Promise<SignInResult> {
  const { db, clock, auth } = c.var.deps
  const now = clock.now()
  const school = await schoolOfRequest(c)
  if (school) assertOpen(school)
  const subject = auth.secrets.subject(`phone:${input.phone}`)
  const challenge = await checkCode(c, {
    purpose: 'parent_sign_in',
    subject,
    code: input.code,
    schoolId: school?.id ?? null,
  })
  const device = deviceOf(c, input.device)

  if (school) {
    const user = await parentAtSchool(c, school, input.phone)
    return startParentSession(c, user, school, device)
  }

  const schools = await schoolsForPhone(db, input.phone)
  if (!schools.length) return notAParent(c, null)
  const name = (await guardianOf(db, schools[0]!.id, input.phone))?.name ?? input.phone
  const user = await findOrCreateUserByPhone(db, input.phone, name, now)
  // Locally (no school addresses) one school signs in here; with addresses the session must start at the school's
  // own address, so even a single school goes through the ticket.
  if (schools.length === 1 && !c.var.deps.config.auth.schoolBaseDomain) {
    const only = schools[0]!
    return startParentSession(c, user, { ...only, lifecycleState: 'live' }, device)
  }
  const ticket = newToken()
  await db
    .update(otpChallenges)
    .set({
      ticketHash: hashToken(ticket),
      ticketUserId: user.id,
      ticketSchoolIds: schools.map((s) => s.id),
      ticketExpiresAt: new Date(now.getTime() + TICKET_TTL_MS),
    })
    .where(eq(otpChallenges.id, challenge.id))
  return { status: 'choose_school', ticket, schools: schools.map(({ name, subdomain }) => ({ name, subdomain })) }
}

/**
 * A parent whose code checked out, at a school known from the request: the guardian's account (created on first
 * sign-in) or, for a number no guardian there has, the same answer as a wrong code.
 */
async function parentAtSchool(c: Context<AppEnv>, school: SchoolInfo, phone: string): Promise<UserRow> {
  const { db, clock } = c.var.deps
  const name = (await guardianOf(db, school.id, phone))?.name
  if (!name) return notAParent(c, school.id)
  return findOrCreateUserByPhone(db, phone, name, clock.now())
}

/**
 * The native app's code check (routes/auth-app.ts): only at the school in X-School (no school picker; the app found
 * its school first), with the same answers as the web. Returns the person, already holding the parent role there; the
 * caller starts the app session.
 */
export async function verifyParentCodeAtSchool(
  c: Context<AppEnv>,
  school: SchoolInfo,
  input: { phone: string; code: string },
): Promise<UserRow> {
  const subject = c.var.deps.auth.secrets.subject(`phone:${input.phone}`)
  await checkCode(c, { purpose: 'parent_sign_in', subject, code: input.code, schoolId: school.id })
  const user = await parentAtSchool(c, school, input.phone)
  await admitParent(c, user, school)
  return user
}

/** The school picker's second step, at the chosen school's address. */
export async function chooseSchool(
  c: Context<AppEnv>,
  input: { ticket: string; device?: Device },
): Promise<SignInResult> {
  const { db, clock } = c.var.deps
  const now = clock.now()
  const school = await schoolOfRequest(c)
  if (!school) throw new AppError('school_required', 'Open the school you picked to continue.')
  assertOpen(school)
  await limitVerify(c)
  const t = otpChallenges
  // Single use: clearing the ticket is the claim.
  const [claimed] = await db
    .update(t)
    .set({ ticketHash: null, ticketExpiresAt: null })
    .where(
      and(
        eq(t.ticketHash, hashToken(input.ticket)),
        gt(t.ticketExpiresAt, now),
        sql`${school.id}::uuid = ANY(${t.ticketSchoolIds})`,
      ),
    )
    .returning({ userId: t.ticketUserId })
  if (!claimed?.userId) throw invalidCode()
  const user = await findUserById(db, claimed.userId)
  if (!user?.phone || !(await guardianOf(db, school.id, user.phone))) return notAParent(c, school.id)
  return startParentSession(c, user, school, deviceOf(c, input.device))
}

async function startParentSession(
  c: Context<AppEnv>,
  user: UserRow,
  school: SchoolInfo,
  device: Device,
): Promise<SignInResult> {
  await admitParent(c, user, school)
  await startSession(c, {
    userId: user.id,
    schoolId: school.id,
    method: 'otp',
    activeRole: 'parent',
    state: 'active',
    device,
    remember: false,
  })
  await auditAuth(c, { action: 'auth.sign_in', schoolId: school.id, userId: user.id, detail: { method: 'otp' } })
  return { status: 'signed_in', activeRole: 'parent' }
}

/**
 * The step before any session (web or app): the person may sign in here, and holds the parent role (granted on the
 * first sign-in).
 */
async function admitParent(c: Context<AppEnv>, user: UserRow, school: SchoolInfo): Promise<void> {
  const { db, clock } = c.var.deps
  if (user.disabledAt || !SIGN_IN_STATES.has(school.lifecycleState)) throw invalidCode()
  // A returning parent already holds the role: no write, so a suspended (read-only) school still lets them in. A
  // first sign-in grants it, which a read-only school refuses (migration 0006's RESTRICTIVE policies).
  // (The school's state can be a minute old here: a refusal from the database means the same thing.)
  const granted = await withSchool(db, school.id, async (scope) => {
    if ((await rolesIn(scope, user.id)).some((r) => r.role === 'parent')) return true
    if (isLifecycleState(school.lifecycleState) && isReadOnly(school.lifecycleState)) return false
    await grantRoles(scope, user.id, ['parent'], clock.now())
    return true
  }).catch((error: unknown) => {
    if (pgCodeOf(error) === '42501') return false
    throw error
  })
  if (!granted) throw new AppError('school_unavailable', 'Sign-in is not available for this school right now.')
}

/** The code was right but the number belongs to no parent here: the same answer as a wrong code. */
async function notAParent(c: Context<AppEnv>, schoolId: string | null): Promise<never> {
  await auditAuth(c, { action: 'auth.sign_in_failed', schoolId, detail: { method: 'otp', reason: 'not_a_guardian' } })
  throw invalidCode()
}
