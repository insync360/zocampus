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
import { AppError } from '../lib/errors'
import type { AppEnv } from './types'

export type RouteAccess = Action | 'public' | 'signed_in' | 'platform'

const DECLARED = Symbol.for('school-os.route-permission')

type Declared = MiddlewareHandler<AppEnv> & { [DECLARED]: RouteAccess }

/** The route's permission, as its first handler. */
export function permission(access: RouteAccess): MiddlewareHandler<AppEnv> {
  if (!['public', 'signed_in', 'platform'].includes(access) && !isAction(access)) {
    throw new Error(`permission(): unknown action ${access}`)
  }
  const handler: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (access === 'platform') {
      if (!c.var.platformUserId) throw new AppError('unauthorized', 'Sign in to the platform console.')
    } else if (access !== 'public') {
      if (!c.var.session) throw new AppError('unauthorized', 'Sign in to continue.')
      if (access !== 'signed_in') await authorize(c, access)
    }
    await next()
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
  if (!can(principal, action, record)) {
    throw new AppError('forbidden', "You don't have permission to do that.")
  }
  return principal
}

/**
 * A copy of `body` without the properties the principal may not see. `rules` maps a property name to its field key
 * ({ basicPayPaise: 'salaries' }); it applies at any depth, in objects and arrays.
 */
export function hideFields<T>(principal: Principal, body: T, rules: Readonly<Record<string, FieldKey>>): T {
  const hidden = new Set(Object.keys(rules).filter((k) => !canSeeField(principal, rules[k]!)))
  if (!hidden.size) return body
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip)
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([k]) => !hidden.has(k))
          .map(([k, v]) => [k, strip(v)]),
      )
    }
    return value
  }
  return strip(body) as T
}
