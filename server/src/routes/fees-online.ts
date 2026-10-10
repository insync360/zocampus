// Online fee payment (Prompt 19; PRD FEE-8). The contract is shared/fee-online.ts; the rules src/payments/*.
//
//   GET  /fees/online/config                     signed in                     whether the school takes online payments now
//   POST /fees/online/orders                     finance.pay_online (a parent,  an order at the school's gateway for an
//                                                own children)                 amount up to what is due (201)
//   GET  /fees/online/orders/:id                 finance.pay_online            the order's status (the dialog polls it)
//   POST /fees/online/orders/:id/return          finance.pay_online            the browser came back from checkout:
//                                                                              noted, never recorded as a payment
//   GET  /fees/online/reconciliation             finance.view, whole school     open mismatches and the latest runs
//   POST /fees/online/reconcile                  finance.edit, whole school     reconcile with the gateway now
//   POST /fees/online/mismatches/:id/resolve     finance.approve, whole school  post a held payment, or dismiss, with a note
//
// Nothing here records a payment from what a browser says. A payment reaches the ledger from the gateway's verified
// webhook (routes/payment-webhooks.ts), from reconciliation asking the gateway with the school's key, or when the office
// posts a held one after checking it. Every write is idempotent (Idempotency-Key) and one transaction.
import { Hono, type Context } from 'hono'
import { sql } from 'drizzle-orm'
import { rupeesOfPaise } from '@shared/fee-ledger'
import type { ApiOnlineOrderCreated } from '@shared/fee-online'
import { audit, auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { feeActor, type FeeActor } from '../fees/setup'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { accountById, credentialsOf } from '../payments/accounts'
import { GatewayError } from '../payments/gateway'
import { pushFeeNotifications, queueFeePush } from '../payments/notify'
import { noteReturn, orderOfKey, orderWithStudent, prepareOrder, readOrder, saveOrder } from '../payments/orders'
import { onlineConfig, readReconciliation, reconcileSchool, resolveMismatch } from '../payments/reconcile'
import { idParam } from './fees-schemas'
import { createOrderBody, resolveMismatchBody, returnBody } from './fees-online-schemas'
import { readSchool } from './students'

const NO_ORDER = () => new AppError('not_found', 'No such order.')

/** Someone else's child is "not found", with no hint that the student or the order exists. */
async function ownChild(c: Context<AppEnv>, studentId: string | null, notFound: () => AppError) {
  return authorize(c, 'finance.pay_online', { studentId }).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'forbidden') throw notFound()
    throw error
  })
}

async function actorFor(c: Context<AppEnv>): Promise<(scope: SchoolScope) => Promise<FeeActor>> {
  const ctx = auditContextOf(c)
  const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
  return (scope) => feeActor(scope, ctx.actorId, accountName)
}

export function feeOnlineRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/fees/online/config', permission('signed_in'), async (c) => {
    return c.json(await readSchool(c, (scope) => onlineConfig(scope, { forceTest: c.var.deps.payments.forceTestMode })))
  })

  r.post(
    '/fees/online/orders',
    permission('finance.pay_online'),
    // A person starts a handful of payments, not hundreds: each one is an order at the school's gateway.
    rateLimit({ name: 'fees.online.order', limit: 20, windowSeconds: 600, by: 'user' }),
    idempotent(),
    validate('json', createOrderBody),
    async (c) => {
      const input = c.req.valid('json')
      const { db, clock, payments, auth } = c.var.deps
      const session = c.var.session!
      await ownChild(c, input.studentId, () => new AppError('not_found', 'This student has no fee account this year.'))
      const key = c.req.header('idempotency-key')?.toLowerCase() ?? null
      const now = clock.now()
      const phone = (await findUserById(db, session.userId))?.phone ?? null

      // A retry whose first attempt made the order (after the key store forgot the key): the same order again.
      const earlier = key
        ? await readSchool(c, async (scope) => {
            const order = await orderOfKey(scope, key)
            if (!order) return null
            const found = await orderWithStudent(scope, order.id)
            if (found?.studentId !== input.studentId || order.amountPaise !== input.amountPaise) {
              throw new AppError(
                'idempotency_key_reused',
                'This Idempotency-Key was already used for a different order.',
              )
            }
            const gateway = await accountById(scope, order.gatewayAccountId)
            const { rows } = await scope.tx.execute<{ name: string }>(sql`SELECT name FROM schools`)
            return {
              order,
              gateway: gateway!,
              api: (await readOrder(scope, order.id, now))!,
              schoolName: rows[0]!.name,
            }
          })
        : null
      if (earlier) {
        const adapter = payments.adapterOf(earlier.gateway.provider)
        const body: ApiOnlineOrderCreated = {
          order: earlier.api,
          checkout: adapter.checkout(credentialsOf(auth.secrets, earlier.gateway), {
            providerOrderId: earlier.order.providerOrderId,
            amountPaise: earlier.order.amountPaise,
            schoolName: earlier.schoolName,
            description: 'School fees',
          }),
        }
        return c.json(body, 201)
      }

      const prepared = await readSchool(c, (scope) =>
        prepareOrder(scope, {
          studentId: input.studentId,
          amountPaise: input.amountPaise,
          payerPhone: phone,
          today: clock.todayIST(),
          now,
          forceTest: payments.forceTestMode,
        }),
      )
      // The gateway is called with no transaction open, and the secrets opened only for this.
      const adapter = payments.adapterOf(prepared.gateway.provider)
      const creds = credentialsOf(auth.secrets, prepared.gateway)
      let providerOrderId: string
      try {
        // Ids only go to the gateway: never a name or a phone number.
        ;({ providerOrderId } = await adapter.createOrder(creds, {
          reference: prepared.id,
          amountPaise: prepared.amountPaise,
          notes: { order_id: prepared.id },
        }))
      } catch (error) {
        if (error instanceof GatewayError) {
          c.var.log.warn(
            { provider: adapter.provider, reason: error.message },
            'online payment: the gateway refused an order',
          )
          throw new AppError(
            'service_unavailable',
            'The payment gateway isn’t answering. Please try again in a minute.',
          )
        }
        throw error
      }
      const body = await withSchoolFor(c, async (scope) => {
        const order = await saveOrder(scope, prepared, {
          providerOrderId,
          createdBy: session.userId,
          idempotencyKey: key,
          now,
          forceTest: payments.forceTestMode,
        })
        const created: ApiOnlineOrderCreated = {
          order,
          checkout: adapter.checkout(creds, {
            providerOrderId,
            amountPaise: prepared.amountPaise,
            schoolName: prepared.schoolName,
            // Shown on the gateway's checkout, so it goes to the gateway: no name.
            description: 'School fees',
          }),
        }
        await completeIdempotentIn(c, scope.tx, 201, created)
        return created
      })
      return c.json(body, 201)
    },
  )

  r.get('/fees/online/orders/:id', permission('finance.pay_online'), validate('param', idParam), async (c) => {
    const { id } = c.req.valid('param')
    const now = c.var.deps.clock.now()
    const order = await readSchool(c, async (scope) => {
      const found = await orderWithStudent(scope, id)
      await ownChild(c, found?.studentId ?? null, NO_ORDER)
      return found ? readOrder(scope, id, now) : null
    })
    if (!order) throw NO_ORDER()
    return c.json(order)
  })

  r.post(
    '/fees/online/orders/:id/return',
    permission('finance.pay_online'),
    rateLimit({ name: 'fees.online.return', limit: 60, windowSeconds: 600, by: 'user' }),
    validate('param', idParam),
    validate('json', returnBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const back = c.req.valid('json')
      const { clock, payments, auth } = c.var.deps
      const now = clock.now()
      const order = await withSchoolFor(c, async (scope) => {
        const found = await orderWithStudent(scope, id)
        await ownChild(c, found?.studentId ?? null, NO_ORDER)
        if (!found) throw NO_ORDER()
        const gateway = await accountById(scope, found.order.gatewayAccountId)
        if (!gateway) throw NO_ORDER()
        const signed = payments.adapterOf(gateway.provider).verifyReturn(credentialsOf(auth.secrets, gateway), {
          providerOrderId: found.order.providerOrderId,
          providerPaymentId: back.providerPaymentId,
          signature: back.signature,
        })
        // An unsigned "success" is nothing at all; a signed one is only that the parent came back. Either way the
        // order's status is whatever the gateway has confirmed.
        if (signed) await noteReturn(scope, found.order, back.providerPaymentId, now)
        else c.var.log.warn({ order_id: id }, 'online payment: a checkout return with a bad signature was ignored')
        return (await readOrder(scope, id, now))!
      })
      return c.json(order)
    },
  )

  r.get('/fees/online/reconciliation', permission('finance.view', { scope: 'school-only' }), async (c) => {
    return c.json(
      await readSchool(c, (scope) => readReconciliation(scope, { forceTest: c.var.deps.payments.forceTestMode })),
    )
  })

  r.post(
    '/fees/online/reconcile',
    permission('finance.edit', { scope: 'school-only' }),
    // Each run calls the school's gateway.
    rateLimit({ name: 'fees.online.reconcile', limit: 6, windowSeconds: 300, by: 'user' }),
    idempotent(),
    async (c) => {
      const { db, clock, log, payments, auth, messaging, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const session = c.var.session!
      const actorOf = await actorFor(c)
      const actor = await readSchool(c, (scope) => actorOf(scope))
      const run = await reconcileSchool(
        {
          db,
          clock,
          log: c.var.log ?? log,
          payments,
          secrets: auth.secrets,
          gateway: messaging.gateway,
          enqueue: jobs.enqueue,
        },
        session.schoolId,
        { triggeredBy: 'manual', actor: { userId: actor.userId, name: actor.name } },
      )
      if (!run)
        throw new AppError(
          'conflict',
          'The school has no payment gateway switched on, so there is nothing to reconcile.',
        )
      await withSchoolFor(c, async (scope) => {
        await audit(scope, ctx, 'gateway.reconcile', { type: 'gateway_reconciliation_run', id: run.id }, null, {
          status: run.status,
          gatewayPayments: run.gatewayPayments,
          recovered: run.recovered,
          held: run.held,
          mismatches: run.mismatches,
          settled: run.settled,
          ...(run.error ? { error: run.error } : {}),
        })
        await completeIdempotentIn(c, scope.tx, 200, run)
      })
      return c.json(run)
    },
  )

  r.post(
    '/fees/online/mismatches/:id/resolve',
    permission('finance.approve', { scope: 'school-only' }),
    idempotent(),
    validate('param', idParam),
    validate('json', resolveMismatchBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { db, clock, log, messaging, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const session = c.var.session!
      const actorOf = await actorFor(c)
      const { body, push } = await withSchoolFor(c, async (scope) => {
        const result = await resolveMismatch(scope, {
          mismatchId: id,
          action: input.action,
          note: input.note,
          actor: await actorOf(scope),
          now: clock.now(),
          forceTest: c.var.deps.payments.forceTestMode,
        })
        await audit(
          scope,
          ctx,
          input.action === 'post' ? 'gateway_mismatch.post' : 'gateway_mismatch.dismiss',
          { type: 'gateway_mismatch', id, key: result.mismatch.providerPaymentId },
          { kind: result.mismatch.kind, resolved: false },
          {
            kind: result.mismatch.kind,
            resolved: true,
            note: input.note,
            ...(result.receipt
              ? { receiptNo: result.receipt.receiptNo, amount: rupeesOfPaise(result.receipt.amountPaise) }
              : {}),
          },
        )
        const body = { mismatch: result.mismatch, receipt: result.receipt }
        await completeIdempotentIn(c, scope.tx, 200, body)
        return {
          body,
          push: { ids: result.notifications, how: await queueFeePush(scope, jobs.enqueue, result.notifications) },
        }
      })
      if (push.how === 'inline') {
        await pushFeeNotifications(
          { db, clock, gateway: messaging.gateway, log: c.var.log ?? log },
          session.schoolId,
          push.ids,
        )
      }
      return c.json(body)
    },
  )

  return r
}
