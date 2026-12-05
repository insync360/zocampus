// Sign-in events go to the audit log (AUTH-6): every sign-in, failure, lockout, reset, role switch and sign-out.
// When the school is known, into that school's audit_log (as the school, through RLS); before a school is known (the
// root address), into platform_audit as a school-realm entry. No phone numbers, emails or codes in the entries:
// the actor id (when known and a member of the school), the method, the reason; details go through the audit
// masker (src/audit/audit.ts).
import type { Context } from 'hono'
import { eq } from 'drizzle-orm'
import { maskAuditDetail } from '../audit/audit'
import { auditLog } from '../db/core-schema'
import { platformAudit, userRoles } from '../db/auth-schema'
import { withPlatform, withSchool, type PlatformDatabase } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { isApiHostRequest } from './school-context'
import { uuidv7 } from '../lib/uuid'

export type AuthAction =
  | 'auth.sign_in'
  | 'auth.sign_in_failed'
  | 'auth.lockout'
  | 'auth.password_reset'
  | 'auth.password_reset_failed'
  | 'auth.role_switch'
  | 'auth.sign_out'
  // An app session's refresh token presented a second time: the session was revoked (app-sessions.ts).
  | 'auth.refresh_reused'
  | 'auth.totp_enabled'
  | 'auth.invite_created'
  | 'auth.invite_accepted'
  // A platform team member's enrolment (platform-enrolment.ts): the link's password step, the authenticator key shown,
  // the code confirmed, and refusals (a bad link or a wrong code).
  | 'auth.enrolment_password_set'
  | 'auth.enrolment_totp_issued'
  | 'auth.enrolment_completed'
  | 'auth.enrolment_failed'

export interface AuthEvent {
  action: AuthAction
  schoolId?: string | null
  /** The person, when known. Unknown (a wrong phone or name) is recorded as a system entry. */
  userId?: string | null
  detail?: Record<string, unknown>
}

export async function auditAuth(c: Context<AppEnv>, event: AuthEvent): Promise<void> {
  const { db, clock } = c.var.deps
  const now = clock.now()
  // Every sign-in event on the native app's API host says so (client 'app'): its sign-in steps are shared with the
  // web (checkCode, checkStaffPassword), so the failures and lockouts they record are marked here, in one place.
  const raw = isApiHostRequest(c) ? { ...event.detail, client: 'app' } : event.detail
  const detail = raw ? maskAuditDetail(raw) : null
  const actor = event.userId
    ? { actorType: 'user' as const, actorId: event.userId }
    : { actorType: 'system' as const, actorId: null }
  if (event.schoolId) {
    const schoolId = event.schoolId
    await withSchool(db, schoolId, async ({ tx }) => {
      // Only a person who belongs to this school is named in its log. A failed sign-in or reset that matched an
      // account with no role here is a system entry: the school must not learn another school's account ids.
      const member =
        event.userId !== null &&
        event.userId !== undefined &&
        (await tx.select({ id: userRoles.id }).from(userRoles).where(eq(userRoles.userId, event.userId)).limit(1))
          .length > 0
      await tx.insert(auditLog).values({
        id: uuidv7(now.getTime()),
        schoolId,
        ...(member ? actor : { actorType: 'system' as const, actorId: null }),
        action: event.action,
        entityType: 'user',
        entityId: member ? (event.userId ?? null) : null,
        after: detail,
        requestId: c.var.requestId,
      })
    })
    return
  }
  await db.insert(platformAudit).values({
    id: uuidv7(now.getTime()),
    realm: 'school',
    ...actor,
    action: event.action,
    entityType: 'user',
    entityId: event.userId ?? null,
    detail,
    requestId: c.var.requestId,
  })
}

/** The platform team's own events, as platform_app. */
export async function auditPlatform(
  c: Context<AppEnv>,
  platformDb: PlatformDatabase,
  event: { action: AuthAction; platformUserId?: string | null; detail?: Record<string, unknown> },
): Promise<void> {
  const now = c.var.deps.clock.now()
  await withPlatform(platformDb, (tx) =>
    tx.insert(platformAudit).values({
      id: uuidv7(now.getTime()),
      realm: 'platform',
      actorType: event.platformUserId ? 'platform' : 'system',
      actorId: event.platformUserId ?? null,
      action: event.action,
      entityType: 'platform_user',
      entityId: event.platformUserId ?? null,
      detail: event.detail ? maskAuditDetail(event.detail) : null,
      requestId: c.var.requestId,
    }),
  )
}
