// Session and CSRF cookies.
//
// - HttpOnly session cookies (the CSRF cookie is readable by the app on purpose: double submit), SameSite=Lax,
//   Path=/, no Domain.
// - Production: Secure and the `__Host-` prefix, which the browser only accepts with Secure, Path=/ and no Domain. So
//   the cookie belongs to exactly one host (one school's subdomain): a sibling subdomain (another school) can neither
//   read it nor plant its own copy, which also keeps the double-submit CSRF token honest.
// - Locally (http://localhost) plain names without Secure, so curl and the Vite dev server work.
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AppEnv } from '../http/types'
import type { AuthConfig } from './config'

// 'support' is a support view's own cookie (Prompt 33): never the school session's, never the console's.
export type CookieKind = 'session' | 'platform' | 'support' | 'csrf'

const BASE: Record<CookieKind, string> = {
  session: 'sos_session',
  platform: 'sos_platform',
  support: 'sos_support',
  csrf: 'sos_csrf',
}

export function cookieName(auth: Pick<AuthConfig, 'secureCookies'>, kind: CookieKind): string {
  return auth.secureCookies ? `__Host-${BASE[kind]}` : BASE[kind]
}

type AnyContext = Context<AppEnv>

export function readCookie(c: AnyContext, auth: AuthConfig, kind: CookieKind): string | undefined {
  return getCookie(c, cookieName(auth, kind))
}

/**
 * Sets a cookie. With `expiresAt` it gets a Max-Age counted on the server's (injected) clock, so a phone with a wrong
 * clock still keeps it for the right time; without, it lasts as long as the browser session.
 */
export function writeCookie(c: AnyContext, auth: AuthConfig, kind: CookieKind, value: string, expiresAt?: Date): void {
  const maxAge = expiresAt
    ? Math.max(0, Math.floor((expiresAt.getTime() - c.var.deps.clock.now().getTime()) / 1000))
    : undefined
  setCookie(c, cookieName(auth, kind), value, {
    path: '/',
    httpOnly: kind !== 'csrf',
    secure: auth.secureCookies,
    sameSite: 'Lax',
    ...(maxAge !== undefined ? { maxAge } : {}),
  })
}

export function clearCookie(c: AnyContext, auth: AuthConfig, kind: CookieKind): void {
  deleteCookie(c, cookieName(auth, kind), { path: '/', secure: auth.secureCookies })
}
