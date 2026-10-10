// The simulated gateway (Prompt 19): what stands in for Razorpay in development, in tests and for the demo school,
// because no test or local run may ever call a real gateway. It behaves like one from our side of the wire:
//
//   - it makes orders (ids "order_sim_…"; our own gateway_orders row is its record of the order);
//   - it has a local pay page (the app's /sim-gateway/pay, backed by routes/sim-gateway.ts) where "Pay" or "Fail" makes
//     a payment in its own book, sim_gateway_payments;
//   - it then sends our own webhook endpoint a webhook in Razorpay's shape, signed with the account's webhook secret
//     (X-Sim-Signature = hex HMAC-SHA256(raw body, webhook secret), X-Sim-Event-Id the same on every retry), through
//     the app itself: the request goes through the real route, signature check and all;
//   - it hands the browser a signed return (hex HMAC-SHA256(order id + "|" + payment id, key secret)), as Checkout does;
//   - reconciliation can ask it what it captured and what it "settled" (the day after, less a 2% fee and 18% GST on
//     the fee, as a real gateway's report reads).
//
// It never takes money, exists in test mode only (the database refuses a live simulated account: migration 0024), and
// isn't wired in production at all (payments-config.ts).
import { randomBytes } from 'node:crypto'
import { and, asc, eq, gte, lt, lte, sql } from 'drizzle-orm'
import type { ApiCheckout } from '@shared/fee-online'
import type { Database } from '../db/pool'
import { simGatewayPayments } from '../db/payments-schema'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import {
  eventIdOf,
  eventOfBody,
  hmacHex,
  sameSignature,
  type GatewayAdapter,
  type GatewayCredentials,
  type GatewayPayment,
  type GatewaySettlement,
  type NewOrder,
  type WebhookRequest,
} from './gateway'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
/** 14 characters, as a gateway's ids read. */
export function simId(prefix: 'order_sim_' | 'pay_sim_' | 'evt_sim_'): string {
  const bytes = randomBytes(14)
  return prefix + Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('')
}

/** The pay page's permission for one order: only the browser our API handed the checkout to has it. */
export const checkoutToken = (creds: GatewayCredentials, providerOrderId: string) =>
  hmacHex(creds.keySecret, `checkout:${providerOrderId}`)

export const returnSignature = (creds: GatewayCredentials, providerOrderId: string, providerPaymentId: string) =>
  hmacHex(creds.keySecret, `${providerOrderId}|${providerPaymentId}`)

type SimRow = typeof simGatewayPayments.$inferSelect

const asPayment = (row: SimRow): GatewayPayment => ({
  id: row.providerPaymentId,
  orderId: row.providerOrderId,
  amountPaise: row.amountPaise,
  currency: 'INR',
  status: row.status,
  method: row.method,
  refundedPaise: 0,
  at: row.paidAt,
})

/** A webhook as the simulated gateway sends it: the body's exact bytes and its headers. */
export interface SimWebhook {
  path: string
  body: string
  headers: Record<string, string>
}

/** Builds and signs the webhook for a payment (Razorpay's shape: { event, payload: { payment: { entity } } }). */
export function simWebhookFor(
  creds: GatewayCredentials,
  payment: Pick<GatewayPayment, 'id' | 'orderId' | 'amountPaise' | 'status' | 'method' | 'at'>,
  eventId: string = simId('evt_sim_'),
): SimWebhook {
  const body = JSON.stringify({
    entity: 'event',
    event: payment.status === 'captured' ? 'payment.captured' : 'payment.failed',
    contains: ['payment'],
    payload: {
      payment: {
        entity: {
          id: payment.id,
          entity: 'payment',
          order_id: payment.orderId,
          amount: payment.amountPaise,
          currency: 'INR',
          status: payment.status,
          method: payment.method,
          amount_refunded: 0,
          captured: payment.status === 'captured',
          created_at: Math.floor(payment.at.getTime() / 1000),
        },
      },
    },
    created_at: Math.floor(payment.at.getTime() / 1000),
  })
  return {
    path: `/api/webhooks/payments/simulated/${creds.webhookToken}`,
    body,
    headers: {
      'content-type': 'application/json',
      'x-sim-signature': hmacHex(creds.webhookSecret, body),
      'x-sim-event-id': eventId,
    },
  }
}

export class SimulatedGateway implements GatewayAdapter {
  readonly provider = 'simulated' as const

  constructor(private readonly db: Database) {}

  async createOrder(_creds: GatewayCredentials, _order: NewOrder): Promise<{ providerOrderId: string }> {
    return { providerOrderId: simId('order_sim_') }
  }

  checkout(creds: GatewayCredentials, order: { providerOrderId: string }): ApiCheckout {
    const query = new URLSearchParams({
      order: order.providerOrderId,
      a: creds.webhookToken,
      t: checkoutToken(creds, order.providerOrderId),
    })
    return { provider: 'simulated', url: `/sim-gateway/pay?${query.toString()}` }
  }

  verifyWebhook(creds: GatewayCredentials, request: WebhookRequest): boolean {
    return sameSignature(hmacHex(creds.webhookSecret, request.rawBody), request.headers['x-sim-signature'])
  }

  parseWebhook(request: WebhookRequest) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(request.rawBody)
    return eventOfBody(text, eventIdOf(request.headers['x-sim-event-id'], request.rawBody))
  }

  verifyReturn(
    creds: GatewayCredentials,
    back: { providerOrderId: string; providerPaymentId: string; signature: string },
  ): boolean {
    return sameSignature(returnSignature(creds, back.providerOrderId, back.providerPaymentId), back.signature)
  }

  async listPayments(creds: GatewayCredentials, window: { from: Date; to: Date }): Promise<GatewayPayment[]> {
    return withSchool(this.db, creds.schoolId, async ({ tx }) => {
      const rows = await tx
        .select()
        .from(simGatewayPayments)
        .where(
          and(
            eq(simGatewayPayments.gatewayAccountId, creds.accountId),
            gte(simGatewayPayments.paidAt, window.from),
            lte(simGatewayPayments.paidAt, window.to),
          ),
        )
        .orderBy(asc(simGatewayPayments.paidAt), asc(simGatewayPayments.id))
      return rows.map(asPayment)
    })
  }

  /** Captured payments made before the window's last day are "settled" the day after they were made. */
  async listSettlements(creds: GatewayCredentials, window: { from: Date; to: Date }): Promise<GatewaySettlement[]> {
    const lastDayStart = new Date(Date.parse(`${istDateOf(window.to)}T00:00:00+05:30`))
    return withSchool(this.db, creds.schoolId, async ({ tx }) => {
      const rows = await tx
        .select()
        .from(simGatewayPayments)
        .where(
          and(
            eq(simGatewayPayments.gatewayAccountId, creds.accountId),
            eq(simGatewayPayments.status, 'captured'),
            gte(simGatewayPayments.paidAt, window.from),
            lt(simGatewayPayments.paidAt, lastDayStart),
          ),
        )
        .orderBy(asc(simGatewayPayments.paidAt), asc(simGatewayPayments.id))
      return rows.map((row): GatewaySettlement => {
        const settledOn = istDateOf(new Date(row.paidAt.getTime() + 86_400_000))
        const feePaise = Math.round(row.amountPaise * 0.02)
        return {
          paymentId: row.providerPaymentId,
          settlementId: `setl_sim_${settledOn.replaceAll('-', '')}`,
          utr: `SIMUTR${settledOn.replaceAll('-', '')}`,
          amountPaise: row.amountPaise,
          feePaise,
          taxPaise: Math.round(feePaise * 0.18),
          settledOn,
        }
      })
    })
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    return { ok: true, message: 'The simulated gateway answered. No real money moves through it.' }
  }
}

export interface SimPayInput {
  providerOrderId: string
  /** What the pay page "charges": the order's amount, unless a test wants the gateway to disagree with it. */
  amountPaise: number
  outcome: 'success' | 'failure'
  method: 'upi' | 'card' | 'netbanking'
  now: Date
}

/** The pay page's Pay or Fail: a payment in the simulated gateway's book. */
export async function simMakePayment(
  { tx, schoolId }: SchoolScope,
  creds: GatewayCredentials,
  input: SimPayInput,
): Promise<GatewayPayment> {
  const [row] = await tx
    .insert(simGatewayPayments)
    .values({
      id: uuidv7(input.now.getTime()),
      schoolId,
      gatewayAccountId: creds.accountId,
      providerOrderId: input.providerOrderId,
      providerPaymentId: simId('pay_sim_'),
      amountPaise: input.amountPaise,
      status: input.outcome === 'success' ? 'captured' : 'failed',
      method: input.method,
      paidAt: input.now,
    })
    .returning()
  return asPayment(row!)
}

/** Whether the simulated gateway already captured a payment on this order (a real gateway takes one per order). */
export async function simOrderCaptured({ tx }: SchoolScope, providerOrderId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM sim_gateway_payments
     WHERE provider_order_id = ${providerOrderId} AND status = 'captured'`)
  return (rows[0]?.n ?? 0) > 0
}
