// Request middleware for sign-in: CSRF protection, the school session (authenticate) and the guard routes use
// (requireSession). The platform team's equivalents are in platform.ts.
import type { Context, MiddlewareHandler } from 'hono'
import { sql } from 'drizzle-orm'
import { isAppRole } from '@shared/app-auth'
import { rolesAllowedFor, TOTP_ELIGIBLE_ROLES, type SchoolRole, type SignInMethod } from '@shared/auth'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { originMatcher } from '../http/origins'
import { clearCookie, readCookie, writeCookie } from './cookies'
import { newToken, sameHash } from './crypto'
import { isApiHostRequest, schoolOfRequest, SIGN_IN_STATES, viewerHost, type SchoolInfo } from './school-context'
import { createSession, findSession, revokeSession, touchSession, type Device, type SessionRow } from './sessions'
import { supportScope } from '../support/context'
import { recordSupportRequest } from '../support/audit'
import { clearSupportCookie, findSupportView, readSupportCookie, supportViewAtOwnSchool } from './support-session'

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const CSRF_COOKIE_MS = 365 * 24 * 3600 * 1000

/**
 * CSRF protection for cookie-authenticated writes. Two layers:
 * 1. Origin: a write whose Origin header is present must come from our own origin (the request's host) or an
 *    APP_ORIGINS entry (https://*.<domain> there means one school subdomain: http/origins.ts). Browsers always send
 *    Origin on cross-site POSTs.
 * 2. Double submit: a write that carries a session cookie, and every sign-in write (login CSRF), must echo the
 *    readable CSRF cookie in an X-CSRF-Token header. A page on another origin can't read our cookie, so it can't
 *    forge the header; with `__Host-` cookies a sibling subdomain (another school's address) can't plant one either.
 * Why not rely on SameSite=Lax and CORS alone: two schools' subdomains are the same *site*, so Lax cookies travel on
 * requests one school's page makes to another's, and a simple form POST (text/plain) needs no CORS preflight. The
 * Idempotency-Key header doesn't help: any page can make one up.
 * The CSRF cookie is issued on the first API response that finds none (the app's first call is a GET).
 */
export function csrfProtection(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    // The native app's API host never reads a cookie (authenticate()), so there is nothing to forge: a request there
    // proves who it is with its bearer token, which a page on another origin can't make the browser send.
    if (isApiHostRequest(c)) return next()
    const { auth } = c.var.deps.config
    const cookie = readCookie(c, auth, 'csrf')
    // As long-lived as the longest session, so a browser restart doesn't leave a signed-in person without one.
    if (!cookie) writeCookie(c, auth, 'csrf', newToken(), new Date(c.var.deps.clock.now().getTime() + CSRF_COOKIE_MS))
    if (UNSAFE.has(c.req.method)) {
      const origin = c.req.header('origin')
      if (origin && !originMatcher(c.var.deps.config.appOrigins)(origin) && !ownOrigin(c, origin)) {
        throw new AppError('csrf_failed', 'This request came from another site and was refused.')
      }
      const hasSession = Boolean(
        readCookie(c, auth, 'session') || readCookie(c, auth, 'platform') || readCookie(c, auth, 'support'),
      )
      // Sign-in and the platform team's enrolment (/auth/, /enrol/) need it before any session exists: login CSRF.
      if (hasSession || /\/(auth|enrol)\//.test(c.req.path)) {
        const header = c.req.header('x-csrf-token')
        if (!cookie || !header || !sameHash(cookie, header)) {
          throw new AppError('csrf_failed', 'Your session needs refreshing. Reload the page and try again.')
        }
      }
    }
    await next()
  }
}

function ownOrigin(c: Context<AppEnv>, origin: string): boolean {
  const { config } = c.var.deps
  // The browser itself says the request comes from the page's own origin (a header pages can't set). Needed behind
  // CloudFront, which doesn't pass the viewer's Host on to us, so the next check can't see our own origin there.
  if (c.req.header('sec-fetch-site') === 'same-origin') return true
  const host = viewerHost(c)
  if (!host) return false
  const scheme = config.auth.secureCookies ? 'https' : 'http'
  return origin === `${scheme}://${host}`
}

/**
 * Finds the signed-in school session from the cookie (never throws; routes that need one use requireSession). A
 * session is only honoured at its own school's address: a cookie presented for another school (or for a school now
 * closed for sign-in) counts as signed out. Re-binds the request's logger with school_id and user_id.
 */
export function authenticate(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const { db, clock, config } = c.var.deps
    // The native app's API host: a bearer token and X-School, and nothing else. No cookie of any kind (session,
    // support view) is read there, so a browser's cookies can't act on the app's behalf.
    if (isApiHostRequest(c)) {
      await authenticateBearer(c)
      return next()
    }
    // A support view (Prompt 33) comes first and stands alone: while its cookie is live, this request is the platform
    // team member looking at the grant's school, read-only. No school session is bound beside it (c.var.session,
    // userId and schoolId stay unset), so nothing written for a person of the school can run by mistake; the rest of
    // the request runs inside supportScope, which pins every school transaction to the grant's school and marks it
    // read-only (src/support/context.ts). Redeeming a new code starts afresh, whatever cookie is there.
    const supportCookie = c.req.path === SUPPORT_ENTER_PATH ? undefined : readSupportCookie(c)
    if (supportCookie) {
      const view = await findSupportView(c.var.deps, supportCookie, clock.now())
      if (view && (await supportViewAtOwnSchool(c, view))) {
        c.set('support', view)
        c.set('log', c.var.log.child({ school_id: view.schoolId, support_grant_id: view.grantId }))
        return supportScope.run(view, next)
      }
      // Revoked, out of time, ended, or not this school's: the cookie is dropped, and the app is told why its next
      // call is refused (permission() answers 401 support_ended instead of a bare "sign in").
      clearSupportCookie(c)
      c.set('supportEnded', true)
    }
    const token = readCookie(c, config.auth, 'session')
    if (token) {
      const now = clock.now()
      const row = await findSession(db, token, now)
      // A cookie is a web session's; an app access token never works as one.
      if (row && row.client === 'web' && (await atOwnSchool(c, row)) && (await stillEntitled(c, row))) {
        if (row.state === 'mfa_pending') c.set('pendingSession', row)
        else {
          const live = await touchSession(db, row, now)
          bindSession(c, live)
        }
      }
    }
    await next()
  }
}

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/
/** POST /api/v1/auth/app/sign-out (routes/auth-app.ts). */
export const APP_SIGN_OUT_PATH = '/api/v1/auth/app/sign-out'

/**
 * The API host's sign-in: Authorization: Bearer <access token> of a live app session (client 'app', never a web
 * session's token), at the school X-School names, which must be the session's own and open for sign-in, held by a
 * person who still has the session's role. Anything less leaves the request signed out (permission() answers 401,
 * which the app takes as "refresh once").
 */
async function authenticateBearer(c: Context<AppEnv>): Promise<void> {
  const { db, clock } = c.var.deps
  const match = BEARER.exec(c.req.header('authorization') ?? '')
  if (!match) return
  const now = clock.now()
  const row = await findSession(db, match[1]!, now)
  if (!row || row.client !== 'app' || row.state !== 'active') return
  // Signing out reads nothing and only ends this session, so it needs no X-School (the app may no longer know which
  // school it was): any session may end itself. When X-School is sent, it must still be the session's own.
  const endingItself = c.req.path === APP_SIGN_OUT_PATH && c.req.method === 'POST' && !c.req.header('x-school')
  if (!endingItself) {
    let school: SchoolInfo | null
    try {
      school = await schoolOfRequest(c)
    } catch {
      return // an unknown school
    }
    if (!school || school.id !== row.schoolId || !SIGN_IN_STATES.has(school.lifecycleState)) return
    if (!(await stillEntitled(c, row))) return
  }
  bindSession(c, await touchSession(db, row, now))
}

async function atOwnSchool(c: Context<AppEnv>, row: SessionRow): Promise<boolean> {
  try {
    const school = await schoolOfRequest(c)
    // The root address holds no school sessions once schools have addresses (production); locally it has to.
    if (!school) return !c.var.deps.config.auth.schoolBaseDomain
    return school.id === row.schoolId && SIGN_IN_STATES.has(school.lifecycleState)
  } catch {
    return false // an unknown school address
  }
}

/**
 * A session keeps working only while its person still holds the role it is in, and, for admin and accountant at a
 * school that requires an authenticator, only if this session passed one. So removing a role, or turning the
 * school's requirement on, takes effect on the next request, not at the session's end.
 */
async function stillEntitled(c: Context<AppEnv>, row: SessionRow): Promise<boolean> {
  return (await entitlement(c.var.deps.db, row)).entitled
}

/**
 * stillEntitled's rule without a request, plus whether the session's school is still open for sign-in: an app
 * session's refresh has no X-School to read the school from (routes/auth-app.ts).
 */
export async function entitlement(db: Database, row: SessionRow): Promise<{ entitled: boolean; schoolOpen: boolean }> {
  if (row.state === 'mfa_pending') return { entitled: true, schoolOpen: true }
  // An app session carries only the app's roles (migration 0040 holds the same rule).
  if (row.client === 'app' && !isAppRole(row.activeRole)) return { entitled: false, schoolOpen: true }
  // A session's role must be one its sign-in method opens: a password session never holds the parent role (owner,
  // 9 Dec 2026), including one started before that rule.
  if (!rolesAllowedFor(row.method, [row.activeRole]).length) return { entitled: false, schoolOpen: true }
  const { held, requiresTotp, state } = await withSchool(db, row.schoolId, async ({ tx }) => {
    const result = await tx.execute<{ held: boolean; requires_totp: boolean; state: string | null }>(
      sql`SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ${row.userId} AND role = ${row.activeRole}) AS held,
                 coalesce((SELECT settings -> 'auth' ->> 'requireTotpForAdminAndAccountant' FROM schools) = 'true', false)
                   AS requires_totp,
                 (SELECT lifecycle_state FROM schools) AS state`,
    )
    const r = result.rows[0]!
    return { held: r.held, requiresTotp: r.requires_totp, state: r.state }
  })
  const schoolOpen = state !== null && SIGN_IN_STATES.has(state)
  if (!held) return { entitled: false, schoolOpen }
  return {
    entitled: !(requiresTotp && TOTP_ELIGIBLE_ROLES.includes(row.activeRole) && !row.mfaVerifiedAt),
    schoolOpen,
  }
}

function bindSession(c: Context<AppEnv>, row: SessionRow) {
  c.set('session', row)
  c.set('userId', row.userId)
  c.set('schoolId', row.schoolId)
  c.set('log', c.var.log.child({ school_id: row.schoolId, user_id: row.userId }))
}

/** Where the native app's API host serves anything: the school API (minus the web's sign-in) and health. */
function servedOnApiHost(path: string): boolean {
  if (path === '/api/health' || path.startsWith('/api/health/') || path === '/api/version') return true
  if (!path.startsWith('/api/v1/')) return false
  // The web's sign-in routes start cookie sessions; the app signs in through /auth/app/* instead.
  return !path.startsWith('/api/v1/auth/') || path.startsWith('/api/v1/auth/app/')
}

/**
 * On the API host, everything but the school API and health is 404: no platform console, no webhooks, no web
 * sign-in. Off it, the app's own routes (/auth/app/*, /schools/lookup, /app/config) are 404 (appRoutesOnApiHost).
 */
export function apiHostGate(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (isApiHostRequest(c) ? !servedOnApiHost(c.req.path) : isAppOnlyPath(c.req.path)) {
      throw new AppError('not_found', 'There is nothing at this address.')
    }
    await next()
  }
}

/** The app's own routes, served on the API host only. */
export function isAppOnlyPath(path: string): boolean {
  return path.startsWith('/api/v1/auth/app/') || path === '/api/v1/schools/lookup' || path === '/api/v1/app/config'
}

/** POST /api/v1/auth/support/enter: the one route that is never read as an existing support view. */
export const SUPPORT_ENTER_PATH = '/api/v1/auth/support/enter'
/** Leaving a support view is the only thing one may POST. */
export const SUPPORT_EXIT_PATH = '/api/v1/auth/support/exit'

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * A support view is read-only, before any route runs: every POST, PUT, PATCH and DELETE is refused with 403
 * support_read_only (and recorded in the school's audit log), except leaving the view. Installed on every /api/v1
 * route right after sign-in (app.ts), so no route, and no middleware of a route, sees such a write. The route gate
 * (permission()) and the database (migration 0031) refuse the same writes again.
 */
export function supportViewGuard(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const view = c.var.support
    if (view && !READS.has(c.req.method) && c.req.path !== SUPPORT_EXIT_PATH) {
      await recordSupportRequest(c, view, 'support.write_refused')
      throw new AppError('support_read_only', 'This is a support view: it is read-only, so nothing can be changed.')
    }
    await next()
  }
}

/** 401 unless a fully signed-in school session is present. */
export function requireSession(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.var.session) throw new AppError('unauthorized', 'Sign in to continue.')
    await next()
  }
}

export function signedIn(c: Context<AppEnv>): SessionRow {
  const session = c.var.session
  if (!session) throw new AppError('unauthorized', 'Sign in to continue.')
  return session
}

/** The device a session is for: what the app says, else a guess from the User-Agent. */
export function deviceOf(c: Context<AppEnv>, declared: Device | undefined): Device {
  if (declared) return declared
  return /Mobi|Android|iPhone/i.test(c.req.header('user-agent') ?? '') ? 'phone' : 'desktop'
}

/** Creates a session, sets its cookie and binds it to this request. */
export async function startSession(
  c: Context<AppEnv>,
  input: {
    userId: string
    schoolId: string
    method: SignInMethod
    activeRole: SchoolRole
    state: 'active' | 'mfa_pending'
    device: Device
    remember: boolean
  },
): Promise<SessionRow> {
  const { db, clock } = c.var.deps
  // Signing in again replaces this browser's previous session rather than leaving it alive behind the new cookie.
  const previous = c.var.session ?? c.var.pendingSession
  if (previous) await revokeSession(db, previous.id, clock.now())
  const { token, row } = await createSession(db, { ...input, now: clock.now() })
  setSessionCookie(c, token, row)
  if (row.state === 'active') bindSession(c, row)
  else c.set('pendingSession', row)
  return row
}

export function setSessionCookie(c: Context<AppEnv>, token: string, row: SessionRow): void {
  writeCookie(c, c.var.deps.config.auth, 'session', token, row.expiresAt)
}

export function endSessionCookie(c: Context<AppEnv>): void {
  clearCookie(c, c.var.deps.config.auth, 'session')
}
