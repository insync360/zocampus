// Support tickets, the school's side (Prompt 33; PRD BILL-6). The contract is shared/support.ts.
//
//   POST /support/tickets/attachments                          201 a signed PUT link for a file to attach
//   POST /support/tickets                                      201 raise a ticket (audited; at most 20 an hour a person)
//   GET  /support/tickets                                      the person's own tickets; the whole school's for the
//                                                              admin and the principal (support.tickets.view_all)
//   GET  /support/tickets/:id                                  one ticket with its conversation
//   POST /support/tickets/:id/messages                         reply (reopens a resolved ticket; a closed one: 409)
//   POST /support/tickets/:id/close                            close it (audited)
//   GET  /support/tickets/:id/messages/:messageId/attachment   a 5-minute signed link to a message's file
//
// Every route is support.tickets.raise: anyone on the staff, never a parent (parents ask the school, through queries).
// A person sees and answers the tickets they raised; the admin and the principal every ticket of the school. Another
// school's ticket, or someone else's, is a 404 either way. The platform team's internal notes never reach any of
// these responses (src/support/tickets.ts, and a row policy in migration 0031).
// A support view can call none of them: they are not on its allowlist, and it never writes.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { can } from '@shared/permissions'
import {
  TICKET_ATTACHMENT_MAX_BYTES,
  TICKET_ATTACHMENT_NAME_MAX,
  TICKET_ATTACHMENT_TYPES,
  TICKET_BODY_MAX,
  TICKET_CATEGORIES,
  TICKET_SUBJECT_MAX,
  type TicketList,
} from '@shared/support'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { findUserById } from '../auth/users'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorizeList, permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  closeTicket,
  listSchoolTickets,
  raiseTicket,
  requestTicketAttachment,
  sanitiseTicketContext,
  schoolAttachmentLink,
  schoolReply,
  schoolTicket,
  ticketAuditView,
  type TicketViewer,
} from '../support/tickets'

const RAISE = 'support.tickets.raise' as const
const RAISE_LIMIT = rateLimit({ name: 'support.tickets.raise', limit: 20, windowSeconds: 3600, by: 'user' })
// An upload link is a 10 MB slot in the school's file store, and a reply is a row and a bell item for the platform
// team: both are bounded per person, generously for real use.
const UPLOAD_LIMIT = rateLimit({ name: 'support.tickets.upload', limit: 30, windowSeconds: 3600, by: 'user' })
const REPLY_LIMIT = rateLimit({ name: 'support.tickets.reply', limit: 60, windowSeconds: 3600, by: 'user' })

const byId = z.strictObject({ id: z.uuid() })
const byMessage = z.strictObject({ id: z.uuid(), messageId: z.uuid() })

const attachmentFile = {
  // A plain name: no path, no control characters. The stored name is cleaned again (safeFileName).
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(TICKET_ATTACHMENT_NAME_MAX)
    .refine((v) => !/[\\/]/.test(v) && ![...v].some((ch) => ch.charCodeAt(0) < 0x20), 'must be a file name'),
  contentType: z.enum(TICKET_ATTACHMENT_TYPES),
  sizeBytes: z.number().int().min(1).max(TICKET_ATTACHMENT_MAX_BYTES),
}
const attachmentRequest = z.strictObject(attachmentFile)
const attachment = z
  .strictObject({ uploadId: z.uuid(), ...attachmentFile })
  .nullable()
  .optional()
const text = z.string().trim().min(1).max(TICKET_BODY_MAX)
// Each is cut to size and checked again before it is stored (sanitiseTicketContext); nothing else is accepted.
const contextBody = z
  .strictObject({
    page: z.string().max(600).nullable().optional(),
    userAgent: z.string().max(600).nullable().optional(),
    viewport: z.string().max(40).nullable().optional(),
    language: z.string().max(40).nullable().optional(),
    release: z.string().max(80).nullable().optional(),
  })
  .optional()
const raiseBody = z.strictObject({
  category: z.enum(TICKET_CATEGORIES),
  subject: z.string().trim().min(3).max(TICKET_SUBJECT_MAX),
  body: text,
  urgent: z.boolean().optional(),
  context: contextBody,
  attachment,
})
const replyBody = z.strictObject({ body: text, attachment })

/**
 * Who is asking. Taking the list scope is the gate's scope check for a role limited to its own records (a teacher,
 * non-teaching staff): tickets need no staff record, so the limit applied is "the tickets this person raised".
 */
async function viewerOf(c: Context<AppEnv>): Promise<TicketViewer> {
  await authorizeList(c, RAISE)
  const session = signedIn(c)
  const principal = c.var.principal
  const name = (await findUserById(c.var.deps.db, session.userId))?.name
  if (!principal || !name) throw new AppError('unauthorized', 'Sign in to continue.')
  return {
    userId: session.userId,
    name,
    role: session.activeRole,
    seesAll: can(principal, 'support.tickets.view_all'),
  }
}

export function supportTicketRoutes() {
  const r = new Hono<AppEnv>()

  r.post(
    '/support/tickets/attachments',
    permission(RAISE),
    UPLOAD_LIMIT,
    validate('json', attachmentRequest),
    async (c) => {
      const input = c.req.valid('json')
      const { clock, files } = c.var.deps
      const viewer = await viewerOf(c)
      // Nothing is written: the ticket is a link to upload to, bound to this person, type and size.
      const ticket = await requestTicketAttachment(signedIn(c).schoolId, viewer.userId, input, { clock, files })
      return c.json(ticket, 201)
    },
  )

  r.post('/support/tickets', permission(RAISE), RAISE_LIMIT, idempotent(), validate('json', raiseBody), async (c) => {
    const input = c.req.valid('json')
    const { clock, files } = c.var.deps
    const viewer = await viewerOf(c)
    const ctx = auditContextOf(c)
    const context = sanitiseTicketContext(input.context, c.req.header('user-agent'))
    const created = await withSchoolFor(c, async (scope) => {
      const created = await raiseTicket(scope, { clock, files }, viewer, {
        category: input.category,
        subject: input.subject,
        body: input.body,
        urgent: input.urgent === true,
        context,
        attachment: input.attachment ?? null,
      })
      await audit(scope, ctx, 'support_ticket.raise', { type: 'support_ticket', id: created.id }, null, {
        ...ticketAuditView(created),
        attachment: Boolean(input.attachment),
      })
      await completeIdempotentIn(c, scope.tx, 201, created)
      return created
    })
    c.var.log.info({ ticket: created.number, priority: created.priority }, 'support ticket raised')
    return c.json(created, 201)
  })

  r.get('/support/tickets', permission(RAISE), async (c) => {
    const viewer = await viewerOf(c)
    const body: TicketList = { tickets: await withSchoolFor(c, (scope) => listSchoolTickets(scope, viewer)) }
    return c.json(body)
  })

  r.get('/support/tickets/:id', permission(RAISE), validate('param', byId), async (c) => {
    const viewer = await viewerOf(c)
    const { id } = c.req.valid('param')
    return c.json(await withSchoolFor(c, (scope) => schoolTicket(scope, viewer, id)))
  })

  r.post(
    '/support/tickets/:id/messages',
    permission(RAISE),
    REPLY_LIMIT,
    idempotent(),
    validate('param', byId),
    validate('json', replyBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, files } = c.var.deps
      const viewer = await viewerOf(c)
      const ctx = auditContextOf(c)
      const ticket = await withSchoolFor(c, async (scope) => {
        const ticket = await schoolReply(scope, { clock, files }, viewer, id, {
          body: input.body,
          attachment: input.attachment ?? null,
        })
        await audit(scope, ctx, 'support_ticket.reply', { type: 'support_ticket', id }, null, {
          ...ticketAuditView(ticket),
          attachment: Boolean(input.attachment),
          messages: ticket.messages.length,
        })
        await completeIdempotentIn(c, scope.tx, 201, ticket)
        return ticket
      })
      return c.json(ticket, 201)
    },
  )

  r.post('/support/tickets/:id/close', permission(RAISE), idempotent(), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const viewer = await viewerOf(c)
    const ctx = auditContextOf(c)
    const ticket = await withSchoolFor(c, async (scope) => {
      const { ticket, changed } = await closeTicket(scope, c.var.deps.clock, viewer, id)
      if (changed) {
        await audit(scope, ctx, 'support_ticket.close', { type: 'support_ticket', id }, null, ticketAuditView(ticket))
      }
      await completeIdempotentIn(c, scope.tx, 200, ticket)
      return ticket
    })
    return c.json(ticket, 200)
  })

  r.get(
    '/support/tickets/:id/messages/:messageId/attachment',
    permission(RAISE),
    validate('param', byMessage),
    async (c) => {
      const viewer = await viewerOf(c)
      const { id, messageId } = c.req.valid('param')
      const link = await withSchoolFor(c, (scope) =>
        schoolAttachmentLink(scope, viewer, id, messageId, c.var.deps.files),
      )
      // A signed link is a short-lived secret: never cached.
      c.header('cache-control', 'no-store')
      return c.json(link)
    },
  )

  return r
}
