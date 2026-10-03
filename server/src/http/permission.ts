// Every route declares who may call it (Prompt 6, AUTH-7), as its first handler:
//
//   r.get('/sections/:id/students', permission('students.view'), ...)   an action from shared/permissions.ts
//   r.get('/me', permission('signed_in'), ...)                          any signed-in school session
//   r.post('/auth/otp/request', permission('public'), ...)              before sign-in (the route checks the rest)
//   r.get('/me', permission('platform'), ...)                           the platform team (/api/platform/*)
//
// route-permissions.test.ts walks every mounted route and fails if one has no declaration. An action needs a session
// (401) and the role's permission (403 forbidden); scope and state checks need the record, so the route calls
// authorize(c, action, record) once it has loaded it. hideFields() strips the fields the role may not see.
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
import { AppError, toErrorResponse } from '../lib/errors'
import type { AppEnv } from './types'

export type RouteAccess = Action | 'public' | 'signed_in' | 'platform'

export interface PermissionOptions {
  /**
   * 'record' (the default): a role limited to its own sections, children or record must have the route check the
   * record (authorize(c, action, record)) before a 2xx goes out, or the response becomes a 500. 'school-only': the
   * route has no record to check, so only whole-school roles may call it (others get 403).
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
          c.set('scopeChecked', false)
        }
      }
    }
    await next()
    // A role limited to its own records got a success without the route checking the record: a bug that could
    // leak another section's or family's data. Refuse the response (never send it) and make it loud, everywhere.
    if (scoped && !c.var.scopeChecked && c.res.status >= 200 && c.res.status < 300) {
      const error = new Error(`${c.req.method} ${c.req.routePath} answered without a scope check (${access})`)
      c.var.log.error({ err: error, action: access }, 'scope check missing: response refused')
      c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
      const mapped = toErrorResponse(error)
      c.res = undefined
      c.res = c.json(mapped.body, mapped.status)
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
  if (record) c.set('scopeChecked', true)
  return principal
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
