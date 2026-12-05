// /api/v1/auth/app/*: the native app's sign-in (Phase 0). Contract: shared/app-auth.ts; sessions: auth/app-sessions.ts.
// Served on the API host only (APP_API_HOST; apiHostGate answers 404 anywhere else), where no cookie is ever read
// or set. Every route takes X-Device-Id (the install's UUID), and all but refresh and sign-out take X-School.
//
//   POST /auth/app/otp/request        parent: send a code            { phone }                 202 { status: 'sent' }
//   POST /auth/app/otp/verify         parent: check it               { phone, code }           200 AppTokens
//   POST /auth/app/password/sign-in   staff                          { identifier, password }  200 AppTokens
//   POST /auth/app/refresh            the next tokens                { refreshToken }          200 AppTokens
//   POST /auth/app/sign-out           (bearer) ends the session                                204
//
// The answers are the web's: a number no guardian at this school has gets invalid_code (no enumeration), wrong
// credentials invalid_credentials, the same limits and lockouts (plus a per-device allowance: auth/limits.ts). A person
// holding only desk roles gets 403 desk_role_only. An app session never carries a desk role, so the app never asks
// for an authenticator code: even at a school that requires one for admin and accountant, a teacher who is also an
// accountant signs in to the app as a teacher, and that session can't reach the accountant's routes. The same holds
// for a person who has enrolled an authenticator: the app's sign-in is password only, because the session it starts
// never carries a role the authenticator guards (admin, accountant).
//
// Like the web's sign-in, these take no Idempotency-Key: a retry can't duplicate school data (a code works once, a
// refresh token works once, signing out twice ends nothing more).
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { appRolesOf, isAppRole, type AppRole, type AppTokens } from '@shared/app-auth'
import { rolesAllowedFor, type SignInMethod } from '@shared/auth'
import { issueAppSession, refreshAppSession, type AppSessionTokens } from '../auth/app-sessions'
import { signOutAppSession } from '../auth/app-sign-out'
import { auditAuth } from '../auth/audit'
import { entitlement, signedIn } from '../auth/middleware'
import { verifyParentCodeAtSchool, requestParentCode } from '../auth/parent'
import { MAX_PASSWORD_LENGTH } from '../auth/password'
import { normalizePhone } from '../auth/phone'
import { requireOpenSchool } from '../auth/school-context'
import { checkStaffPassword } from '../auth/staff'
import { rolesIn } from '../auth/users'
import { withSchool } from '../db/school-scope'
import { permission } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'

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
const identifier = z.string().trim().min(3).max(254)
/** newToken(): 32 random bytes, base64url. */
const refreshToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'This sign-in has ended. Sign in again.')

/** Every app route: the install's device id. Hono hands headers over with lowercase names. */
const deviceHeaders = z.object({ 'x-device-id': z.uuid().transform((v) => v.toLowerCase()) })

const deskRoleOnly = () =>
  new AppError('desk_role_only', 'Your role here is for the office: use ZoCampus on a computer.')

function tokens(issued: AppSessionTokens, role: AppRole, roles: AppRole[]): AppTokens {
  return {
    accessToken: issued.accessToken,
    refreshToken: issued.refreshToken,
    accessExpiresAt: issued.accessExpiresAt.toISOString(),
    role,
    roles,
  }
}

async function startAppSession(
  c: Context<AppEnv>,
  input: { userId: string; schoolId: string; method: SignInMethod; roles: AppRole[]; deviceId: string },
): Promise<AppTokens> {
  const role = input.roles[0]
  if (!role) throw deskRoleOnly()
  const issued = await issueAppSession(c.var.deps.db, {
    userId: input.userId,
    schoolId: input.schoolId,
    method: input.method,
    activeRole: role,
    deviceId: input.deviceId,
    now: c.var.deps.clock.now(),
  })
  await auditAuth(c, {
    action: 'auth.sign_in',
    schoolId: input.schoolId,
    userId: input.userId,
    detail: { method: input.method, client: 'app' },
  })
  return tokens(issued, role, input.roles)
}

export function appAuthRoutes() {
  const r = new Hono<AppEnv>()

  r.post(
    '/otp/request',
    permission('public'),
    validate('header', deviceHeaders),
    validate('json', z.object({ phone })),
    async (c) => {
      // The app always names its school: there is no school picker here.
      await requireOpenSchool(c)
      return c.json(await requestParentCode(c, c.req.valid('json').phone), 202)
    },
  )

  r.post(
    '/otp/verify',
    permission('public'),
    validate('header', deviceHeaders),
    validate('json', z.object({ phone, code })),
    async (c) => {
      const school = await requireOpenSchool(c)
      const user = await verifyParentCodeAtSchool(c, school, c.req.valid('json'))
      // A code proves the phone only, so it unlocks the parent role and nothing else (rolesAllowedFor).
      const held = await withSchool(c.var.deps.db, school.id, (scope) => rolesIn(scope, user.id))
      const roles = appRolesOf(
        rolesAllowedFor(
          'otp',
          held.map((h) => h.role),
        ),
      )
      const body = await startAppSession(c, {
        userId: user.id,
        schoolId: school.id,
        method: 'otp',
        roles,
        deviceId: c.req.valid('header')['x-device-id'],
      })
      return c.json(body)
    },
  )

  r.post(
    '/password/sign-in',
    permission('public'),
    validate('header', deviceHeaders),
    // Any length is checked (an old password may predate the rules); only absurd sizes are refused.
    validate('json', z.object({ identifier, password: z.string().min(1).max(MAX_PASSWORD_LENGTH) })),
    async (c) => {
      const school = await requireOpenSchool(c)
      const { user, roles } = await checkStaffPassword(c, school, c.req.valid('json'))
      const appRoles = appRolesOf(roles)
      if (!appRoles.length) {
        await auditAuth(c, {
          action: 'auth.sign_in_failed',
          schoolId: school.id,
          userId: user.id,
          detail: { method: 'password', client: 'app', reason: 'desk_role_only' },
        })
        throw deskRoleOnly()
      }
      // No authenticator step: no app role is one a school can require it for (TOTP_ELIGIBLE_ROLES).
      const body = await startAppSession(c, {
        userId: user.id,
        schoolId: school.id,
        method: 'password',
        roles: appRoles,
        deviceId: c.req.valid('header')['x-device-id'],
      })
      return c.json(body)
    },
  )

  r.post(
    '/refresh',
    permission('public'),
    // A refresh token is 256 random bits, so this is not about guessing: it caps what one address can make the
    // database do (each refresh is a locked transaction). The app refreshes at most once per 15 minutes per session.
    rateLimit({ name: 'app_refresh', limit: 60, windowSeconds: 60, by: 'ip' }),
    validate('header', deviceHeaders),
    validate('json', z.object({ refreshToken })),
    async (c) => {
      const { db, clock } = c.var.deps
      const result = await refreshAppSession(db, c.req.valid('json').refreshToken, clock.now(), {
        deviceId: c.req.valid('header')['x-device-id'],
        // Still the session's role, and the school still open: otherwise the app is signed out, not refreshed (a
        // refreshed token the next request refuses would only loop).
        entitled: async (session) => {
          const { entitled, schoolOpen } = await entitlement(db, session)
          return entitled && schoolOpen
        },
        // A reused token is either a bug in the app or a copied token: the school's log says so.
        onReuse: (whose) =>
          auditAuth(c, {
            action: 'auth.refresh_reused',
            schoolId: whose.schoolId,
            userId: whose.userId,
            detail: { client: 'app' },
          }),
      })
      if ('error' in result) {
        if (result.error === 'refresh_reused') {
          throw new AppError('refresh_reused', 'This sign-in was used twice, so it has ended. Sign in again.')
        }
        throw new AppError('refresh_invalid', 'This sign-in has ended. Sign in again.')
      }
      const { session } = result
      if (!isAppRole(session.activeRole))
        throw new AppError('refresh_invalid', 'This sign-in has ended. Sign in again.')
      const activeRole = session.activeRole
      const held = await withSchool(db, session.schoolId, (scope) => rolesIn(scope, session.userId))
      const roles = appRolesOf(
        rolesAllowedFor(
          session.method,
          held.map((h) => h.role),
        ),
      )
      return c.json(tokens(result, activeRole, roles))
    },
  )

  r.post('/sign-out', permission('signed_in'), validate('header', deviceHeaders), async (c) => {
    const { db, clock } = c.var.deps
    const session = signedIn(c)
    // The hooks (lane 0c: the session's push devices) and the revocation commit together, or not at all.
    await signOutAppSession(db, session, clock.now())
    await auditAuth(c, {
      action: 'auth.sign_out',
      schoolId: session.schoolId,
      userId: session.userId,
      detail: { client: 'app' },
    })
    return c.body(null, 204)
  })

  return r
}
