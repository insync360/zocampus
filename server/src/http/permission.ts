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
  type Action,
  type FieldKey,
  type PermissionRecord,
  type Principal,
} from '@shared/permissions'
import { principalOf } from '../auth/principal'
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
    if (access === 'platform') {
      if (!c.var.platformUserId) throw new AppError('unauthorized', 'Sign in to the platform console.')
    } else if (access !== 'public') {
      if (!c.var.session) throw new AppError('unauthorized', 'Sign in to continue.')
      if (access !== 'signed_in') {
        const principal = await authorize(c, access)
        if (principal.scope !== 'school') {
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

/** What a list endpoint must filter by: everything, or the principal's own sections, children or staff record. */
export type ListScope =
  { all: true } | { sectionIds: readonly string[] } | { childIds: readonly string[] } | { staffId: string | null }

/**
 * For list endpoints: 403 unless the role may do this at all, then the scope the route must filter its query by. It
 * counts as the scope check for this action, so the route can't pass one by inventing a record.
 */
export async function authorizeList(c: Context<AppEnv>, action: Action): Promise<ListScope> {
  const principal = await authorize(c, action)
  c.set('scopeChecked', action)
  switch (principal.scope) {
    case 'school':
      return { all: true }
    case 'own_sections':
      return { sectionIds: principal.sectionIds }
    case 'own_children':
      return { childIds: principal.childIds }
    default:
      return { staffId: principal.staffId }
  }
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
