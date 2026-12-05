// Which school a request is for, before anyone has signed in.
//
// - Production: the host. <subdomain>.<SCHOOL_BASE_DOMAIN> is that school; the base domain itself (and reserved names
//   such as www or app) is the root address, where a parent whose number is at two schools picks one.
// - Development and tests only: ?school=<subdomain> or the X-School header (localhost has no subdomains).
// - The native app's API host (APP_API_HOST, every environment): the X-School header and nothing else. There the
//   request is bearer-authenticated, and authenticate() also requires X-School to be the access token's own school.
//
// The lookup is school_by_subdomain(text), a SECURITY DEFINER function on the leak suite's allowlist: it returns id,
// display name and lifecycle state for one exact subdomain and nothing else, so app_user never reads `schools`
// without a school. Results are cached per process for a minute.
import type { Context } from 'hono'
import { sql } from 'drizzle-orm'
import { LIFECYCLE_STATES, signInAllowed } from '@shared/lifecycle'
import { RESERVED_SUBDOMAINS } from '@shared/onboarding'
import type { Database } from '../db/pool'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import type { AuthConfig } from './config'

export interface SchoolInfo {
  id: string
  name: string
  subdomain: string
  lifecycleState: string
}

/**
 * States in which people may sign in (shared/lifecycle.ts signInAllowed): not in Draft (not set up) or Offboarded
 * (closed). A suspended school still lets its people in, read-only (src/http/read-only.ts refuses the writes).
 */
export const SIGN_IN_STATES: ReadonlySet<string> = new Set<string>(LIFECYCLE_STATES.filter(signInAllowed))

// Names no school can have (shared/onboarding.ts): at <name>.<base domain> they are the root address, not a school.
const RESERVED: ReadonlySet<string> = new Set(RESERVED_SUBDOMAINS)
const SUBDOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * The subdomain a request names, or undefined for the root address. On the API host (`onApiHost`) only the X-School
 * header (`override`) names it, in every environment.
 */
export function requestedSubdomain(
  host: string | undefined,
  override: string | undefined,
  auth: Pick<AuthConfig, 'schoolBaseDomain' | 'devSchoolOverride' | 'schoolResolution' | 'defaultSchool'>,
  onApiHost = false,
): string | undefined {
  if (onApiHost) return override?.trim().toLowerCase() || undefined
  if (auth.devSchoolOverride && override) return override.trim().toLowerCase()
  // One host, one school (staging until it has a domain): there is no root address.
  if (auth.schoolResolution === 'default') return auth.defaultSchool
  const base = auth.schoolBaseDomain
  if (!base || !host) return undefined
  const name = host.toLowerCase().replace(/:\d+$/, '')
  if (!name.endsWith(`.${base}`)) return undefined
  const label = name.slice(0, -(base.length + 1))
  if (!SUBDOMAIN.test(label) || RESERVED.has(label)) return undefined
  return label
}

/**
 * The host the browser asked for. Behind CloudFront and the load balancer the request's own Host is the origin's, so
 * the viewer's host arrives as X-Forwarded-Host, which our CloudFront function always overwrites (a client can't
 * smuggle its own). It is read only with TRUST_FORWARDED_HOST=true, which Terraform sets together with that function.
 * A value with a comma (a header joined from several) is refused: no host, so no school and no same-origin match.
 */
export function viewerHost(c: Context<AppEnv>): string | undefined {
  if (!c.var.deps.config.auth.trustForwardedHost) return c.req.header('host')
  const forwarded = c.req.header('x-forwarded-host')?.trim()
  if (!forwarded || forwarded.includes(',')) return undefined
  return forwarded
}

/** A host as compared: lowercase, and without its port unless the configured API host has one (locally). */
function comparableHost(host: string, withPort: boolean): string {
  const lower = host.trim().toLowerCase()
  return withPort ? lower : lower.replace(/:\d+$/, '')
}

/**
 * Whether this request is on the native app's API host (APP_API_HOST): bearer tokens and X-School only, never
 * cookies. False wherever no API host is configured.
 */
export function isApiHostRequest(c: Context<AppEnv>): boolean {
  const apiHost = c.var.deps.config.auth.apiHost
  if (!apiHost) return false
  const host = viewerHost(c)
  if (!host) return false
  return comparableHost(host, /:\d+$/.test(apiHost)) === apiHost
}

const TTL_MS = 60_000

export class SchoolDirectory {
  private readonly cache = new Map<string, { at: number; school: SchoolInfo | null }>()

  async bySubdomain(db: Database, subdomain: string, nowMs: number): Promise<SchoolInfo | null> {
    if (!SUBDOMAIN.test(subdomain)) return null
    const hit = this.cache.get(subdomain)
    if (hit && nowMs - hit.at < TTL_MS) return hit.school
    const result = await db.execute<{ id: string; name: string; lifecycle_state: string }>(
      sql`SELECT id::text AS id, name, lifecycle_state FROM school_by_subdomain(${subdomain})`,
    )
    const row = result.rows[0]
    const school = row ? { id: row.id, name: row.name, subdomain, lifecycleState: row.lifecycle_state } : null
    this.cache.set(subdomain, { at: nowMs, school })
    if (this.cache.size > 1_000) this.cache.delete(this.cache.keys().next().value!)
    return school
  }

  /** Drops one school from this process's cache (after its lifecycle changed); other instances catch up in a minute. */
  forget(subdomain: string): void {
    this.cache.delete(subdomain)
  }
}

/** The school this request is for: null at the root address. Throws school_not_found for an unknown subdomain. */
export async function schoolOfRequest(c: Context<AppEnv>): Promise<SchoolInfo | null> {
  const { config, db, clock, auth } = c.var.deps
  const onApiHost = isApiHostRequest(c)
  const override = onApiHost ? c.req.header('x-school') : (c.req.query('school') ?? c.req.header('x-school'))
  const subdomain = requestedSubdomain(viewerHost(c), override, config.auth, onApiHost)
  if (!subdomain) return null
  const school = await auth.schools.bySubdomain(db, subdomain, clock.now().getTime())
  if (!school) throw new AppError('school_not_found', 'There is no school at this address.')
  return school
}

/** The school, which sign-in here needs and which must be open for sign-in. */
export async function requireOpenSchool(c: Context<AppEnv>): Promise<SchoolInfo> {
  const school = await schoolOfRequest(c)
  if (!school) throw new AppError('school_required', "Open your school's ZoCampus address to sign in.")
  assertOpen(school)
  return school
}

export function assertOpen(school: SchoolInfo): void {
  if (!SIGN_IN_STATES.has(school.lifecycleState)) {
    throw new AppError('school_unavailable', 'Sign-in is not available for this school right now.')
  }
}
