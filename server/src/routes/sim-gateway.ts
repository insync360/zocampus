// The simulated gateway's own "site" (Prompt 19): what its local pay page (the app's /sim-gateway/pay) calls. Mounted
// at /api/sim-gateway only where the simulated gateway is wired (development, tests, staging when switched on); in
// production it does not exist.
//
//   GET  /api/sim-gateway/order?order=&a=&t=   the order as the pay page shows it (the school and the amount)
//   POST /api/sim-gateway/pay?order=&a=&t=     { outcome: success | failure, method, webhook: send | drop }
//
// Public like a real gateway's hosted page (the parent's browser is on "the gateway's site", not ours): the permission
// is the order's checkout token (an HMAC of the order id under the simulated account's key secret), which only the
// browser our API handed the checkout to has. `a` names the account, as in its webhook URL.
//
// Pay makes a payment in the simulated gateway's book and sends our own webhook endpoint a signed webhook through the
// app itself (deps.payments.deliverSimWebhook), so the payment is recorded by exactly the path a real gateway's would
// take. "drop" captures the payment and loses the webhook: the case reconciliation exists for. The answer carries the
// signed return the browser takes back to our app, as Razorpay Checkout's handler does. No real money moves, ever.
import { Hono, type Context } from 'hono'
import { sql } from 'drizzle-orm'
import { withSchool } from '../db/school-scope'
import { permission } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { accountById, credentialsOf } from '../payments/accounts'
import { sameSignature } from '../payments/gateway'
import { orderOfProviderId } from '../payments/record'
import {
  checkoutToken,
  returnSignature,
  simMakePayment,
  simOrderCaptured,
  simWebhookFor,
} from '../payments/simulated'
import { simOrderQuery, simPayBody } from './fees-online-schemas'

const notFound = () => new AppError('not_found', 'This payment page has expired or is not valid.')

/** The school, account and order a pay-page request is for, once its token checks out. */
async function resolve(c: Context<AppEnv>, q: { order: string; a: string; t: string }) {
  const { db } = c.var.deps
  const { rows } = await db.execute<{ school_id: string; account_id: string }>(
    sql`SELECT school_id, account_id FROM gateway_webhook_account('simulated', ${q.a})`,
  )
  if (!rows[0]) throw notFound()
  return { schoolId: rows[0].school_id, accountId: rows[0].account_id }
}

export function simGatewayRoutes() {
  const r = new Hono<AppEnv>()
  const limit = rateLimit({ name: 'sim-gateway', limit: 120, windowSeconds: 60, by: 'ip' })

  r.get('/order', permission('public'), limit, validate('query', simOrderQuery), async (c) => {
    const q = c.req.valid('query')
    const { db, auth } = c.var.deps
    const target = await resolve(c, q)
    const body = await withSchool(db, target.schoolId, async (scope) => {
      const account = await accountById(scope, target.accountId)
      if (!account || account.provider !== 'simulated') throw notFound()
      const creds = credentialsOf(auth.secrets, account)
      if (!sameSignature(checkoutToken(creds, q.order), q.t)) throw notFound()
      const order = await orderOfProviderId(scope, account.id, q.order)
      if (!order) throw notFound()
      const { rows } = await scope.tx.execute<{ name: string }>(sql`SELECT name FROM schools`)
      return {
        orderId: order.id,
        providerOrderId: order.providerOrderId,
        amountPaise: order.amountPaise,
        schoolName: rows[0]!.name,
        captured: await simOrderCaptured(scope, order.providerOrderId),
      }
    })
    return c.json(body)
  })

  r.post(
    '/pay',
    permission('public'),
    limit,
    validate('query', simOrderQuery),
    validate('json', simPayBody),
    async (c) => {
      const q = c.req.valid('query')
      const input = c.req.valid('json')
      const { db, auth, clock, payments, log } = c.var.deps
      const target = await resolve(c, q)
      const now = clock.now()
      const made = await withSchool(db, target.schoolId, async (scope) => {
        const account = await accountById(scope, target.accountId)
        if (!account || account.provider !== 'simulated') throw notFound()
        const creds = credentialsOf(auth.secrets, account)
        if (!sameSignature(checkoutToken(creds, q.order), q.t)) throw notFound()
        const order = await orderOfProviderId(scope, account.id, q.order)
        if (!order) throw notFound()
        // One at a time per order, as a gateway takes one successful payment on an order.
        await scope.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('sim-gateway.order'), hashtext(${order.id}))`)
        if (await simOrderCaptured(scope, order.providerOrderId)) {
          throw new AppError('conflict', 'This order has already been paid.')
        }
        const payment = await simMakePayment(scope, creds, {
          providerOrderId: order.providerOrderId,
          amountPaise: order.amountPaise,
          outcome: input.outcome,
          method: input.method,
          now,
        })
        return {
          orderId: order.id,
          payment,
          hook: simWebhookFor(creds, payment),
          signature: returnSignature(creds, order.providerOrderId, payment.id),
        }
      })
      if (input.webhook === 'send' && payments.deliverSimWebhook) {
        const deliver = async () => {
          try {
            const answer = await payments.deliverSimWebhook!(made.hook)
            if (answer.status >= 400) log.warn({ status: answer.status }, 'simulated gateway: our webhook refused it')
          } catch (error) {
            log.warn({ err: error }, 'simulated gateway: the webhook could not be delivered')
          }
        }
        // A real gateway's webhook arrives a moment after the payment; tests get it before the page answers.
        if (payments.simWebhookDelayMs > 0) setTimeout(() => void deliver(), payments.simWebhookDelayMs).unref()
        else await deliver()
      }
      return c.json({
        orderId: made.orderId,
        providerPaymentId: made.payment.id,
        status: made.payment.status,
        // What the browser takes back to our app. Only a success is "returned", as Checkout's handler is only called then.
        signature: made.payment.status === 'captured' ? made.signature : null,
      })
    },
  )

  return r
}
