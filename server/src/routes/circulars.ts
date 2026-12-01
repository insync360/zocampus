// Circulars and message templates (Prompt 22; PRD COM-1, COM-7). Contract: shared/circulars.ts.
//
//   POST /circulars/estimate           communication.circulars.manage   who an audience reaches now, and the billed
//                                                                     estimate of its paid messages (the gateway's own
//                                                                     plan, Prompt 21); writes nothing
//   GET  /circulars/channels           communication.circulars.manage   the school's paid channels (WhatsApp, SMS), and
//                                                                     who writes drafts for it
//   POST /circulars/draft              communication.circulars.manage   "Write with AI": a title and body for the form;
//                                                                     writes nothing (limits: http/costly.ts)
//   POST /circulars/attachments        communication.circulars.manage   201 a signed upload link for an attachment
//   POST /circulars                    communication.circulars.manage   201 send now, or schedule (audited)
//   GET  /circulars                    communication.view (school)    the console's list, with delivered and read
//   GET  /circulars/inbox              communication.view             the caller's own circulars (a parent's, or a staff
//                                                                     member's notices) and their unread count
//   GET  /circulars/:id                communication.view (school)    one, with its figures
//   GET  /circulars/:id/recipients     communication.view (school)    who it went to, each with a status
//   POST /circulars/:id/send-now       communication.circulars.manage   send a scheduled one now (audited)
//   POST /circulars/:id/cancel         communication.circulars.manage   cancel a scheduled one (audited)
//   POST /circulars/:id/resend         communication.circulars.manage   SMS the recipients it failed to reach (audited)
//   POST /circulars/:id/read           communication.view             the caller opened it: read (and its bell item)
//   GET  /circulars/:id/attachment     communication.view             a short-lived signed download link, only for
//                                                                     the console (school scope) or a recipient
//   GET  /templates                    communication.view (school)    the school's templates (EN/HI/KN)
//   PUT  /templates/:key               communication.templates.edit   save a template (audited; as admin/principal)
//
// Visibility: a parent's inbox holds only circulars they were a recipient of (their children's class or section, all
// parents, or their number on a custom list), never a staff notice; a staff member's holds the staff notices sent to
// them. The person always comes from the session: a parent's guardian records are those with their account's phone.
// Read receipts are not audited (like the bell's); every other write is.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { sql } from 'drizzle-orm'
import { sampleCircularDraft, type CircularDraft } from '@shared/circular-draft'
import { templateProblem, type InboxPage, type SchoolChannels } from '@shared/circulars'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { attachmentLink, requestAttachmentUpload } from '../circulars/attachments'
import { estimateReach } from '../circulars/estimate'
import { cancelScheduled, createCircular, sendScheduledNow, type NextStep } from '../circulars/create'
import {
  dispatchCircular,
  dispatchResend,
  resendCircular,
  settleDispatch,
  settleResend,
  type CircularDeps,
} from '../circulars/send'
import {
  failedRecipients,
  getCircular,
  getCircularRow,
  inboxOf,
  isRecipient,
  listCirculars,
  listRecipients,
  isSettled,
  markCircularRead,
  type Reader,
} from '../circulars/store'
import { listTemplates, updateTemplate } from '../circulars/templates'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorizeList, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { countHit } from '../http/rate-limit'
import { validate } from '../http/validate'
import { JobQueueNotRunningError } from '../jobs/enqueue'
import { AppError } from '../lib/errors'
import {
  attachmentRequest,
  byId,
  createCircularBody,
  draftBody,
  estimateBody,
  listQuery,
  templateBody,
  templateKey,
} from './circulars-schemas'

const SCHOOL_ONLY = { scope: 'school-only' } as const
/** What one school may ask the AI writer in a day: a real office writes a handful; this bounds the bill. */
const AI_DRAFTS_PER_SCHOOL = { name: 'ai-drafts-school', limit: 200, windowSeconds: 86_400, by: 'subject' } as const
/** The first send plus resends a circular may have (migration 0018: batch_ids holds at most 50). */
const MAX_SENDS = 50

/** The deps the sending code needs, from the app's. */
export function circularDeps(c: Context<AppEnv>): CircularDeps {
  const { db, clock, log, messaging, config } = c.var.deps
  return { db, clock, log, gateway: messaging.gateway, config, recipientKey: messaging.recipientKey }
}

function writeDeps(c: Context<AppEnv>) {
  const { clock, files, jobs, messaging } = c.var.deps
  return { clock, files, recipientKey: messaging.recipientKey, enqueue: jobs.enqueue }
}

/** The signed-in person's name, for "Sent by". */
async function authorOf(c: Context<AppEnv>) {
  const ctx = auditContextOf(c)
  const user = await findUserById(c.var.deps.db, ctx.actorId)
  return { userId: ctx.actorId, name: user?.name?.trim() || 'School office' }
}

/**
 * After the commit: when the job queue wasn't running, hand the circular's messages to the gateway here (once:
 * dispatchCircular claims it), so a circular never stays unsent. Never fails the request: the circular is already in
 * the app, and a failure is logged.
 */
async function dispatchIfInline(c: Context<AppEnv>, next: NextStep, circularId: string) {
  if (next !== 'inline') return
  const session = signedIn(c)
  try {
    await dispatchCircular(circularDeps(c), session.schoolId, circularId)
  } catch (error) {
    c.var.log.error({ err: error, circularId }, 'circular dispatch failed (the circular is in the app)')
    // Nothing will retry it: settle it, so whoever it didn't reach counts as failed and can be resent to.
    await settleDispatch(circularDeps(c), session.schoolId, circularId).catch(() => undefined)
  }
}

/** Whose inbox: a parent's (by their account's phone) or a staff member's (their record); null for neither. */
async function readerOf(c: Context<AppEnv>): Promise<Reader | null> {
  const principal = await principalOf(c)
  if (principal.role === 'parent') {
    const phone = (await findUserById(c.var.deps.db, principal.userId))?.phone
    return phone ? { parentPhone: phone, childIds: principal.childIds } : null
  }
  return principal.staffId ? { staffId: principal.staffId } : null
}

const auditCircular = (row: { title: string; audience_label: string; channels: string[] }) => ({
  title: row.title,
  audience: row.audience_label,
  channels: row.channels.join(','),
})

export function circularRoutes() {
  const r = new Hono<AppEnv>()

  r.post(
    '/circulars/estimate',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    validate('json', estimateBody),
    async (c) => {
      const input = c.req.valid('json')
      const body = await estimateReach(circularDeps(c), signedIn(c).schoolId, input)
      return c.json(body)
    },
  )

  // Which paid channels the school has (Compose sets its WhatsApp and SMS switches from it before any audience).
  r.get('/circulars/channels', permission('communication.circulars.manage', SCHOOL_ONLY), async (c) => {
    const channels = await withSchoolFor(c, async ({ tx, schoolId }) => {
      const { rows } = await tx.execute<{ messaging_channels: string[] | null; is_demo: boolean }>(
        sql`SELECT messaging_channels, is_demo FROM schools WHERE id = ${schoolId}`,
      )
      return rows[0]
    })
    const on = channels?.messaging_channels ?? []
    const body: SchoolChannels = {
      whatsapp: on.includes('whatsapp'),
      sms: on.includes('sms'),
      writer: c.var.deps.circularWriter ? 'ai' : channels?.is_demo ? 'sample' : null,
      writerLanguages: c.var.deps.circularWriter?.languages ?? ['en'],
    }
    return c.json(body)
  })

  r.post(
    '/circulars/draft',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    validate('json', draftBody),
    async (c) => {
      const { circularWriter, clock } = c.var.deps
      const session = signedIn(c)
      const request = c.req.valid('json')
      const school = await withSchoolFor(c, async ({ tx, schoolId }) => {
        const { rows } = await tx.execute<{ name: string; is_demo: boolean }>(
          sql`SELECT name, is_demo FROM schools WHERE id = ${schoolId}`,
        )
        return rows[0]!
      })
      const context = { schoolName: school.name, todayISO: clock.todayIST() }
      let body: CircularDraft
      if (circularWriter) {
        if (!circularWriter.languages.includes(request.language ?? 'en')) {
          throw new AppError('validation_failed', 'The AI writer doesn’t write in that language here.')
        }
        // A school's own limit, over everyone in its office (each person's is http/costly.ts).
        await countHit(c, AI_DRAFTS_PER_SCHOOL, session.schoolId, { failClosed: false })
        // Outside any transaction: the provider can take seconds.
        body = await circularWriter.write(request, context, c.var.log)
      } else if (school.is_demo) body = sampleCircularDraft(request, context)
      else throw new AppError('service_unavailable', 'Writing with AI isn’t switched on for this school.')
      return c.json(body)
    },
  )

  r.post(
    '/circulars/attachments',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', attachmentRequest),
    async (c) => {
      const input = c.req.valid('json')
      const { clock, files } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const ticket = await requestAttachmentUpload(scope.schoolId, input, { clock, files })
        await completeIdempotentIn(c, scope.tx, 201, ticket)
        return ticket
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/circulars',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', createCircularBody),
    async (c) => {
      const input = c.req.valid('json')
      const author = await authorOf(c)
      const { body, next } = await withSchoolFor(c, async (scope) => {
        const created = await createCircular(scope, writeDeps(c), input, author)
        const row = created.row
        await audit(
          scope,
          auditContextOf(c),
          row.status === 'scheduled' ? 'circular.scheduled' : 'circular.sent',
          { type: 'circular', id: row.id },
          null,
          {
            ...auditCircular(row),
            recipients: created.recipients,
            ...(row.scheduled_for ? { scheduledFor: new Date(row.scheduled_for).toISOString() } : {}),
            ...(row.attachment_name ? { attachment: row.attachment_name } : {}),
            ...(row.template_key ? { template: row.template_key } : {}),
          },
        )
        const circular = (await getCircular(scope, row.id, c.var.deps.clock.now()))!
        await completeIdempotentIn(c, scope.tx, 201, circular)
        return { body: circular, next: created.next }
      })
      await dispatchIfInline(c, next, body.id)
      return c.json(body, 201)
    },
  )

  r.get('/circulars', permission('communication.view', SCHOOL_ONLY), validate('query', listQuery), async (c) => {
    const { limit } = c.req.valid('query')
    return c.json(await withSchoolFor(c, (scope) => listCirculars(scope, { limit, now: c.var.deps.clock.now() })))
  })

  r.get('/circulars/inbox', permission('communication.view'), validate('query', listQuery), async (c) => {
    const { limit } = c.req.valid('query')
    // The list is the caller's own (filtered by the session's person below), whatever their role's scope.
    await authorizeList(c, 'communication.view')
    const reader = await readerOf(c)
    const page: InboxPage = reader
      ? await withSchoolFor(c, (scope) => inboxOf(scope, reader, { limit }))
      : { entries: [], unread: 0 }
    return c.json(page)
  })

  r.get('/circulars/:id', permission('communication.view', SCHOOL_ONLY), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const circular = await withSchoolFor(c, (scope) => getCircular(scope, id, c.var.deps.clock.now()))
    if (!circular) throw new AppError('not_found', 'No such circular.')
    return c.json(circular)
  })

  r.get(
    '/circulars/:id/recipients',
    permission('communication.view', SCHOOL_ONLY),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      return c.json(
        await withSchoolFor(c, async (scope) => {
          if (!(await getCircularRow(scope, id))) throw new AppError('not_found', 'No such circular.')
          return listRecipients(scope, id)
        }),
      )
    },
  )

  r.post(
    '/circulars/:id/send-now',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const { body, next } = await withSchoolFor(c, async (scope) => {
        const sent = await sendScheduledNow(scope, writeDeps(c), id)
        await audit(
          scope,
          auditContextOf(c),
          'circular.sent_now',
          { type: 'circular', id },
          { status: 'scheduled' },
          { status: 'sent', ...auditCircular(sent.row), recipients: sent.recipients },
        )
        const circular = (await getCircular(scope, id, c.var.deps.clock.now()))!
        await completeIdempotentIn(c, scope.tx, 200, circular)
        return { body: circular, next: sent.next }
      })
      await dispatchIfInline(c, next, id)
      return c.json(body)
    },
  )

  r.post(
    '/circulars/:id/cancel',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const body = await withSchoolFor(c, async (scope) => {
        const row = await cancelScheduled(scope, id)
        await audit(
          scope,
          auditContextOf(c),
          'circular.cancelled',
          { type: 'circular', id },
          { status: 'scheduled' },
          { status: 'cancelled', ...auditCircular(row) },
        )
        const result = { id, status: 'cancelled' as const }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.post(
    '/circulars/:id/resend',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const { recipientKey } = c.var.deps.messaging
      const { body, batchId, queued } = await withSchoolFor(c, async (scope) => {
        const row = await getCircularRow(scope, id, true)
        if (!row) throw new AppError('not_found', 'No such circular.')
        if (row.status !== 'sent') throw new AppError('conflict', 'Only a sent circular can be resent.')
        // Not while messages are still on their way (they'd count as failed and be texted twice).
        if (!isSettled(row, c.var.deps.clock.now()))
          throw new AppError('conflict', 'It is still being sent. Try again in a minute.')
        if (row.batch_ids.length >= MAX_SENDS)
          throw new AppError('conflict', 'It has been resent as often as it can be.')
        const failed = await failedRecipients(scope, id, c.var.deps.clock.now())
        if (!failed.some((f) => f.phone))
          throw new AppError('conflict', 'Nobody is waiting for it with a number to text.')
        const resent = await resendCircular(scope, { clock: c.var.deps.clock, recipientKey }, id, failed)
        let queued = true
        try {
          await c.var.deps.jobs.enqueue(scope, 'circular-resend', { circularId: id, batchId: resent.batchId })
        } catch (error) {
          if (!(error instanceof JobQueueNotRunningError)) throw error
          queued = false
        }
        await audit(scope, auditContextOf(c), 'circular.resent', { type: 'circular', id }, null, {
          ...auditCircular(row),
          resent: resent.resent,
          channel: 'sms',
        })
        const result = { id, resent: resent.resent, unreachable: resent.unreachable }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return { body: result, batchId: resent.batchId, queued }
      })
      if (!queued) {
        try {
          await dispatchResend(circularDeps(c), signedIn(c).schoolId, id, batchId)
        } catch (error) {
          c.var.log.error({ err: error, circularId: id }, 'circular resend dispatch failed')
          // Nothing will retry it: settle it, so a later resend may try again.
          await settleResend(circularDeps(c), signedIn(c).schoolId, id, batchId).catch(() => undefined)
        }
      }
      return c.json(body)
    },
  )

  r.post('/circulars/:id/read', permission('communication.view'), idempotent(), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    // The caller's own copy only (the query filters by the session's person).
    await authorizeList(c, 'communication.view')
    const reader = await readerOf(c)
    const session = signedIn(c)
    const body = await withSchoolFor(c, async (scope) => {
      const result = reader ? await markCircularRead(scope, reader, session.userId, id, c.var.deps.clock.now()) : null
      if (!result) throw new AppError('not_found', 'No such circular.')
      await completeIdempotentIn(c, scope.tx, 200, result)
      return result
    })
    return c.json(body)
  })

  r.get('/circulars/:id/attachment', permission('communication.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const principal = await principalOf(c)
    await authorizeList(c, 'communication.view')
    // The console (whole-school roles) reads any circular's file; anyone else only one in their own inbox.
    const reader = principal.scope === 'school' ? null : await readerOf(c)
    const row = await withSchoolFor(c, async (scope: SchoolScope) => {
      const found = await getCircularRow(scope, id)
      const allowed =
        found && (principal.scope === 'school' || (reader !== null && (await isRecipient(scope, reader, id))))
      // One answer for "not yours" and "doesn't exist".
      if (!found || !allowed) throw new AppError('not_found', 'No such circular.')
      return found
    })
    return c.json(await attachmentLink(c.var.deps.files, row))
  })

  r.get('/templates', permission('communication.view', SCHOOL_ONLY), async (c) =>
    c.json(await withSchoolFor(c, (scope) => listTemplates(scope))),
  )

  r.put(
    '/templates/:key',
    permission('communication.templates.edit', SCHOOL_ONLY),
    idempotent(),
    validate('param', templateKey),
    validate('json', templateBody),
    async (c) => {
      const { key } = c.req.valid('param')
      const input = c.req.valid('json')
      const problem = templateProblem(input)
      if (problem) throw new AppError('bad_request', problem)
      const session = signedIn(c)
      const body = await withSchoolFor(
        c,
        async (scope) => {
          const saved = await updateTemplate(scope, key, input)
          if (!saved) throw new AppError('not_found', 'No such template.')
          await audit(
            scope,
            auditContextOf(c),
            'message_template.update',
            { type: 'message_template', key },
            { title: saved.before.title, ...saved.before.bodies },
            { title: saved.after.title, ...saved.after.bodies },
          )
          await completeIdempotentIn(c, scope.tx, 200, saved.after)
          return saved.after
        },
        // The template's RESTRICTIVE policy (migration 0018) checks the actor is the school's admin or principal.
        { userId: session.userId, role: session.activeRole },
      )
      return c.json(body)
    },
  )

  return r
}
