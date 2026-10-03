// Request middleware for sign-in: CSRF protection, the school session (authenticate) and the guard routes use
// (requireSession). The platform team's equivalents are in platform.ts.
import type { Context, MiddlewareHandler } from 'hono'
import type { SchoolRole, SignInMethod } from '@shared/auth'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { clearCookie, readCookie, writeCookie } from './cookies'
import { newToken, sameHash } from './crypto'
import { schoolOfRequest, SIGN_IN_STATES } from './school-context'
import { createSession, findSession, touchSession, type Device, type SessionRow } from './sessions'

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * CSRF protection for cookie-authenticated writes. Two layers:
 * 1. Origin: a write whose Origin header is present must come from our own origin (the request's host) or an
 *    APP_ORIGINS entry. Browsers always send Origin on cross-site POSTs.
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
    const { auth } = c.var.deps.config
    const cookie = readCookie(c, auth, 'csrf')
    if (!cookie) writeCookie(c, auth, 'csrf', newToken())
    if (UNSAFE.has(c.req.method)) {
      const origin = c.req.header('origin')
      if (origin && !originAllowed(c, origin)) {
        throw new AppError('csrf_failed', 'This request came from another site and was refused.')
      }
      const hasSession = Boolean(readCookie(c, auth, 'session') || readCookie(c, auth, 'platform'))
      if (hasSession || /\/auth\//.test(c.req.path)) {
        const header = c.req.header('x-csrf-token')
        if (!cookie || !header || !sameHash(cookie, header)) {
          throw new AppError('csrf_failed', 'Your session needs refreshing. Reload the page and try again.')
        }
      }
    }
    await next()
  }
}

function originAllowed(c: Context<AppEnv>, origin: string): boolean {
  const { config } = c.var.deps
  if (config.appOrigins.includes(origin)) return true
  const host = c.req.header('host')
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
    const token = readCookie(c, config.auth, 'session')
    if (token) {
      const now = clock.now()
      const row = await findSession(db, token, now)
      if (row && (await atOwnSchool(c, row))) {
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

async function atOwnSchool(c: Context<AppEnv>, row: SessionRow): Promise<boolean> {
  try {
    const school = await schoolOfRequest(c)
    return !school || (school.id === row.schoolId && SIGN_IN_STATES.has(school.lifecycleState))
  } catch {
    return false // an unknown school address
  }
}

function bindSession(c: Context<AppEnv>, row: SessionRow) {
  c.set('session', row)
  c.set('userId', row.userId)
  c.set('schoolId', row.schoolId)
  c.set('log', c.var.log.child({ school_id: row.schoolId, user_id: row.userId }))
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
