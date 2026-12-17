// App sessions (native app, Phase 0): the rules and the wire contract shared by the API and the app.
//
// - An app session carries only the roles the app has screens for (parent, teacher, principal, non-teaching staff, and
//   from Phase 4 the sales executive, whose app is the Admissions tab, and the hostel warden),
//   never a desk role (admin, accountant, front office, counsellor). A person holding only desk roles gets no app
//   session (403 desk_role_only) and the app shows "Use ZoCampus on a computer".
// - Access tokens last 15 minutes; refresh tokens are single use, and presenting a used one revokes the session.
// - Lifetimes: parents (code sign-in) idle 180 / absolute 365 days; staff (password) idle 30 / absolute 90 days.
// - Every expiry is decided by the server's clock. The app never compares a token's expiry with its own clock: it
//   refreshes on a 401 only.
import { z } from 'zod'
import { ROLE_PRIORITY, type SchoolRole, type SignInMethod } from './auth'

export const APP_ROLES = ['parent', 'teacher', 'principal', 'staff', 'sales_executive', 'warden'] as const
export type AppRole = (typeof APP_ROLES)[number]

export function isAppRole(value: unknown): value is AppRole {
  return typeof value === 'string' && (APP_ROLES as readonly string[]).includes(value)
}

/** The app roles among those held, in ROLE_PRIORITY order. */
export function appRolesOf(held: readonly SchoolRole[]): AppRole[] {
  return ROLE_PRIORITY.filter((r): r is AppRole => isAppRole(r) && held.includes(r))
}

/** The role the app lands in, or null when only desk roles are held. */
export function appLandingRole(held: readonly SchoolRole[]): AppRole | null {
  return appRolesOf(held)[0] ?? null
}

const DAY = 24 * 3600

export const APP_ACCESS_TTL_SECONDS = 900

export interface AppLifetime {
  idleSeconds: number
  absoluteSeconds: number
}

export const APP_LIFETIMES = {
  parent: { idleSeconds: 180 * DAY, absoluteSeconds: 365 * DAY },
  staff: { idleSeconds: 30 * DAY, absoluteSeconds: 90 * DAY },
} as const satisfies Record<string, AppLifetime>

/** A code sign-in is a parent's session; a password sign-in a member of staff's. */
export function appLifetimeFor(method: SignInMethod): AppLifetime {
  return method === 'otp' ? APP_LIFETIMES.parent : APP_LIFETIMES.staff
}

/** Request headers of the app's API calls (on the API host only). */
export const APP_HEADERS = {
  /** The school's subdomain: must be the access token's school. */
  school: 'x-school',
  /** A UUID the app generates once per install. */
  deviceId: 'x-device-id',
} as const

/** Error codes the app's sign-in and refresh can answer with (in { error: { code } }). */
export const APP_AUTH_ERRORS = ['desk_role_only', 'refresh_invalid', 'refresh_reused'] as const
export type AppAuthError = (typeof APP_AUTH_ERRORS)[number]

const appRole = z.enum(APP_ROLES)

/** POST /api/v1/auth/app/otp/verify, /password/sign-in and /refresh. */
export const AppTokens = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** ISO instant, for display only: the app refreshes on a 401, never by comparing this with the device clock. */
  accessExpiresAt: z.string(),
  role: appRole,
  roles: z.array(appRole),
})
export type AppTokens = z.infer<typeof AppTokens>

/** GET /api/v1/schools/lookup?q= */
export const SchoolLookupResult = z.object({
  schools: z.array(
    z.object({
      name: z.string(),
      town: z.string().nullable(),
      subdomain: z.string(),
    }),
  ),
})
export type SchoolLookupResult = z.infer<typeof SchoolLookupResult>

/** GET /api/v1/app/config */
export const AppConfig = z.object({
  /** Builds with a lower Android versionCode must update before they can be used. */
  minVersionCode: z.number().int().min(1),
})
export type AppConfig = z.infer<typeof AppConfig>

/** School lookup: query length, and the most schools one answer lists. */
export const SCHOOL_LOOKUP_MIN = 3
export const SCHOOL_LOOKUP_MAX = 60
export const SCHOOL_LOOKUP_LIMIT = 10
