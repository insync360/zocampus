// /api/platform/support/tickets* the platform team's ticket queue (Prompt 33; PRD BILL-6). Platform team only
// (permission('platform'): a platform session; a school session is 401 here), as platform_app (withPlatform). Both
// roles, owner and support, work tickets. Every write is idempotent and audited in platform_audit (with the school and
// the ticket; never a message's text).
//
//   GET   /support/tickets              ?status=&school=<id>&assignee=<id>&mine=1   → PlatformTicketList
//   GET   /support/tickets/:id          → PlatformTicketDto: the conversation, internal notes and where it was raised
//   POST  /support/tickets/:id/messages { body, internal?, status? } → PlatformTicketDto: a reply the school reads
//                                       (its raiser is told: bell, push and email), or an internal note (nobody is)
//   PATCH /support/tickets/:id          { status?, priority?, assigneeId? } → PlatformTicketDto
//   GET   /support/tickets/:id/messages/:messageId/attachment → a 5-minute signed link (audited)
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { TICKET_BODY_MAX, TICKET_PRIORITIES, TICKET_STATUSES, type PlatformTicketList } from '@shared/support'
import { withPlatform, withSchool, type PlatformDatabase } from '../db/school-scope'
import { pushStaffNotices } from '../hr/notify'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { noticeTicket } from '../support/notify'
import {
  listPlatformTickets,
  platformAttachmentLink,
  platformReply,
  platformTicket,
  supportTeam,
  updatePlatformTicket,
  type TicketActor,
  type TicketNotice,
} from '../support/tickets'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function actorOf(c: Context<AppEnv>): TicketActor {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return { platformUserId: id, requestId: c.var.requestId, now: c.var.deps.clock.now() }
}

const byId = z.strictObject({ id: z.uuid() })
const byMessage = z.strictObject({ id: z.uuid(), messageId: z.uuid() })
const status = z.enum(TICKET_STATUSES)
const listQuery = z.strictObject({
  status: status.optional(),
  school: z.uuid().optional(),
  assignee: z.uuid().optional(),
  mine: z.enum(['1']).optional(),
})
const replyBody = z.strictObject({
  body: z.string().trim().min(1).max(TICKET_BODY_MAX),
  internal: z.boolean().optional(),
  status: status.optional(),
})
const patchBody = z
  .strictObject({
    status: status.optional(),
    priority: z.enum(TICKET_PRIORITIES).optional(),
    assigneeId: z.uuid().nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Say what to change.')

/**
 * Tells the ticket's raiser, as the school (the bell item is the school's own row): bell, push, and an email through
 * the message gateway. After the commit; a failure is logged and reported, and never undoes the reply.
 */
async function tellRaiser(c: Context<AppEnv>, notices: readonly TicketNotice[]): Promise<void> {
  const { db, clock, jobs, messaging } = c.var.deps
  for (const n of notices) {
    try {
      const notice = await withSchool(db, n.schoolId, (scope) =>
        noticeTicket(scope, { clock, enqueue: jobs.enqueue }, n.ticket, n.event),
      )
      if (notice.queued === 'inline') {
        await pushStaffNotices(
          { db, clock, gateway: messaging.gateway, log: c.var.log },
          n.schoolId,
          notice.notificationIds,
        )
      }
      if (notice.emails.length) {
        await messaging.gateway.dispatch(notice.emails, { scope: { schools: [n.schoolId] } })
      }
    } catch (error) {
      c.var.log.error({ err: error, ticket: n.ticket.number }, 'a ticket’s raiser could not be told')
      c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
    }
  }
}

// A ticket as the platform sees it carries its internal notes. The idempotency table is readable by the school's
// connections too, so these writes keep no response body there: a retried write runs once and answers 409
// idempotency_already_processed, and the console loads the ticket again.
const NO_STORED_BODY = { storeBody: false } as const

export function platformTicketRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/support/tickets', permission('platform'), validate('query', listQuery), async (c) => {
    const q = c.req.valid('query')
    const actor = actorOf(c)
    const body: PlatformTicketList = await withPlatform(platformDb(c), async (tx) => ({
      tickets: await listPlatformTickets(
        tx,
        { status: q.status, schoolId: q.school, assigneeId: q.mine ? actor.platformUserId : q.assignee },
        actor.now,
      ),
      team: await supportTeam(tx),
      now: actor.now.toISOString(),
    }))
    return c.json(body)
  })

  r.get('/support/tickets/:id', permission('platform'), validate('param', byId), async (c) => {
    const now = c.var.deps.clock.now()
    return c.json(await withPlatform(platformDb(c), (tx) => platformTicket(tx, c.req.valid('param').id, now)))
  })

  r.post(
    '/support/tickets/:id/messages',
    permission('platform'),
    idempotent(NO_STORED_BODY),
    validate('param', byId),
    validate('json', replyBody),
    async (c) => {
      const actor = actorOf(c)
      const input = c.req.valid('json')
      const { ticket, notices } = await withPlatform(platformDb(c), (tx) =>
        platformReply(tx, actor, c.req.valid('param').id, {
          body: input.body,
          internal: input.internal === true,
          status: input.status,
        }),
      )
      await tellRaiser(c, notices)
      c.var.log.info({ ticket: ticket.number, internal: input.internal === true }, 'support ticket answered')
      return c.json(ticket, 201)
    },
  )

  r.patch(
    '/support/tickets/:id',
    permission('platform'),
    idempotent(NO_STORED_BODY),
    validate('param', byId),
    validate('json', patchBody),
    async (c) => {
      const actor = actorOf(c)
      const { ticket, notices } = await withPlatform(platformDb(c), (tx) =>
        updatePlatformTicket(tx, actor, c.req.valid('param').id, c.req.valid('json')),
      )
      await tellRaiser(c, notices)
      return c.json(ticket, 200)
    },
  )

  r.get(
    '/support/tickets/:id/messages/:messageId/attachment',
    permission('platform'),
    validate('param', byMessage),
    async (c) => {
      const actor = actorOf(c)
      const { id, messageId } = c.req.valid('param')
      const link = await withPlatform(platformDb(c), (tx) =>
        platformAttachmentLink(tx, actor, id, messageId, c.var.deps.files),
      )
      c.header('cache-control', 'no-store')
      return c.json(link)
    },
  )

  return r
}
