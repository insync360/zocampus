// Support access, the school's side (Prompt 33, BILL-5).
//
//   POST /auth/support/enter      { code }   the one-time code from the platform console → the support cookie   public
//   POST /auth/support/exit                  leave the support view (ends that session only)                    public
//   GET  /support/access                     every request and access this school has had → SupportGrantList    admin
//   POST /support/access/grant    { id, minutes }   grant a waiting request for 15, 30 or 60 minutes            admin
//   POST /support/access/decline  { id }                                                                        admin
//   POST /support/access/revoke   { id }     end an access at once (or decline a waiting request)               admin
//
// The ids travel in the body, not the path, so revoke and decline (and leaving a view) can be on the short list of
// writes a suspended school still takes (src/http/read-only.ts): ending an access must always work.
// A support view itself can call none of the /support/access routes (they are not on its allowlist, and a view never
// writes), so it can neither see who else has asked nor answer its own request.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { SUPPORT_ACCESS_MINUTES, type SupportGrantList } from '@shared/support'
import { auditContextOf } from '../audit/audit'
import {
  clearSupportCookie,
  redeemSupportHandoff,
  revokeSupportSession,
  startSupportCookie,
} from '../auth/support-session'
import { findUserById } from '../auth/users'
import { withPlatform } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { supportActorDetail, writeSupportAudit } from '../support/audit'
import { decideGrant, listSchoolGrants, revokeGrant, type SchoolDecider } from '../support/grants'

const SCHOOL_ONLY = { scope: 'school-only' } as const
const byId = z.strictObject({ id: z.uuid() })
const grantBody = z.strictObject({
  id: z.uuid(),
  minutes: z.union(SUPPORT_ACCESS_MINUTES.map((m) => z.literal(m))),
})
// `<school id>.<43 characters>`: checked again where it is used.
const enterBody = z.strictObject({ code: z.string().min(60).max(120) })

// A code is 256 random bits and lives 60 seconds; this only keeps a script from hammering the lookup.
const ENTER_LIMIT = rateLimit({ name: 'support.enter', limit: 20, windowSeconds: 60, by: 'ip' })

/** The admin deciding, as the grant and the audit log name them. */
async function deciderOf(c: Context<AppEnv>): Promise<SchoolDecider> {
  const ctx = auditContextOf(c)
  const name = (await findUserById(c.var.deps.db, ctx.actorId))?.name
  if (!name) throw new AppError('unauthorized', 'Sign in to continue.')
  return { userId: ctx.actorId, name }
}

export function supportViewRoutes() {
  const r = new Hono<AppEnv>()

  r.post('/enter', permission('public'), ENTER_LIMIT, validate('json', enterBody), async (c) => {
    const { db, platformDb, clock } = c.var.deps
    // Never on top of someone's school session: a support view would then sit in that person's browser, refusing
    // their writes (their own revoke of this very access, their sign-out) until it ran out. The person signs out of
    // the school first, or the team member uses their own browser.
    if (c.var.session || c.var.pendingSession) {
      throw new AppError(
        'conflict',
        'Someone is signed in to this school on this browser. Sign out first, or open the support view in another browser.',
        { details: { reason: 'school_session_present' } },
      )
    }
    const redeemed = await redeemSupportHandoff(c, c.req.valid('json').code)
    if (!redeemed || !platformDb) {
      // One answer for every reason (wrong, used, late, revoked meanwhile): nothing to learn from trying.
      throw new AppError(
        'support_ended',
        'This support link has expired or was already used. Open the view again from the console.',
      )
    }
    const { view, cookie } = redeemed
    // The start goes into the school's audit log BEFORE the cookie is handed over: a view that can't be recorded
    // doesn't start (its session is ended again).
    try {
      await withPlatform(platformDb, (tx) =>
        writeSupportAudit(tx, {
          schoolId: view.schoolId,
          platformUserId: view.platformUserId,
          action: 'support.view_started',
          grantId: view.grantId,
          detail: { ...supportActorDetail(view), expiresAt: view.expiresAt.toISOString() },
          requestId: c.var.requestId,
        }),
      )
    } catch (error) {
      c.var.log.error({ err: error }, 'a support view could not be recorded as started: not started')
      c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
      await revokeSupportSession(db, view.schoolId, view.sessionId, clock.now()).catch(() => undefined)
      throw new AppError('service_unavailable', 'Support access is unavailable right now. Please try again later.')
    }
    startSupportCookie(c, cookie, view)
    c.var.log.info({ school_id: view.schoolId, support_grant_id: view.grantId }, 'support view started')
    return c.json({
      status: 'entered' as const,
      expiresAt: view.expiresAt.toISOString(),
      now: clock.now().toISOString(),
    })
  })

  r.post('/exit', permission('public'), async (c) => {
    const { db, platformDb, clock } = c.var.deps
    const view = c.var.support
    if (view) {
      await revokeSupportSession(db, view.schoolId, view.sessionId, clock.now())
      if (platformDb) {
        await withPlatform(platformDb, (tx) =>
          writeSupportAudit(tx, {
            schoolId: view.schoolId,
            platformUserId: view.platformUserId,
            action: 'support.view_left',
            grantId: view.grantId,
            detail: supportActorDetail(view),
            requestId: c.var.requestId,
          }),
        )
      }
    }
    clearSupportCookie(c)
    return c.json({ status: 'left' as const })
  })

  return r
}

export function supportAccessRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/support/access', permission('support.access.view', SCHOOL_ONLY), async (c) => {
    const now = c.var.deps.clock.now()
    const grants = await withSchoolFor(c, (scope) => listSchoolGrants(scope, now))
    const body: SupportGrantList = { grants, now: now.toISOString() }
    return c.json(body)
  })

  r.post(
    '/support/access/grant',
    permission('support.access.decide', SCHOOL_ONLY),
    idempotent(),
    validate('json', grantBody),
    async (c) => {
      const { id, minutes } = c.req.valid('json')
      const decider = await deciderOf(c)
      const now = c.var.deps.clock.now()
      const grant = await withSchoolFor(c, async (scope) => {
        const result = await decideGrant(scope, auditContextOf(c), decider, id, { grant: minutes }, now)
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      c.var.log.info({ support_grant_id: grant.id, minutes }, 'support access granted')
      return c.json(grant, 200)
    },
  )

  r.post(
    '/support/access/decline',
    permission('support.access.decide', SCHOOL_ONLY),
    idempotent(),
    validate('json', byId),
    async (c) => {
      const { id } = c.req.valid('json')
      const decider = await deciderOf(c)
      const now = c.var.deps.clock.now()
      const grant = await withSchoolFor(c, async (scope) => {
        const result = await decideGrant(scope, auditContextOf(c), decider, id, 'decline', now)
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(grant, 200)
    },
  )

  r.post(
    '/support/access/revoke',
    permission('support.access.decide', SCHOOL_ONLY),
    idempotent(),
    validate('json', byId),
    async (c) => {
      const { id } = c.req.valid('json')
      const decider = await deciderOf(c)
      const now = c.var.deps.clock.now()
      const grant = await withSchoolFor(c, async (scope) => {
        const result = await revokeGrant(scope, auditContextOf(c), decider, id, now)
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      c.var.log.info({ support_grant_id: grant.id, status: grant.status }, 'support access revoked')
      return c.json(grant, 200)
    },
  )

  return r
}
