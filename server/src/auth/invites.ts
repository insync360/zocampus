// Staff invites (AUTH-3): an admin invites a staff member by phone or email; the link carries a 32-byte token (only
// its sha256 is stored), works once, for 7 days. Accepting it sets a password (or, for someone who already has one,
// e.g. a parent who now also teaches, checks it), links the staff record to the person, grants the invited roles and
// signs them in. Inviting again replaces an unused invite.
//
// Who may invite: the admin and the principal, until Prompt 6 brings can().
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { isSchoolRole, rolesAllowedFor, TOTP_ELIGIBLE_ROLES, type SchoolRole, type SignInResult } from '@shared/auth'
import { staffInvites, userRoles } from '../db/auth-schema'
import { schools, staff } from '../db/core-schema'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import { firstExactOrigin } from '../http/origins'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { auditAuth } from './audit'
import { hashToken, newToken, sameHash, type AuthSecrets } from './crypto'
import { limitVerify } from './limits'
import { clearFailures, PASSWORD_MAX_FAILURES, reserveAttempt } from './lockout'
import { deviceOf, signedIn, startSession } from './middleware'
import { maskPhone } from './phone'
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
  admin: ['teacher', 'principal', 'staff', 'admin', 'accountant', 'front_office', 'counsellor', 'sales_executive'],
  principal: ['teacher', 'staff', 'front_office', 'counsellor', 'sales_executive'],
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

export async function createInvite(
  c: Context<AppEnv>,
  input: { staffId: string; roles: SchoolRole[]; channel: 'phone' | 'email' },
): Promise<{ inviteId: string; expiresAt: string }> {
  const { db, clock, auth } = c.var.deps
  const session = signedIn(c)
  const grantable = GRANTABLE[session.activeRole]
  if (!grantable) throw new AppError('forbidden', 'Only the office can invite staff.')
  if (input.roles.includes('parent')) throw new AppError('validation_failed', 'Parents sign in with their phone.')
  const beyond = input.roles.filter((r) => !grantable.includes(r))
  if (beyond.length) throw new AppError('forbidden', `You can't give the role: ${beyond.join(', ')}.`)
  const now = clock.now()
  const token = newToken()
  const result = await withSchool(db, session.schoolId, async ({ tx, schoolId }) => {
    const [person] = await tx.select().from(staff).where(eq(staff.id, input.staffId))
    if (!person) throw new AppError('not_found', 'No such staff member.')
    const to = input.channel === 'phone' ? person.phone : person.email
    if (!to) throw new AppError('validation_failed', `This staff member has no ${input.channel} on record.`)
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
      channel: input.channel,
      sentToHash: sentTo(c, input.channel, to).hash,
      tokenHash: hashToken(token),
      createdBy: session.userId,
      createdAt: now,
      expiresAt,
    })
    const [school] = await tx.select({ name: schools.name, subdomain: schools.subdomain }).from(schools)
    return { id, expiresAt, to, school: school! }
  })
  void auth.sender
    .deliver({
      channel: input.channel === 'phone' ? 'sms' : 'email',
      to: result.to,
      purpose: 'invite',
      link: inviteLink(c.var.deps.config.auth, c.var.deps.config.appOrigins, result.school.subdomain, token),
      schoolName: result.school.name,
      schoolIds: [session.schoolId],
    })
    .catch((error: unknown) =>
      c.var.log.error({ err: error, recipient: maskPhone(result.to) }, 'sending an invite failed'),
    )
  await auditAuth(c, {
    action: 'auth.invite_created',
    schoolId: session.schoolId,
    userId: session.userId,
    detail: { staffId: input.staffId, roles: input.roles, channel: input.channel },
  })
  return { inviteId: result.id, expiresAt: result.expiresAt.toISOString() }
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
  await limitVerify(c)
  const row = await liveInvite(c, school.id, token)
  const address = row && provenAddress(c, row)
  if (!row || !address) throw badInvite()
  const user = await existingPerson(c, address)
  const credentials = user ? await credentialsOf(c.var.deps.db, user.id) : undefined
  return {
    name: row.staff.name,
    schoolName: school.name,
    roles: row.invite.roles,
    /** True when this person already has a ZoCampus password: the screen asks for it instead of a new one. */
    hasPassword: Boolean(credentials?.passwordHash),
  }
}

export async function acceptInvite(
  c: Context<AppEnv>,
  input: { token: string; password: string; device?: Device; remember: boolean },
): Promise<SignInResult> {
  const { db, clock, auth } = c.var.deps
  const school = await requireOpenSchool(c)
  await limitVerify(c)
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
    // A new password: also not built on the person's or the school's own names (Prompt 36).
    assertNewPassword(input.password, [row.staff.name, ...Object.values(address), school.name, school.subdomain])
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
      .where(and(eq(staffInvites.id, row.invite.id), isNull(staffInvites.acceptedAt), isNull(staffInvites.revokedAt)))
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
