// Ending an app session (POST /api/v1/auth/app/sign-out): what else ends with it, and the revocation itself, in ONE
// transaction of the session's school. The hooks run first and the session is revoked last, in the same transaction:
// if any hook fails, nothing commits, the session stays live and the request fails (the app can retry), so a revoked
// session never leaves a phone still registered for its notifications.
//
// Lane 0c (push_devices, FCM) adds its "delete this session's push_devices rows" step to APP_SIGN_OUT_HOOKS when the
// two lanes merge; nothing here imports its table before then. Each hook gets the school scope and the ended session.
import { and, eq, isNull } from 'drizzle-orm'
import { sessions } from '../db/auth-schema'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { SessionRow } from './sessions'

export type AppSignOutHook = (scope: SchoolScope, session: SessionRow) => Promise<void>

/** Run in order, inside the sign-out's transaction. Empty until lane 0c's push devices merge. */
export const APP_SIGN_OUT_HOOKS: readonly AppSignOutHook[] = []

/**
 * Runs the hooks, then revokes the session (sessions has no RLS; app_user may update it inside a school's
 * transaction), all or nothing. `hooks` is for tests; the route uses APP_SIGN_OUT_HOOKS.
 */
export async function signOutAppSession(
  db: Database,
  session: SessionRow,
  now: Date,
  hooks: readonly AppSignOutHook[] = APP_SIGN_OUT_HOOKS,
): Promise<void> {
  await withSchool(db, session.schoolId, async (scope) => {
    for (const hook of hooks) await hook(scope, session)
    await scope.tx
      .update(sessions)
      .set({ revokedAt: now })
      .where(and(eq(sessions.id, session.id), isNull(sessions.revokedAt)))
  })
}
