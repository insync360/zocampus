// /api/platform/* UAT, training sandboxes, the go-live checklist and the demo reset (Prompt 11; PLAT-3, PLAT-6, PLAT-7,
// PLAT-8, COM-5). Platform team only (permission('platform')); writes are owner-only (support gets 403) and idempotent.
//
//   POST /schools/:id/test-message                { text? } → TestMessageResult (UAT, Handover or a sandbox only)
//   GET  /schools/:id/messages                    ?status= &batch= &limit= &cursor=  → MessageLogPage
//   PUT  /schools/:id/handover/items/:item        { ticked, note? } → HandoverView
//   POST /schools/:id/training-sandbox            { sandboxId } → 201 SandboxCreated (200 on a retry)
//   POST /schools/:id/training-sandbox/reset      (the sandbox's id) → SandboxReset
//   POST /schools/:id/demo-reset                  (the demo school's id) → DemoResetResult
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { HANDOVER_ITEMS } from '@shared/handover'
import { MESSAGE_STATUSES } from '@shared/uat'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { resetDemoSchool } from '../platform/demo-reset'
import { setHandoverItem } from '../platform/handover'
import { requireOwner } from '../platform/onboarding'
import { createTrainingSandbox, resetTrainingSandbox } from '../platform/training'
import { auditTestMessage, listMessageLog, planTestMessage, sendTestMessage } from '../platform/uat'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function platformUser(c: Context<AppEnv>): string {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return id
}

const byId = z.strictObject({ id: z.uuid() })
const byItem = z.strictObject({ id: z.uuid(), item: z.enum(HANDOVER_ITEMS) })
const testMessageBody = z.strictObject({ text: z.string().max(500).optional() })
const messagesQuery = z.strictObject({
  status: z.enum(MESSAGE_STATUSES).optional(),
  batch: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
})
const itemBody = z.strictObject({ ticked: z.boolean(), note: z.string().trim().max(300).optional() })
const sandboxBody = z.strictObject({ sandboxId: z.uuid() })
const noBody = z.strictObject({})

export function platformUatRoutes() {
  const r = new Hono<AppEnv>()

  r.post(
    '/schools/:id/test-message',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', testMessageBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const user = platformUser(c)
      const now = c.var.deps.clock.now()
      const plan = await withPlatform(platformDb(c), (tx) =>
        planTestMessage(tx, { schoolId: id, platformUserId: user, text: c.req.valid('json').text ?? null }),
      )
      // Through the one gateway: in test mode only the whitelist gets it, the rest is logged as suppressed (UAT).
      const result = await sendTestMessage(c.var.deps.messaging.gateway, id, plan, now)
      await withPlatform(platformDb(c), (tx) =>
        auditTestMessage(tx, { schoolId: id, platformUserId: user, requestId: c.var.requestId, result }),
      )
      c.var.log.info(
        { school_id: id, recipients: result.recipients, delivered: result.delivered, suppressed: result.suppressed },
        'test message sent',
      )
      return c.json(result, 200)
    },
  )

  r.get(
    '/schools/:id/messages',
    permission('platform'),
    validate('param', byId),
    validate('query', messagesQuery),
    async (c) => {
      const { id } = c.req.valid('param')
      return c.json(await withPlatform(platformDb(c), (tx) => listMessageLog(tx, id, c.req.valid('query'))))
    },
  )

  r.put(
    '/schools/:id/handover/items/:item',
    permission('platform'),
    idempotent(),
    validate('param', byItem),
    validate('json', itemBody),
    async (c) => {
      const { id, item } = c.req.valid('param')
      const body = c.req.valid('json')
      const view = await withPlatform(platformDb(c), (tx) =>
        setHandoverItem(tx, {
          schoolId: id,
          item,
          ticked: body.ticked,
          note: body.note?.trim() || null,
          platformUserId: platformUser(c),
          requestId: c.var.requestId,
          now: c.var.deps.clock.now(),
        }),
      )
      return c.json(view, 200)
    },
  )

  r.post(
    '/schools/:id/training-sandbox',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', sandboxBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const result = await withPlatform(platformDb(c), (tx) =>
        createTrainingSandbox(tx, {
          parentId: id,
          sandboxId: c.req.valid('json').sandboxId,
          platformUserId: platformUser(c),
          requestId: c.var.requestId,
          now: c.var.deps.clock.now(),
        }),
      )
      c.var.deps.auth.schools.forget(result.subdomain)
      c.var.log.info({ school_id: id, sandbox_id: result.sandboxId, created: result.created }, 'training sandbox')
      return c.json(result, result.created ? 201 : 200)
    },
  )

  r.post(
    '/schools/:id/training-sandbox/reset',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', noBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const result = await withPlatform(platformDb(c), (tx) =>
        resetTrainingSandbox(tx, {
          sandboxId: id,
          platformUserId: platformUser(c),
          requestId: c.var.requestId,
          now: c.var.deps.clock.now(),
        }),
      )
      c.var.log.info({ school_id: id, loaded: result.loaded }, 'training sandbox reset')
      return c.json(result, 200)
    },
  )

  r.post(
    '/schools/:id/demo-reset',
    permission('platform'),
    idempotent({ inProgressTimeoutMs: 10 * 60_000 }),
    validate('param', byId),
    validate('json', noBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const user = platformUser(c)
      // Owner first, before anything heavy is loaded.
      await withPlatform(platformDb(c), (tx) => requireOwner(tx, user, 'reset the demo school'))
      const result = await resetDemoSchool(c.var.deps.db, platformDb(c), {
        schoolId: id,
        platformUserId: user,
        requestId: c.var.requestId,
        now: c.var.deps.clock.now(),
        secrets: c.var.deps.auth.secrets,
        ...(c.var.deps.payments.isWired('simulated') ? { simulatedGateway: { secrets: c.var.deps.auth.secrets } } : {}),
      })
      c.var.log.info({ school_id: id }, 'demo school reset')
      return c.json(result, 200)
    },
  )

  return r
}
