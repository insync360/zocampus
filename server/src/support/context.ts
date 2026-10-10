// The support view of a request (Prompt 33, BILL-5): who is looking, at which ONE school, under which grant.
//
// authenticate() (src/auth/middleware.ts) runs the rest of a support request inside supportScope.run(...), so the
// fact travels with the request's own async chain and nothing has to pass it along. withSchool (src/db/school-scope.ts)
// reads it for every school transaction the request opens, whichever route or helper opened it:
//   - the transaction must be for the grant's school, or it is refused (a support view can never read another school);
//   - the transaction is marked (app.support_grant), which makes it read-only in the database and blind to the
//     secret tables (migration 0031).
// So neither depends on a route remembering anything.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { SupportGrantKind } from '@shared/support'

/** A live support view. Built only by src/auth/support-session.ts, from the grant's own row. */
export interface SupportContext {
  /** support_sessions.id */
  sessionId: string
  grantId: string
  /** The one school the grant is for: from the grant's row, never from the request. */
  schoolId: string
  platformUserId: string
  /** The platform team member, as the grant recorded them. */
  name: string
  kind: SupportGrantKind
  reason: string
  /** Who at the school granted it (null: break-glass). */
  grantedBy: string | null
  expiresAt: Date
}

const storage = new AsyncLocalStorage<SupportContext>()

export const supportScope = {
  run<T>(context: SupportContext, fn: () => T): T {
    return storage.run(context, fn)
  },
}

/** The support view this code is running in, if any. */
export function currentSupport(): SupportContext | undefined {
  return storage.getStore()
}
