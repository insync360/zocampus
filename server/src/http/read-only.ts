// Suspended and offboarded schools are read-only for their people (Prompt 7; PRD PLAT-3, spec §5). Installed on every
// /api/v1 route after sign-in (app.ts), so no route can forget it: a write (POST, PUT, PATCH, DELETE) for a school
// whose state is read-only answers 423 { error: { code: 'school_suspended' } } before the route runs. The school is
// the session's, or before sign-in the one at the request's address. Its state is read fresh on every write (not the
// one-minute sign-in cache), so suspending and resuming take effect on the next request.
//
// The database refuses the same writes for app_user (migration 0006's RESTRICTIVE policies), which also closes the
// window between this check and the write.
import { sql } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import { isLifecycleState, isReadOnly } from '@shared/lifecycle'
import { schoolOfRequest } from '../auth/school-context'
import { withSchool } from '../db/school-scope'
import { AppError } from '../lib/errors'
import type { AppEnv } from './types'

/**
 * Writes a suspended school still allows: signing in and out, and the steps of signing in (codes, the authenticator,
 * a password reset, an invite's preview, switching role). They change sessions and credentials, not school data, and
 * without them nobody could see the school read-only. Entering and leaving a support view, and ending or declining a
 * support access, are the same kind (Prompt 33). suspended.test.ts pins this list.
 */
export const SUSPENDED_ALLOWED_WRITES: ReadonlySet<string> = new Set([
  'POST /api/v1/auth/otp/request',
  'POST /api/v1/auth/otp/verify',
  'POST /api/v1/auth/otp/choose-school',
  'POST /api/v1/auth/password/sign-in',
  'POST /api/v1/auth/password/forgot',
  'POST /api/v1/auth/password/reset',
  'POST /api/v1/auth/totp/setup',
  'POST /api/v1/auth/totp/verify',
  'POST /api/v1/auth/invites/preview',
  'POST /api/v1/auth/switch-role',
  'POST /api/v1/auth/sign-out',
  // Prompt 33: a support view starts and ends like a session (the owner's break-glass may be the only way to see a
  // suspended school's problem), and the school can always end an access or turn a request down. Granting one is a
  // decision like any other and stays refused.
  'POST /api/v1/auth/support/enter',
  'POST /api/v1/auth/support/exit',
  'POST /api/v1/support/access/revoke',
  'POST /api/v1/support/access/decline',
])

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function readOnlyWhenSuspended(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const method = c.req.method
    if (!WRITES.has(method) || SUSPENDED_ALLOWED_WRITES.has(`${method} ${c.req.path}`)) return next()
    const schoolId =
      c.var.schoolId ?? c.var.pendingSession?.schoolId ?? (await schoolOfRequest(c).catch(() => null))?.id
    if (schoolId) {
      const state = await withSchool(c.var.deps.db, schoolId, async ({ tx }) => {
        const result = await tx.execute<{ lifecycle_state: string }>(sql`SELECT lifecycle_state FROM schools`)
        return result.rows[0]?.lifecycle_state
      })
      if (state && isLifecycleState(state) && isReadOnly(state)) {
        throw new AppError(
          'school_suspended',
          "This school's account is suspended, so changes can't be saved. You can still view everything.",
        )
      }
    }
    await next()
  }
}
