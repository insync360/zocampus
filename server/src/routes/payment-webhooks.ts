// Payment gateways' webhooks (Prompt 19; PRD FEE-8). Mounted at /api/webhooks/payments (app.ts), outside /api/v1:
//
//   POST /api/webhooks/payments/:provider/:token   a gateway's events for one school's gateway account
//
// Public by necessity (the gateway calls it, with no session and no cookie, so there is no CSRF check either), so the
// request's signature IS the permission, and the school is never taken from anything the request merely says:
//
//   1. :token names one gateway account (gateway_webhook_account(), ids only). An unknown provider or token: 404.
//   2. Inside that school's withSchool transaction the account's webhook secret is opened and the signature is checked
//      over the exact bytes received, before anything in the body is read. A bad signature: 401, nothing stored.
//   3. The event's order id is looked up among THAT account's orders (src/payments/record.ts): a body naming another
//      school's order, signed with this school's secret, finds nothing and records nothing.
//   4. The amount comes from the server's order record; the event only has to agree with it.
// A verified event is answered 200 whatever was done with it (recorded, duplicate, held, failed, ignored), so the
// gateway stops retrying; an error on our side is a 5xx and the gateway sends it again, which is safe: the payment is
// recorded once per gateway payment id, and a stored event id does nothing a second time.
//
// Rate-limited per address: generous (a gateway sends bursts for many schools from a few addresses), enough to stop a
// flood of unsigned requests each costing a lookup and an HMAC. Bodies are capped by the app's 1 MB limit.
import { Hono } from 'hono'
import { sql } from 'drizzle-orm'
import { withSchool } from '../db/school-scope'
import { permission } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { accountById, credentialsOf } from '../payments/accounts'
import type { GatewayEvent } from '../payments/gateway'
import { pushFeeNotifications, queueFeePush } from '../payments/notify'
import { applyWebhookEvent } from '../payments/record'

const PROVIDER = /^[a-z]{3,20}$/
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/

export function paymentWebhookRoutes() {
  const r = new Hono<AppEnv>()

  r.post(
    '/:provider/:token',
    permission('public'),
    rateLimit({ name: 'payments.webhook', limit: 600, windowSeconds: 60, by: 'ip' }),
    async (c) => {
      const { db, clock, payments, auth, jobs, messaging, log } = c.var.deps
      const provider = c.req.param('provider')
      const token = c.req.param('token')
      const notFound = () => new AppError('not_found', 'Not found.')
      if (!PROVIDER.test(provider) || !TOKEN.test(token) || !payments.isWired(provider)) throw notFound()
      const { rows } = await db.execute<{ school_id: string; account_id: string }>(
        sql`SELECT school_id, account_id FROM gateway_webhook_account(${provider}, ${token})`,
      )
      const target = rows[0]
      if (!target) throw notFound()
      const adapter = payments.adapterOf(provider)

      // The exact bytes: a gateway signs what it sent, not our decoding of it.
      const rawBody = new Uint8Array(await c.req.arrayBuffer())
      const headers: Record<string, string | undefined> = {}
      c.req.raw.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value
      })
      const now = clock.now()
      const result = await withSchool(db, target.school_id, async (scope) => {
        const account = await accountById(scope, target.account_id)
        if (!account || account.provider !== provider) return { refused: 'not_found' as const }
        // The secret is opened here, for this check, and goes no further.
        if (!adapter.verifyWebhook(credentialsOf(auth.secrets, account), { rawBody, headers })) {
          return { refused: 'signature' as const }
        }
        let event: GatewayEvent
        let payload: Record<string, unknown>
        try {
          event = adapter.parseWebhook({ rawBody, headers })
          payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody)) as Record<string, unknown>
        } catch (error) {
          return { refused: 'unreadable' as const, reason: error instanceof SyntaxError ? 'not JSON' : 'not an event' }
        }
        const applied = await applyWebhookEvent(scope, account, event, {
          payload,
          now,
          forceTest: payments.forceTestMode,
        })
        return {
          refused: null,
          type: event.type,
          outcome: applied.outcome,
          push: { ids: applied.notifications, how: await queueFeePush(scope, jobs.enqueue, applied.notifications) },
        }
      })
      const requestLog = c.var.log ?? log
      if (result.refused === 'not_found') throw notFound()
      if (result.refused === 'signature') {
        requestLog.warn({ provider, school_id: target.school_id }, 'payment webhook refused: bad signature')
        throw new AppError('unauthorized', 'The webhook signature is not valid.')
      }
      // Signed by the school's gateway but not an event we can read: a retry would be the same bytes, so it is
      // answered 200 and logged, never retried for a day.
      if (result.refused === 'unreadable') {
        requestLog.warn(
          { provider, school_id: target.school_id, reason: result.reason, bytes: rawBody.byteLength },
          'payment webhook ignored: signed but unreadable',
        )
        return c.json({ outcome: 'ignored' })
      }
      if (result.push.how === 'inline') {
        await pushFeeNotifications(
          { db, clock, gateway: messaging.gateway, log: requestLog },
          target.school_id,
          result.push.ids,
        )
      }
      requestLog.info(
        { provider, school_id: target.school_id, event: result.type, outcome: result.outcome },
        'payment webhook applied',
      )
      return c.json({ outcome: result.outcome })
    },
  )

  return r
}
