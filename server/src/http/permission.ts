// Every route declares who may call it (Prompt 6, AUTH-7), as its first handler:
//
//   r.get('/sections/:id/students', permission('students.view'), ...)   an action from shared/permissions.ts
//   r.get('/me', permission('signed_in'), ...)                          any signed-in school session
//   r.post('/auth/otp/request', permission('public'), ...)              before sign-in (the route checks the rest)
//   r.get('/me', permission('platform'), ...)                           the platform team (/api/platform/*)
//
// route-permissions.test.ts walks every mounted route and fails if one has no declaration. An action needs a session
// (401) and the role's permission (403 forbidden); scope and state checks need the record, so the route calls
// authorize(c, action, record) once it has loaded it, or authorizeList(c, action) for a list it then filters by the
// principal's own sections or children. For a role limited to its own records, the gate's action must be checked that
// way before anything commits (withSchoolFor) and before any non-error response goes out; otherwise the write rolls
// back and the response becomes a 500. hideFields() strips the fields the role may not see.
import type { Context, MiddlewareHandler } from 'hono'
import {
  can,
  canSeeField,
  isAction,
  supportPrincipal,
  type Action,
  type FieldKey,
  type PermissionRecord,
  type Principal,
} from '@shared/permissions'
import { SUPPORT_EXIT_PATH } from '../auth/middleware'
import { principalOf, supportIdentity } from '../auth/principal'
import { recordSupportRequest } from '../support/audit'
import type { SupportContext } from '../support/context'
import { maskForSupport } from '../support/mask'
import { SUPPORT_PUBLIC, supportReadable } from '../support/readable'
import { withSchool, type SchoolActor, type SchoolScope } from '../db/school-scope'
import { AppError, toErrorResponse } from '../lib/errors'
import type { AppEnv } from './types'

export type RouteAccess = Action | 'public' | 'signed_in' | 'platform'

export interface PermissionOptions {
  /**
   * 'record' (the default): for a role limited to its own sections, children or record, the route must check the
   * gate's action against the record (authorize(c, action, record)) or take its list scope (authorizeList), before
   * a write commits and before any non-error response goes out. 'school-only': the route has no record to check, so
   * only whole-school roles may call it (others get 403).
   */
  scope?: 'record' | 'school-only'
}

const DECLARED = Symbol.for('school-os.route-permission')

type Declared = MiddlewareHandler<AppEnv> & { [DECLARED]: RouteAccess }

/** The route's permission, as its first handler. */
export function permission(access: RouteAccess, options: PermissionOptions = {}): MiddlewareHandler<AppEnv> {
  if (!['public', 'signed_in', 'platform'].includes(access) && !isAction(access)) {
    throw new Error(`permission(): unknown action ${access}`)
  }
  const handler: MiddlewareHandler<AppEnv> = async (c, next) => {
    let scoped = false
    // A support view (Prompt 33) is judged here, on its own terms, before anything else: it is never a school
    // session, so none of the checks below is asked to tell the two apart.
    const support = c.var.support
    if (support) {
      await supportGate(c, support, access)
      await next()
      await maskSupportResponse(c)
      return
    }
    if (access === 'platform') {
      if (!c.var.platformUserId) throw new AppError('unauthorized', 'Sign in to the platform console.')
    } else if (access !== 'public') {
      if (!c.var.session) {
        if (c.var.supportEnded) throw supportEnded()
        throw new AppError('unauthorized', 'Sign in to continue.')
      }
      if (access !== 'signed_in') {
        const principal = await principalOf(c)
        // A hostel action someone holds only on their own buildings (a warden, or staff listed as one) is answered on a
        // building, never on its own: the route must check it on the record (or take its list scope).
        const allowed = can(principal, access)
        const onOwnBuildings = !allowed && ownBuildingsFor(principal, access).length > 0
        if (!allowed && !onOwnBuildings) throw forbidden()
        if (principal.scope !== 'school' || onOwnBuildings) {
          if (options.scope === 'school-only') throw forbidden()
          scoped = true
          c.set('scopeRequired', access)
        }
      }
    }
    await next()
    // A role limited to its own records got a non-error answer (a 2xx, or a 3xx whose Location could carry data)
    // without the route checking the gate's action against the record: a bug that could leak another section's or
    // family's data. Refuse the response (never send it, nor any header the handler set) and make it loud,
    // everywhere. Writes are stopped earlier, before commit (withSchoolFor).
    if (scoped && c.var.scopeChecked !== access && c.res.status < 400) {
      const error = scopeMissing(c, access as Action)
      await c.res.body?.cancel().catch(() => undefined)
      const mapped = toErrorResponse(error)
      c.res = undefined
      c.res = new Response(JSON.stringify(mapped.body), {
        status: mapped.status,
        headers: { 'content-type': 'application/json' },
      })
    }
  }
  return Object.assign(handler, { [DECLARED]: access }) as Declared
}

const supportEnded = () =>
  new AppError('support_ended', 'This support access has ended: it was revoked, or its time ran out.')

/**
 * The gate for a support view: deny by default.
 *   - Only reads. (supportViewGuard already refused every write before any route; this refuses them again.)
 *   - Only a route on the allowlist (src/support/readable.ts), whose own permission is a view action a support view
 *     holds (can() answers a support principal from SUPPORT_VIEW_ACTIONS alone) or plain sign-in. Routes that are
 *     public for everyone stay public; nothing under /api/platform is ever a support view's.
 *   - The request is written to the school's audit log BEFORE the handler runs; if that fails, so does the request.
 * The one exception is sign-in's own: leaving the view.
 */
async function supportGate(c: Context<AppEnv>, view: SupportContext, access: RouteAccess): Promise<void> {
  const method = c.req.method
  const route = c.req.routePath
  if (access === 'platform') throw new AppError('unauthorized', 'Sign in to the platform console.')
  if (method === 'POST' && c.req.path === SUPPORT_EXIT_PATH) return
  if (method !== 'GET' && method !== 'HEAD') {
    await recordSupportRequest(c, view, 'support.write_refused', route)
    throw new AppError('support_read_only', 'This is a support view: it is read-only, so nothing can be changed.')
  }
  // Public routes are public for everyone, but a support view calls only the ones named here: a public GET added
  // later under /api/v1 is closed to it until it is listed (and nothing public reads school data).
  if (access === 'public') {
    if (SUPPORT_PUBLIC.has(`${method} ${route}`)) return
    await recordSupportRequest(c, view, 'support.view_refused', route)
    throw new AppError('support_not_allowed', "This page isn't part of the support view.")
  }
  const allowed =
    supportReadable(method, route) && (access === 'signed_in' || can(supportPrincipal(supportIdentity(view)), access))
  if (!allowed) {
    await recordSupportRequest(c, view, 'support.view_refused', route)
    throw new AppError('support_not_allowed', "This page isn't part of the support view.")
  }
  await recordSupportRequest(c, view, 'support.view', route)
}

/**
 * Whatever a route answered a support view with passes through the mask (src/support/mask.ts): secrets removed,
 * identity and bank numbers hidden, phones and emails cut down. A JSON answer that can't be read back is not sent.
 */
async function maskSupportResponse(c: Context<AppEnv>): Promise<void> {
  const res = c.res
  // /me is the view's own description (who is looking, why, until when), built from the grant alone.
  if (c.req.routePath === '/api/v1/me') return
  if (!res.body || !(res.headers.get('content-type') ?? '').includes('application/json')) return
  let masked: string
  try {
    masked = JSON.stringify(maskForSupport(JSON.parse(await res.text())))
  } catch (error) {
    c.var.log.error({ err: error }, 'a support view response could not be masked: refused')
    throw new AppError('service_unavailable', 'Support access is unavailable right now. Please try again later.')
  }
  const headers = new Headers(res.headers)
  headers.delete('content-length')
  c.res = undefined
  c.res = new Response(masked, { status: res.status, headers })
}

/** The declaration on a route handler, if it is one (for the route table test). */
export function declaredAccess(handler: unknown): RouteAccess | undefined {
  return (handler as Partial<Declared> | null)?.[DECLARED]
}

/** 403 unless the principal may do this (to this record). Returns the principal. */
export async function authorize(c: Context<AppEnv>, action: Action, record?: PermissionRecord): Promise<Principal> {
  const principal = await principalOf(c)
  if (!can(principal, action, record)) throw forbidden()
  // Records exactly what was checked: the gate accepts only its own action.
  if (record) c.set('scopeChecked', action)
  return principal
}

/**
 * What a list endpoint must filter by: everything, or the principal's own sections, children, staff record or hostel
 * buildings.
 */
export type ListScope =
  | { all: true }
  | { sectionIds: readonly string[] }
  | { childIds: readonly string[] }
  | { staffId: string | null }
  | { buildingIds: readonly string[] }

/** The buildings on which the principal may take this action (a warden's, or staff listed as one). */
function ownBuildingsFor(principal: Principal, action: Action): readonly string[] {
  if (!action.startsWith('hostel.')) return []
  return (principal.hostelBuildingIds ?? []).filter((buildingId) => can(principal, action, { buildingId }))
}

/**
 * For list endpoints: 403 unless the role may do this at all, then the scope the route must filter its query by. It
 * counts as the scope check for this action, so the route can't pass one by inventing a record.
 */
export async function authorizeList(c: Context<AppEnv>, action: Action): Promise<ListScope> {
  const principal = await principalOf(c)
  // A hostel action held only on the person's own buildings: the list is those buildings, whatever their role's scope.
  if (!can(principal, action)) {
    const buildingIds = ownBuildingsFor(principal, action)
    if (buildingIds.length === 0) throw forbidden()
    c.set('scopeChecked', action)
    return { buildingIds }
  }
  c.set('scopeChecked', action)
  switch (principal.scope) {
    case 'school':
      return { all: true }
    case 'own_sections':
      return { sectionIds: principal.sectionIds }
    case 'own_children':
      return { childIds: principal.childIds }
    case 'own_hostel':
      // The warden role: hostel lists are their buildings; anything else (leave, payslips) their own staff record.
      return action.startsWith('hostel.')
        ? { buildingIds: ownBuildingsFor(principal, action) }
        : { staffId: principal.staffId }
    default:
      return { staffId: principal.staffId }
  }
}

/** The school a request reads: the session's, or a support view's grant's. Never from the request itself. */
export function schoolIdOf(c: Context<AppEnv>): string {
  const schoolId = c.var.support?.schoolId ?? c.var.session?.schoolId
  if (!schoolId) throw new AppError('unauthorized', 'Sign in to continue.')
  return schoolId
}

/**
 * withSchool for a request: the session's school, and for a role limited to its own records, a check at the end of
 * the transaction that the route did its scope check. Without it the callback's writes roll back (500), so a write
 * can't commit unchecked even though the response is refused later anyway.
 */
export function withSchoolFor<T>(
  c: Context<AppEnv>,
  fn: (scope: SchoolScope) => Promise<T>,
  actor?: SchoolActor,
): Promise<T> {
  // A support view reads its grant's school, in a transaction the database keeps read-only (withSchool marks it).
  const support = c.var.support
  if (support) return withSchool(c.var.deps.db, support.schoolId, fn)
  const session = c.var.session
  if (!session) return Promise.reject(new AppError('unauthorized', 'Sign in to continue.'))
  return withSchool(
    c.var.deps.db,
    session.schoolId,
    async (scope) => {
      const result = await fn(scope)
      const required = c.var.scopeRequired
      if (required && c.var.scopeChecked !== required) throw scopeMissing(c, required)
      return result
    },
    actor,
  )
}

function scopeMissing(c: Context<AppEnv>, action: Action): Error {
  const error = new Error(`${c.req.method} ${c.req.routePath} has no scope check for ${action}`)
  c.var.log.error({ err: error, action }, 'scope check missing: refused')
  c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
  return error
}

const forbidden = () => new AppError('forbidden', "You don't have permission to do that.")

/**
 * A copy of `body` without the properties the principal may not see. `rules` maps a property name to its field key
 * ({ basicPayPaise: 'salaries' }), or is a function of the key (the audit log's AUDIT_FIELDS); it applies at any
 * depth, in objects and arrays.
 */
export function hideFields<T>(
  principal: Principal,
  body: T,
  rules: Readonly<Record<string, FieldKey>> | ((key: string) => FieldKey | undefined),
): T {
  const fieldOf =
    typeof rules === 'function' ? rules : (key: string) => (Object.hasOwn(rules, key) ? rules[key] : undefined)
  const hidden = (key: string) => {
    const field = fieldOf(key)
    return field !== undefined && !canSeeField(principal, field)
  }
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip)
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([k]) => !hidden(k))
          .map(([k, v]) => [k, strip(v)]),
      )
    }
    return value
  }
  return strip(body) as T
}
