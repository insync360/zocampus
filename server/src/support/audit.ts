// What a support view does goes into the SCHOOL'S OWN audit log (Prompt 33, BILL-5), where its admin reads it
// (Settings → Audit log, Settings → Support access): one entry per request, written BEFORE the data is read, so a
// request that can't be recorded is not served.
//
//   support.view            a page of data was read: the route and the path
//   support.view_refused    a read outside the support view's allowlist was refused
//   support.write_refused   an attempt to change something was refused
//
// The entries are written as the platform (actor_type 'platform', the team member's id), through platform_app: a
// school's own connection can never write an entry posing as the platform (0002's audit_log_school_actor), and the
// platform's can never write one posing as a person of the school (audit_log_platform_insert).
import { sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { withPlatform, type PlatformTx } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import type { SupportContext } from './context'

export type SupportRequestAction = 'support.view' | 'support.view_refused' | 'support.write_refused'

/** Who an entry says was looking, and with whose leave: "support (name) on behalf of …". */
export function supportActorDetail(view: Pick<SupportContext, 'name' | 'kind' | 'grantedBy'>): Record<string, unknown> {
  return {
    supportUser: view.name,
    // The school person who granted the access; for break-glass nobody did.
    onBehalfOf: view.grantedBy,
    breakGlass: view.kind === 'break_glass',
  }
}

/** One entry in a school's audit log, as the platform. For the grant's lifecycle and each request under it. */
export async function writeSupportAudit(
  tx: PlatformTx,
  entry: {
    schoolId: string
    platformUserId: string
    action: string
    grantId: string
    detail: Record<string, unknown>
    requestId: string
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_log (id, school_id, actor_type, actor_id, action, entity_type, entity_id, after, request_id)
    VALUES (gen_random_uuid(), ${entry.schoolId}, 'platform', ${entry.platformUserId}, ${entry.action},
            'support_access', ${entry.grantId}, ${JSON.stringify(entry.detail)}::jsonb, ${entry.requestId.slice(0, 128)})`)
}

/**
 * Records one request of a support view in the school's audit log. Throws 503 if it can't: the caller must not go on
 * to serve the request. The query string is left out (it can carry a name someone searched for).
 */
export async function recordSupportRequest(
  c: Context<AppEnv>,
  view: SupportContext,
  action: SupportRequestAction,
  route?: string,
): Promise<void> {
  const platformDb = c.var.deps.platformDb
  try {
    if (!platformDb) throw new Error('no platform database')
    await withPlatform(platformDb, (tx) =>
      writeSupportAudit(tx, {
        schoolId: view.schoolId,
        platformUserId: view.platformUserId,
        action,
        grantId: view.grantId,
        detail: {
          ...supportActorDetail(view),
          request: `${c.req.method} ${route ?? c.req.path}`,
          path: c.req.path,
        },
        requestId: c.var.requestId,
      }),
    )
  } catch (error) {
    c.var.log.error({ err: error, action }, 'a support view request could not be recorded: refused')
    c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
    throw new AppError('service_unavailable', 'Support access is unavailable right now. Please try again later.')
  }
}
