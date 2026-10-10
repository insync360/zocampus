// /api/platform/support/grants* support access, the platform console's side (Prompt 33; PRD BILL-5). Platform team
// only (permission('platform'): a platform session; a school session is 401 here), as platform_app (withPlatform).
// Every write is idempotent and audited, in the school's own audit log and in platform_audit.
//
//   GET  /support/grants               ?school=<id>        → SupportGrantList (both roles)
//   POST /support/grants               { schoolId, reason, minutes }            → SupportGrantDto: asks the school
//   POST /support/grants/break-glass   { schoolId, reason, minutes, confirm }   → SupportGrantDto: OWNER ONLY, no
//                                      consent; the school's admins and principal are told at once (bell, push, email)
//   POST /support/grants/:id/enter     → SupportEnterTicket: a one-time link to the school's address (the caller's
//                                      own live grant only)
//   POST /support/grants/:id/end       → SupportGrantDto: withdraw a request or end an access early
//
// The console never reads a school's data for a support view: the link opens the school's own app, where the view
// reads as that school (app_user, row-level security) and nothing else.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  SUPPORT_ACCESS_MINUTES,
  SUPPORT_REASON_MAX,
  SUPPORT_REASON_MIN,
  type SupportEnterTicket,
  type SupportGrantList,
} from '@shared/support'
import { createSupportHandoff } from '../auth/support-session'
import { withPlatform, withSchool, type PlatformDatabase } from '../db/school-scope'
import { pushStaffNotices } from '../hr/notify'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  endGrant,
  grantForEntry,
  listGrants,
  openBreakGlass,
  requestAccess,
  type PlatformActor,
} from '../support/grants'
import { noticeSupportAccess } from '../support/notify'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function actorOf(c: Context<AppEnv>): PlatformActor {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return { platformUserId: id, requestId: c.var.requestId, now: c.var.deps.clock.now() }
}

const byId = z.strictObject({ id: z.uuid() })
const listQuery = z.strictObject({ school: z.uuid().optional() })
const minutes = z.union(SUPPORT_ACCESS_MINUTES.map((m) => z.literal(m)))
const reason = z.string().trim().min(SUPPORT_REASON_MIN).max(SUPPORT_REASON_MAX)
const requestBody = z.strictObject({ schoolId: z.uuid(), reason, minutes })
const breakGlassBody = z.strictObject({
  schoolId: z.uuid(),
  reason,
  minutes,
  confirm: z.string().trim().min(1).max(63),
})

/**
 * Tells the school, as the school (its bell items are its own rows): the admins for a request; the admins and the
 * principal, by email too, for a break-glass. Returns after the bell items are committed.
 */
async function tellSchool(
  c: Context<AppEnv>,
  grant: { id: string; schoolId: string; requestedByName: string; minutes: number },
  breakGlass: boolean,
): Promise<void> {
  const { db, clock, jobs, messaging } = c.var.deps
  const notice = await withSchool(db, grant.schoolId, (scope) =>
    noticeSupportAccess(scope, { clock, enqueue: jobs.enqueue }, grant, breakGlass),
  )
  if (notice.queued === 'inline') {
    await pushStaffNotices(
      { db, clock, gateway: messaging.gateway, log: c.var.log },
      grant.schoolId,
      notice.notificationIds,
    )
  }
  if (notice.emails.length) {
    try {
      await messaging.gateway.dispatch(notice.emails, { scope: { schools: [grant.schoolId] } })
    } catch (error) {
      // The bell items are in and the audit log has it; the email is the third notice, and its failure is reported.
      c.var.log.error({ err: error }, 'support access emails could not be handed to the message gateway')
      c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
    }
  }
}

export function platformSupportRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/support/grants', permission('platform'), validate('query', listQuery), async (c) => {
    const now = c.var.deps.clock.now()
    const grants = await withPlatform(platformDb(c), (tx) =>
      listGrants(tx, { schoolId: c.req.valid('query').school, limit: 200 }, now),
    )
    const body: SupportGrantList = { grants, now: now.toISOString() }
    return c.json(body)
  })

  r.post('/support/grants', permission('platform'), idempotent(), validate('json', requestBody), async (c) => {
    const input = c.req.valid('json')
    const actor = actorOf(c)
    const { grant } = await withPlatform(platformDb(c), (tx) => requestAccess(tx, actor, input))
    try {
      await tellSchool(
        c,
        { id: grant.id, schoolId: input.schoolId, requestedByName: grant.requestedBy.name, minutes: input.minutes },
        false,
      )
    } catch (error) {
      // The request stands and shows in the school's Settings; only its bell item is missing.
      c.var.log.error({ err: error }, 'the school could not be told about a support access request')
      c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
    }
    c.var.log.info({ school_id: input.schoolId, support_grant_id: grant.id }, 'support access requested')
    return c.json(grant, 201)
  })

  r.post(
    '/support/grants/break-glass',
    permission('platform'),
    idempotent(),
    validate('json', breakGlassBody),
    async (c) => {
      const input = c.req.valid('json')
      const actor = actorOf(c)
      const db = platformDb(c)
      const { grant } = await withPlatform(db, (tx) => openBreakGlass(tx, actor, input))
      try {
        await tellSchool(
          c,
          { id: grant.id, schoolId: input.schoolId, requestedByName: grant.requestedBy.name, minutes: input.minutes },
          true,
        )
      } catch (error) {
        // Access without consent is only allowed with the school told at once: if it can't be, there is no access.
        c.var.log.error({ err: error }, 'the school could not be told about a break-glass access: ending it')
        c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
        await withPlatform(db, (tx) => endGrant(tx, { ...actor, now: c.var.deps.clock.now() }, grant.id))
        throw new AppError(
          'service_unavailable',
          'The school could not be told, so the access was not opened. Try again.',
        )
      }
      c.var.log.warn({ school_id: input.schoolId, support_grant_id: grant.id }, 'break-glass support access opened')
      return c.json(grant, 201)
    },
  )

  // No idempotent(): a stored response would keep the one-time link (a secret) for a day. Asking twice just makes a
  // new code and cancels the earlier one.
  r.post('/support/grants/:id/enter', permission('platform'), validate('param', byId), async (c) => {
    const actor = actorOf(c)
    const { id } = c.req.valid('param')
    const ticket: SupportEnterTicket = await withPlatform(platformDb(c), async (tx) => {
      const grant = await grantForEntry(tx, actor, id)
      return createSupportHandoff(c, tx, grant, actor.platformUserId, actor.now)
    })
    // Never cached: the link is a one-time secret.
    c.header('cache-control', 'no-store')
    return c.json(ticket, 201)
  })

  r.post('/support/grants/:id/end', permission('platform'), idempotent(), validate('param', byId), async (c) => {
    const actor = actorOf(c)
    const grant = await withPlatform(platformDb(c), (tx) => endGrant(tx, actor, c.req.valid('param').id))
    c.var.log.info({ support_grant_id: grant.id, status: grant.status }, 'support access ended by the platform')
    return c.json(grant, 200)
  })

  return r
}
