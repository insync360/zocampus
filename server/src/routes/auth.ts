// /api/v1/auth/* (sign-in for schools) and /api/v1/me. Contract: shared/auth.ts; behaviour: src/auth/*.
//
//   GET  /auth/school               which school this address is (null at the root address); issues the CSRF cookie
//   POST /auth/otp/request          parent: send a code             { phone }
//   POST /auth/otp/verify           parent: check it                { phone, code, device? }
//   POST /auth/otp/choose-school    parent: the school picker       { ticket, device? }
//   POST /auth/password/sign-in     staff                           { identifier, password, remember?, device? }
//   POST /auth/totp/setup           staff, after the password: a new authenticator secret
//   POST /auth/totp/verify          staff, after the password       { code }
//   POST /auth/password/forgot      send a reset code               { identifier }
//   POST /auth/password/reset       set a new password              { identifier, code, password }
//   POST /auth/invites              admin/principal: invite staff   { staffId, roles, channel }
//   POST /auth/invites/link         admin/principal: the same invite, the link returned once to share by hand
//   POST /auth/invites/preview      the invite link's details       { token }
//   POST /auth/invites/accept       set a password from an invite   { token, password, code?, remember?, device? }
//   POST /auth/switch-role          { role } among the person's real roles here
//   POST /auth/sign-out             ends the session and removes its devices' push subscriptions
//   GET  /me                        the signed-in person, their roles, staff record and children
//
// The sign-in routes take no Idempotency-Key: they write no school data a retry could duplicate (a repeated code
// request is rate-limited, a code works once). The invite (a signed-in write) is idempotent like every other.
import { and, asc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { rolesAllowedFor, SCHOOL_ROLES, TOTP_ELIGIBLE_ROLES, type MeResponse, type SchoolContext } from '@shared/auth'
import { can } from '@shared/permissions'
import { admissionsOn } from '../admissions/leads'
import { auditAuth } from '../auth/audit'
import { acceptInvite, createInvite, createInviteLink, previewInvite } from '../auth/invites'
import { endSessionCookie, setSessionCookie, signedIn } from '../auth/middleware'
import { myPermissions, principalOf } from '../auth/principal'
import { chooseSchool, requestParentCode, verifyParentCode } from '../auth/parent'
import { MAX_PASSWORD_LENGTH, newPasswordSchema } from '../auth/password'
import { normalizePhone } from '../auth/phone'
import { schoolOfRequest } from '../auth/school-context'
import { revokeSession, rotateSession } from '../auth/sessions'
import { removeSessionSubscriptions } from '../notifications/store'
import {
  requestPasswordReset,
  resetPassword,
  schoolRequiresTotp,
  setUpTotp,
  signInWithPassword,
  verifyStaffTotp,
} from '../auth/staff'
import { findUserById, rolesIn } from '../auth/users'
import { guardians, schools, staff, studentGuardians, students } from '../db/core-schema'
import { withSchool } from '../db/school-scope'
import { hostelOn } from '../hostel/gate'
import { idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import { rateLimit, type RateLimitRule } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'

/** Invites, sent or copied, per person who invites: generous for a school's first day, a stop for a loop. */
export const INVITES_PER_PERSON: RateLimitRule = { name: 'auth-invites', limit: 60, windowSeconds: 15 * 60, by: 'user' }

const phone = z
  .string()
  .max(32)
  .transform((v, ctx) => {
    const normalized = normalizePhone(v)
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid mobile number.' })
      return z.NEVER
    }
    return normalized
  })
const code = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.')
const device = z.enum(['phone', 'desktop']).optional()
const password = newPasswordSchema
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'This link is not valid.')
const identifier = z.string().trim().min(3).max(254)

export function schoolAuthRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/school', permission('public'), async (c) => {
    const school = await schoolOfRequest(c)
    const body: SchoolContext = { school: school ? { name: school.name, subdomain: school.subdomain } : null }
    return c.json(body)
  })

  r.post('/otp/request', permission('public'), validate('json', z.object({ phone })), async (c) =>
    c.json(await requestParentCode(c, c.req.valid('json').phone), 202),
  )

  r.post('/otp/verify', permission('public'), validate('json', z.object({ phone, code, device })), async (c) =>
    c.json(await verifyParentCode(c, c.req.valid('json'))),
  )

  r.post('/otp/choose-school', permission('public'), validate('json', z.object({ ticket: token, device })), async (c) =>
    c.json(await chooseSchool(c, c.req.valid('json'))),
  )

  r.post(
    '/password/sign-in',
    permission('public'),
    // Any length is checked (an old password may predate the rules); only absurd sizes are refused.
    validate(
      'json',
      z.object({
        identifier,
        password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
        remember: z.boolean().default(false),
        device,
      }),
    ),
    async (c) => c.json(await signInWithPassword(c, c.req.valid('json'))),
  )

  r.post('/totp/setup', permission('public'), async (c) => c.json(await setUpTotp(c)))

  r.post('/totp/verify', permission('public'), validate('json', z.object({ code })), async (c) =>
    c.json(await verifyStaffTotp(c, c.req.valid('json').code)),
  )

  r.post('/password/forgot', permission('public'), validate('json', z.object({ identifier })), async (c) =>
    c.json(await requestPasswordReset(c, c.req.valid('json').identifier), 202),
  )

  r.post(
    '/password/reset',
    permission('public'),
    validate('json', z.object({ identifier, code, password })),
    async (c) => c.json(await resetPassword(c, c.req.valid('json'))),
  )

  r.post(
    '/invites',
    permission('users.invite', { scope: 'school-only' }),
    rateLimit(INVITES_PER_PERSON),
    idempotent(),
    validate(
      'json',
      z.object({
        staffId: z.uuid(),
        roles: z.array(z.enum(SCHOOL_ROLES)).min(1).max(8),
        channel: z.enum(['phone', 'email']),
      }),
    ),
    async (c) => c.json(await createInvite(c, c.req.valid('json')), 201),
  )

  // "Copy invite link": the same invite, nothing sent, the plain link in this response only. The idempotency key keeps
  // no body (a replay gets 409 and no link), and the answer is never cached.
  r.post(
    '/invites/link',
    permission('users.invite', { scope: 'school-only' }),
    rateLimit(INVITES_PER_PERSON),
    idempotent({ storeBody: false }),
    validate(
      'json',
      z.object({
        staffId: z.uuid(),
        roles: z.array(z.enum(SCHOOL_ROLES)).min(1).max(8),
        channel: z.enum(['phone', 'email']).optional(),
      }),
    ),
    async (c) => {
      const invite = await createInviteLink(c, c.req.valid('json'))
      c.header('cache-control', 'no-store')
      return c.json(invite, 201)
    },
  )

  r.post('/invites/preview', permission('public'), validate('json', z.object({ token })), async (c) =>
    c.json(await previewInvite(c, c.req.valid('json').token)),
  )

  r.post(
    '/invites/accept',
    permission('public'),
    // For someone who already has an account this is their CURRENT password (any stored one), so the new-password
    // rules are checked by acceptInvite, on the new-account branch only.
    validate(
      'json',
      z.object({
        token,
        password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
        // A copied link onto an account with no password: the code sent to its address (answer code_required).
        code: code.optional(),
        remember: z.boolean().default(false),
        device,
      }),
    ),
    async (c) => c.json(await acceptInvite(c, c.req.valid('json'))),
  )

  r.post(
    '/switch-role',
    permission('signed_in'),
    validate('json', z.object({ role: z.enum(SCHOOL_ROLES) })),
    async (c) => {
      const { db, clock } = c.var.deps
      const session = signedIn(c)
      const { role } = c.req.valid('json')
      const { held, requiresTotp } = await withSchool(db, session.schoolId, async (scope) => ({
        held: await rolesIn(scope, session.userId),
        requiresTotp: await schoolRequiresTotp(scope),
      }))
      const allowed = rolesAllowedFor(
        session.method,
        held.map((h) => h.role),
      )
      if (!allowed.includes(role)) throw new AppError('forbidden', "You don't have that role at this school.")
      // AUTH-4 holds on a switch too: admin and accountant need a session that passed the authenticator.
      if (requiresTotp && TOTP_ELIGIBLE_ROLES.includes(role) && !session.mfaVerifiedAt) {
        throw new AppError('forbidden', 'Sign in again with your authenticator code to use this role.')
      }
      // A new token for the new privileges.
      const { token: fresh, row } = await rotateSession(db, session, clock.now(), { activeRole: role })
      setSessionCookie(c, fresh, row)
      c.set('session', row)
      await auditAuth(c, {
        action: 'auth.role_switch',
        schoolId: row.schoolId,
        userId: row.userId,
        detail: { from: session.activeRole, to: role },
      })
      return c.json({ status: 'signed_in' as const, activeRole: role })
    },
  )

  r.post('/sign-out', permission('public'), async (c) => {
    const { db, clock } = c.var.deps
    const session = c.var.session ?? c.var.pendingSession
    if (session) {
      await revokeSession(db, session.id, clock.now())
      // Prompt 15: this session's devices stop receiving pushes (the sender also skips any session that has ended).
      // At a suspended school the read-only policy keeps the rows; the ended session already silences them.
      await withSchool(db, session.schoolId, (scope) => removeSessionSubscriptions(scope, session.id))
      await auditAuth(c, { action: 'auth.sign_out', schoolId: session.schoolId, userId: session.userId })
    }
    endSessionCookie(c)
    return c.json({ status: 'signed_out' as const })
  })

  return r
}

export function meRoutes() {
  const r = new Hono<AppEnv>()
  r.get('/me', permission('signed_in'), async (c) => {
    const { db } = c.var.deps
    // A support view (Prompt 33): the platform team member looking, never a person of the school. The office's
    // screens are drawn for it (role admin) with the view-only permissions of a support principal, and `support`
    // tells the app to show its banner on every page.
    const view = c.var.support
    if (view) {
      const permissions = myPermissions(await principalOf(c))
      const school = await withSchoolFor(c, async ({ tx }) => {
        const [row] = await tx.select({ name: schools.name, subdomain: schools.subdomain }).from(schools)
        return row!
      })
      const ends = view.expiresAt.toISOString()
      const me: MeResponse = {
        user: { id: view.platformUserId, name: view.name, phone: null, email: null },
        school,
        roles: [{ role: 'admin', scope: 'school' }],
        activeRole: 'admin',
        staff: null,
        children: [],
        permissions,
        session: { method: 'password', expiresAt: ends, idleExpiresAt: ends },
        today: c.var.deps.clock.todayIST(),
        now: c.var.deps.clock.now().toISOString(),
        support: {
          grantId: view.grantId,
          kind: view.kind,
          name: view.name,
          reason: view.reason,
          grantedBy: view.grantedBy,
          expiresAt: ends,
        },
      }
      return c.json(me)
    }
    const session = signedIn(c)
    const user = await findUserById(db, session.userId)
    if (!user) throw new AppError('unauthorized', 'Sign in to continue.')
    const principal = await principalOf(c)
    const permissions = myPermissions(principal)
    const body = await withSchool(db, session.schoolId, async (scope) => {
      const { tx } = scope
      // Admissions field visits (Phase 4): the app's Admissions tab, for whoever may record visits where the module is on.
      const admissionsField = can(principal, 'admissions.field.visit') && (await admissionsOn(scope))
      // Hostel: the buildings the person is warden of, where the module is on (the app's Hostel tab).
      const hostelBuildingIds =
        principal.hostelBuildingIds?.length && (await hostelOn(scope)) ? [...principal.hostelBuildingIds] : []
      const [school] = await tx.select({ name: schools.name, subdomain: schools.subdomain }).from(schools)
      const all = await rolesIn(scope, user.id)
      const allowed = rolesAllowedFor(
        session.method,
        all.map((h) => h.role),
      )
      const held = all.filter((h) => allowed.includes(h.role))
      const [record] =
        session.method === 'password'
          ? await tx
              .select({ id: staff.id, employeeId: staff.employeeId, name: staff.name, designation: staff.designation })
              .from(staff)
              .where(eq(staff.userId, user.id))
          : []
      const children =
        user.phone && held.some((h) => h.role === 'parent')
          ? await tx
              .selectDistinct({
                id: students.id,
                admissionNo: students.admissionNo,
                firstName: students.firstName,
                lastName: students.lastName,
              })
              .from(guardians)
              .innerJoin(
                studentGuardians,
                and(eq(studentGuardians.schoolId, guardians.schoolId), eq(studentGuardians.guardianId, guardians.id)),
              )
              .innerJoin(
                students,
                and(eq(students.schoolId, studentGuardians.schoolId), eq(students.id, studentGuardians.studentId)),
              )
              .where(and(eq(guardians.phone, user.phone), sql`${students.status} = 'active'`))
              .orderBy(asc(students.firstName))
          : []
      const me: MeResponse = {
        user: { id: user.id, name: user.name, phone: user.phone, email: user.email },
        school: school!,
        roles: held,
        activeRole: session.activeRole,
        staff: record ?? null,
        children: children.map((s) => ({
          id: s.id,
          admissionNo: s.admissionNo,
          name: [s.firstName, s.lastName].filter(Boolean).join(' '),
        })),
        permissions,
        session: {
          method: session.method,
          expiresAt: session.expiresAt.toISOString(),
          idleExpiresAt: session.idleExpiresAt.toISOString(),
        },
        today: c.var.deps.clock.todayIST(),
        now: c.var.deps.clock.now().toISOString(),
        admissionsField,
        ...(hostelBuildingIds.length > 0 ? { hostelBuildingIds } : {}),
      }
      return me
    })
    return c.json(body)
  })
  return r
}
