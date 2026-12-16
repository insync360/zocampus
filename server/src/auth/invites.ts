// Staff invites (AUTH-3): an admin invites a staff member by phone or email; the link carries a 32-byte token (only
// its sha256 is stored), works once, for 7 days. The link is sent by SMS or email, or (createInviteLink, Dec 2026)
// handed back once to the inviter to share by hand. Accepting it sets a password (or, for someone who already has one,
// e.g. a parent who now also teaches, checks it), links the staff record to the person, grants the invited roles and
// signs them in. Inviting again replaces an unused invite.
//
// Who may invite: the admin and the principal, until Prompt 6 brings can().
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import {
  isSchoolRole,
  OTP_TTL_SECONDS,
  rolesAllowedFor,
  TOTP_ELIGIBLE_ROLES,
  type InviteAcceptResult,
  type SchoolRole,
} from '@shared/auth'
import { otpChallenges, staffInvites, userRoles } from '../db/auth-schema'
import { schools, staff } from '../db/core-schema'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import { firstExactOrigin } from '../http/origins'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { auditAuth } from './audit'
import { hashToken, newToken, sameHash, type AuthSecrets } from './crypto'
import { limitCodeRequest, limitInviteCheck } from './limits'
import { assertNotLocked, clearFailures, PASSWORD_MAX_FAILURES, reserveAttempt } from './lockout'
import { deviceOf, signedIn, startSession } from './middleware'
import { maskEmail, maskPhone } from './phone'
import { checkCode, newCode } from './parent'
import type { AuthConfig } from './config'
import { requireOpenSchool } from './school-context'
import type { Device } from './sessions'
import { schoolRequiresTotp } from './staff'
import {
  credentialsOf,
  findUserBy,
  findUserById,
  grantRoles,
  landingRole,
  rolesIn,
  setPasswordHash,
  type UserRow,
} from './users'
import { users } from '../db/auth-schema'
import { assertNewPassword } from './password'

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000
/**
 * Who may invite, and which roles they may hand out (until Prompt 6's can()): the admin any staff role; the principal
 * neither admin nor principal (nobody creates someone more powerful than themselves) nor accountant (money access is
 * the admin's to give).
 */
export const GRANTABLE: Partial<Record<SchoolRole, readonly SchoolRole[]>> = {
  admin: [
    'teacher',
    'principal',
    'staff',
    'admin',
    'accountant',
    'front_office',
    'counsellor',
    'sales_executive',
    'warden',
  ],
  principal: ['teacher', 'staff', 'front_office', 'counsellor', 'sales_executive', 'warden'],
}

/** Whether someone holding `held` may hand out every one of `roles`. */
export function mayGrant(held: readonly SchoolRole[], roles: readonly SchoolRole[]): boolean {
  return held.some((h) => {
    const grantable = GRANTABLE[h]
    return grantable !== undefined && roles.every((r) => grantable.includes(r))
  })
}

const badInvite = () =>
  new AppError('invalid_code', 'This invite link has expired or was already used. Ask the school office for a new one.')

export function inviteLink(
  auth: Pick<AuthConfig, 'schoolBaseDomain' | 'schoolResolution' | 'appBaseUrl'>,
  appOrigins: string[],
  subdomain: string,
  token: string,
): string {
  // The token goes in the fragment, which browsers never send to a server (or put in access logs).
  if (auth.schoolResolution === 'subdomain' && auth.schoolBaseDomain) {
    return `https://${subdomain}.${auth.schoolBaseDomain}/sign-in/invite#token=${token}`
  }
  const origin = auth.appBaseUrl ?? firstExactOrigin(appOrigins) ?? 'http://localhost:5173'
  // One host, one school: the address already says which; otherwise (locally) ?school= does.
  if (auth.schoolResolution === 'default') return `${origin}/sign-in/invite#token=${token}`
  return `${origin}/sign-in/invite?school=${subdomain}#token=${token}`
}

/** How the link reaches the person: sent by SMS or email, or ("Copy link") handed to the office to share themselves. */
export type InviteDelivery = 'sms' | 'email' | 'link'

/** A sent invite: the link goes by SMS or email and never comes back to the inviter. */
export async function createInvite(
  c: Context<AppEnv>,
  input: { staffId: string; roles: SchoolRole[]; channel: 'phone' | 'email' },
): Promise<{ inviteId: string; expiresAt: string }> {
  const { auth } = c.var.deps
  const session = signedIn(c)
  const issued = await issueInvite(c, { ...input, delivery: input.channel === 'phone' ? 'sms' : 'email' })
  void auth.sender
    .deliver({
      channel: input.channel === 'phone' ? 'sms' : 'email',
      to: issued.to,
      purpose: 'invite',
      link: issued.link,
      schoolName: issued.schoolName,
      schoolIds: [session.schoolId],
    })
    .catch((error: unknown) =>
      c.var.log.error({ err: error, recipient: maskPhone(issued.to) }, 'sending an invite failed'),
    )
  return { inviteId: issued.inviteId, expiresAt: issued.expiresAt }
}

/**
 * "Copy invite link" (launch fix, 9 Dec 2026): the same invite, but nothing is sent; the plain link is returned to the
 * inviter, this once, to share by hand (WhatsApp). The token is still stored only as its sha256, and the route keeps
 * no idempotency body, so this response is the only place the link ever exists. Don't log it.
 *
 * The invite is bound to one address, as every invite is: the account it creates or finds is the one with the staff
 * record's phone (or, with no phone, its email), and the link stops working if that address changes. But nothing went
 * to that address, so holding the link proves nothing about it (review, 9 Dec 2026): the invite is marked
 * delivery 'link', and accepting it on an address that already has an account with no password (every parent's) first
 * needs a code sent to that address (acceptInvite). A new address, or an account with a password, works as for a sent
 * invite: there is nobody else's account to take, or the account's own password is the proof.
 */
export async function createInviteLink(
  c: Context<AppEnv>,
  input: { staffId: string; roles: SchoolRole[]; channel?: 'phone' | 'email' },
): Promise<{ inviteId: string; expiresAt: string; link: string; name: string; channel: 'phone' | 'email' }> {
  const issued = await issueInvite(c, { ...input, delivery: 'link' })
  return {
    inviteId: issued.inviteId,
    expiresAt: issued.expiresAt,
    link: issued.link,
    name: issued.name,
    channel: issued.channel,
  }
}

/**
 * Writes a new invite (replacing the person's pending ones the inviter could have sent) and audits it. Returns the plain
 * link for the caller to deliver; it is never stored. `channel` is the address the invite proves; for a copied link
 * with none chosen, the record's phone, else its email.
 */
async function issueInvite(
  c: Context<AppEnv>,
  input: { staffId: string; roles: SchoolRole[]; channel?: 'phone' | 'email'; delivery: InviteDelivery },
) {
  const { db, clock } = c.var.deps
  const session = signedIn(c)
  const grantable = GRANTABLE[session.activeRole]
  if (!grantable) throw new AppError('forbidden', 'Only the office can invite staff.')
  if (input.roles.includes('parent')) throw new AppError('validation_failed', 'Parents sign in with their phone.')
  const beyond = input.roles.filter((r) => !grantable.includes(r))
  if (beyond.length) throw new AppError('forbidden', `You can't give the role: ${beyond.join(', ')}.`)
  const now = clock.now()
  const token = newToken()
  const result = await withSchool(db, session.schoolId, async ({ tx, schoolId }) => {
    // Locked, so two invites issued at once for one person run one after the other: the second revokes the first.
    const [person] = await tx.select().from(staff).where(eq(staff.id, input.staffId)).for('update')
    if (!person) throw new AppError('not_found', 'No such staff member.')
    const channel: 'phone' | 'email' = input.channel ?? (person.phone ? 'phone' : 'email')
    const to = channel === 'phone' ? person.phone : person.email
    if (!to) {
      throw new AppError(
        'validation_failed',
        input.channel
          ? `This staff member has no ${input.channel} on record.`
          : 'This staff member has no phone or email on record. Add one to their profile first: they sign in with it.',
      )
    }
    await tx
      .update(staffInvites)
      .set({ revokedAt: now })
      .where(
        and(
          eq(staffInvites.staffId, person.id),
          isNull(staffInvites.acceptedAt),
          isNull(staffInvites.revokedAt),
          // A new invite replaces only pending ones the inviter could have sent: a principal can't cancel an
          // admin's invite that hands out admin.
          sql`${staffInvites.roles} <@ ARRAY[${sql.join(
            grantable.map((r) => sql`${r}`),
            sql`, `,
          )}]::text[]`,
        ),
      )
    const id = uuidv7(now.getTime())
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS)
    await tx.insert(staffInvites).values({
      id,
      schoolId,
      staffId: person.id,
      roles: input.roles,
      channel,
      sentToHash: sentTo(c, channel, to).hash,
      tokenHash: hashToken(token),
      createdBy: session.userId,
      createdAt: now,
      expiresAt,
      delivery: input.delivery === 'link' ? 'link' : 'sent',
    })
    const [school] = await tx.select({ name: schools.name, subdomain: schools.subdomain }).from(schools)
    return { id, expiresAt, to, channel, name: person.name, school: school! }
  })
  await auditAuth(c, {
    action: 'auth.invite_created',
    schoolId: session.schoolId,
    userId: session.userId,
    // Never the link or the token: only how it went out.
    detail: { staffId: input.staffId, roles: input.roles, channel: result.channel, delivery: input.delivery },
  })
  return {
    inviteId: result.id,
    expiresAt: result.expiresAt.toISOString(),
    to: result.to,
    channel: result.channel,
    name: result.name,
    schoolName: result.school.name,
    link: inviteLink(c.var.deps.config.auth, c.var.deps.config.appOrigins, result.school.subdomain, token),
  }
}

async function liveInvite(c: Context<AppEnv>, schoolId: string, token: string) {
  const { db, clock } = c.var.deps
  const now = clock.now()
  return withSchool(db, schoolId, async ({ tx }) => {
    const [row] = await tx
      .select({ invite: staffInvites, staff })
      .from(staffInvites)
      .innerJoin(staff, and(eq(staff.schoolId, staffInvites.schoolId), eq(staff.id, staffInvites.staffId)))
      .where(
        and(
          eq(staffInvites.tokenHash, hashToken(token)),
          isNull(staffInvites.acceptedAt),
          isNull(staffInvites.revokedAt),
          gt(staffInvites.expiresAt, now),
        ),
      )
    return row
  })
}

function sentTo(c: Context<AppEnv>, channel: 'phone' | 'email', to: string) {
  return inviteAddressSubject(c.var.deps.auth.secrets, channel, to)
}

/** The HMAC subject of the address an invite is sent to (stored as staff_invites.sent_to_hash); platform invites too. */
export function inviteAddressSubject(secrets: AuthSecrets, channel: 'phone' | 'email', to: string) {
  return secrets.subject(`invite:${channel}:${channel === 'email' ? to.toLowerCase() : to}`)
}

/**
 * The address the invite proves: the one the link was sent to, and still the staff record's. Only that address
 * finds (or creates) the account, never the record's other contact: an unproven email must never reach the account
 * that owns a phone, or the reverse (a wrong or hostile staff record could otherwise hand someone else's account,
 * a parent's at another school included, to whoever holds the link).
 */
function provenAddress(c: Context<AppEnv>, row: NonNullable<Awaited<ReturnType<typeof liveInvite>>>) {
  const channel = row.invite.channel
  const to = channel === 'phone' ? row.staff.phone : (row.staff.email?.toLowerCase() ?? null)
  if (!to || !sentTo(c, channel, to).hashes.some((h) => sameHash(h, row.invite.sentToHash))) return undefined
  return channel === 'phone' ? { phone: to } : { email: to }
}

/** Whether the platform team member who sent an invite is still enabled (migration 0008, a boolean only). */
async function platformInviterEnabled(db: Database, platformUserId: string | null): Promise<boolean> {
  if (!platformUserId) return false
  const { rows } = await db.execute<{ enabled: boolean }>(
    sql`SELECT platform_user_enabled(${platformUserId}) AS enabled`,
  )
  return rows[0]?.enabled === true
}

async function existingPerson(c: Context<AppEnv>, address: { phone: string } | { email: string }) {
  return findUserBy(c.var.deps.db, address)
}

/** What the set-password screen shows for an invite link. */
export async function previewInvite(c: Context<AppEnv>, token: string) {
  const school = await requireOpenSchool(c)
  await limitInviteCheck(c, hashToken(token).toString('hex'))
  const row = await liveInvite(c, school.id, token)
  const address = row && provenAddress(c, row)
  if (!row || !address) throw badInvite()
  const user = await existingPerson(c, address)
  // The same queries whether or not an account has the address, so the answer's timing doesn't tell them apart.
  const credentials = await credentialsOf(c.var.deps.db, user?.id ?? NO_USER)
  return {
    name: row.staff.name,
    schoolName: school.name,
    roles: row.invite.roles,
    /**
     * True when this person already has a ZoCampus password: the screen asks for it instead of a new one. False for a
     * new address and for an account with no password alike (a parent's): for a copied link, whose holder may be the
     * inviter, nothing here says which (a code to the address comes after the new password, acceptInvite). That an
     * address has a password account stays visible to the link's holder, since the screen must ask for it.
     */
    hasPassword: Boolean(credentials?.passwordHash),
  }
}

export async function acceptInvite(
  c: Context<AppEnv>,
  input: { token: string; password: string; code?: string; device?: Device; remember: boolean },
): Promise<InviteAcceptResult> {
  const { db, clock, auth } = c.var.deps
  const school = await requireOpenSchool(c)
  await limitInviteCheck(c, hashToken(input.token).toString('hex'))
  const row = await liveInvite(c, school.id, input.token)
  const address = row && provenAddress(c, row)
  if (!row || !address) throw badInvite()
  const now = clock.now()

  let user: UserRow | undefined = await existingPerson(c, address)
  const credentials = user ? await credentialsOf(db, user.id) : undefined
  // Set only once the invite is claimed below, so a request that loses the race for the link changes nothing.
  let newHash: string | undefined
  if (user && credentials?.passwordHash) {
    // Someone who already has a password proves it, under the same lockout as signing in.
    const account = auth.secrets.subject(`account:${user.id}`)
    const { locks } = await reserveAttempt(db, account, now, { maxFailures: PASSWORD_MAX_FAILURES })
    const check = await auth.hasher.verify(credentials.passwordHash, input.password)
    if (!check.ok) {
      await auditAuth(c, {
        action: 'auth.sign_in_failed',
        schoolId: school.id,
        userId: user.id,
        detail: { method: 'invite', reason: 'wrong_password' },
      })
      if (locks) await auditAuth(c, { action: 'auth.lockout', schoolId: school.id, userId: user.id })
      throw new AppError('invalid_credentials', 'That is not your current ZoCampus password.')
    }
    await clearFailures(db, account)
  } else {
    // A new password: also not built on the person's or the school's own names (Prompt 36). Checked before any code
    // is sent or used, so a refused password costs no code.
    assertNewPassword(input.password, [row.staff.name, ...Object.values(address), school.name, school.subdomain])
    // A copied link onto someone's existing account with no password (a parent's, at any school): the link's holder
    // may be the inviter, not the address's owner, so the owner proves it with a code first. Nothing changes until then.
    if (user && row.invite.delivery === 'link') {
      if (!input.code) return sendAddressCode(c, school, address)
      await checkCode(c, {
        purpose: 'invite_address',
        subject: addressSubject(c, address),
        code: input.code,
        schoolId: school.id,
      })
    }
    // KNOWN OPEN DECISION (0048 review, still pending with the owner; unchanged on purpose): a copied link (delivery
    // 'link', school or platform made) onto an address with NO account creates the account here without proving the
    // address, so whoever holds the link owns that phone or email on ZoCampus from then on. Don't change this without
    // the owner's decision.
    if (!user) {
      await db
        .insert(users)
        .values({ id: uuidv7(now.getTime()), name: row.staff.name, phone: null, email: null, ...address })
        .onConflictDoNothing()
      user = await existingPerson(c, address)
      if (!user) throw new AppError('conflict', 'Could not create the account. Ask the school office.')
    }
    newHash = await auth.hasher.hash(input.password)
  }
  const person = user

  const granted = (row.invite.roles as string[]).filter(isSchoolRole)
  // A disabled inviter's links stop working too: a school user's, or (onboarding's first admin, Prompt 8) the
  // platform team member's, asked through platform_user_enabled() (app_user can't read platform_users).
  const schoolInviter = row.invite.createdBy
  const inviterDisabled = schoolInviter
    ? Boolean((await findUserById(db, schoolInviter))?.disabledAt)
    : !(await platformInviterEnabled(db, row.invite.createdByPlatform))
  const { held, requiresTotp } = await withSchool(db, school.id, async (scope) => {
    // Single use: only one acceptance can find the invite still open.
    const claimed = await scope.tx
      .update(staffInvites)
      .set({ acceptedAt: now, acceptedUserId: person.id })
      .where(
        and(
          eq(staffInvites.id, row.invite.id),
          isNull(staffInvites.acceptedAt),
          isNull(staffInvites.revokedAt),
          gt(staffInvites.expiresAt, now),
        ),
      )
      .returning({ id: staffInvites.id })
    if (!claimed.length) throw badInvite()
    // The inviter must still be able to hand these roles out (they may have lost the role since sending the link).
    // Their role rows are locked FOR SHARE, so a removal can't slip in between this check and the commit.
    // A platform invite hands out only admin (a CHECK on staff_invites says so too).
    if (inviterDisabled) throw badInvite()
    if (schoolInviter) {
      const inviterRoles = await scope.tx
        .select({ role: userRoles.role })
        .from(userRoles)
        .where(eq(userRoles.userId, schoolInviter))
        .for('share')
      if (!mayGrant(inviterRoles.map((r) => r.role).filter(isSchoolRole), granted)) throw badInvite()
    } else if (!granted.every((r) => r === 'admin')) throw badInvite()
    const linked = await scope.tx
      .update(staff)
      .set({ userId: person.id })
      .where(and(eq(staff.id, row.staff.id), sql`(${staff.userId} IS NULL OR ${staff.userId} = ${person.id})`))
      .returning({ id: staff.id })
    if (!linked.length) throw new AppError('conflict', 'This staff record already belongs to someone else.')
    await grantRoles(scope, person.id, granted, now)
    return {
      held: (await rolesIn(scope, person.id)).map((r) => r.role),
      requiresTotp: await schoolRequiresTotp(scope),
    }
  })
  if (newHash) await setPasswordHash(db, person.id, newHash, now)
  await auditAuth(c, {
    action: 'auth.invite_accepted',
    schoolId: school.id,
    userId: person.id,
    detail: { roles: granted },
  })

  const roles = rolesAllowedFor('password', held)
  const enrolled = Boolean((await credentialsOf(db, person.id))?.totpEnabledAt)
  const needsTotp = enrolled || (requiresTotp && roles.some((r) => TOTP_ELIGIBLE_ROLES.includes(r)))
  const activeRole = landingRole(granted) ?? landingRole(roles)!
  await startSession(c, {
    userId: person.id,
    schoolId: school.id,
    method: 'password',
    activeRole,
    state: needsTotp ? 'mfa_pending' : 'active',
    device: deviceOf(c, input.device),
    remember: input.remember,
  })
  if (needsTotp) return { status: enrolled ? 'totp_required' : 'totp_setup_required' }
  await auditAuth(c, { action: 'auth.sign_in', schoolId: school.id, userId: person.id, detail: { method: 'invite' } })
  return { status: 'signed_in', activeRole }
}

const NO_USER = '00000000-0000-0000-0000-000000000000'

/** The code subject for an address: the parent sign-in's own for a phone, so the two share its request limits. */
function addressSubject(c: Context<AppEnv>, address: { phone: string } | { email: string }) {
  return c.var.deps.auth.secrets.subject('phone' in address ? `phone:${address.phone}` : `email:${address.email}`)
}

/**
 * Sends a 6-digit code to a copied invite link's address (WhatsApp first, then SMS, like a parent's sign-in code; or by
 * email), under the sign-in code limits: 3 per address per 15 minutes, the per-IP limits, and the address's lockout.
 * The code is stored as an HMAC, works once, for 5 minutes, at this school only; asking again replaces it.
 */
async function sendAddressCode(
  c: Context<AppEnv>,
  school: { id: string; name: string },
  address: { phone: string } | { email: string },
): Promise<InviteAcceptResult> {
  const { db, clock, auth } = c.var.deps
  const now = clock.now()
  const subject = addressSubject(c, address)
  await limitCodeRequest(c, subject.hash)
  await assertNotLocked(db, subject, now)
  const code = newCode()
  await db.transaction(async (tx) => {
    await tx
      .update(otpChallenges)
      .set({ consumedAt: now })
      .where(
        and(
          inArray(otpChallenges.subjectHash, subject.hashes),
          eq(otpChallenges.purpose, 'invite_address'),
          isNull(otpChallenges.consumedAt),
        ),
      )
    await tx.insert(otpChallenges).values({
      id: uuidv7(now.getTime()),
      purpose: 'invite_address',
      subjectHash: subject.hash,
      schoolId: school.id,
      codeHash: auth.secrets.codeHash(code),
      createdAt: now,
      expiresAt: new Date(now.getTime() + OTP_TTL_SECONDS * 1000),
    })
  })
  const phone = 'phone' in address
  const to = phone ? address.phone : address.email
  const outcome = await auth.sender
    .deliver({
      channel: phone ? 'sms' : 'email',
      to,
      purpose: 'sign_in_code',
      code,
      schoolName: school.name,
      schoolIds: [school.id],
    })
    .catch((error: unknown) => {
      c.var.log.error({ err: error, recipient: phone ? maskPhone(to) : maskEmail(to) }, 'sending a code failed')
      return 'sent' as const
    })
  if (outcome === 'undeliverable') {
    throw new AppError(
      'code_undeliverable',
      "We couldn't send the code on WhatsApp. Ask the school office to send this invite by email instead.",
    )
  }
  return { status: 'code_required', channel: phone ? 'phone' : 'email', sentTo: phone ? maskPhone(to) : maskEmail(to) }
}
