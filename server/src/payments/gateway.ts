// The gateway adapter interface (Prompt 19; PRD FEE-8): everything the fees code needs from a payment gateway, and
// nothing a provider-specific type leaks through. Two adapters:
//
//   razorpay.ts    written to Razorpay's documented API (orders, payments, settlements, webhook and checkout
//                  signatures). Wired only with NODE_ENV=production (payments-config.ts) and used only for a school that
//                  has saved its own keys; no test and no local run ever calls it.
//   simulated.ts   the simulated gateway: orders in our own tables, a local pay / fail page, and webhooks signed and
//                  delivered to our own endpoint. Development, tests and the demo school; refused in production.
//
// An adapter never sees the database rows of a payment and never decides what is recorded: it makes orders, checks
// signatures, turns an event's body into a GatewayEvent and answers what the gateway has captured and settled.
// src/payments/record.ts decides, from the server's own order record.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { ApiCheckout, GatewayProvider } from '@shared/fee-online'

/** A school's gateway account with its secrets opened, in memory only for the call that needs them. Never logged. */
export interface GatewayCredentials {
  schoolId: string
  accountId: string
  mode: 'test' | 'live'
  keyId: string
  /** Names the account in its webhook URL (not a secret). */
  webhookToken: string
  keySecret: string
  webhookSecret: string
}

/** A payment as the gateway reports it (a webhook's payment entity, or the gateway's API). */
export interface GatewayPayment {
  /** The gateway's payment id. */
  id: string
  /** The gateway's order id it was made on (null: not made on an order, so not ours). */
  orderId: string | null
  amountPaise: number
  currency: string
  status: 'captured' | 'failed' | 'authorized' | 'refunded' | 'created'
  /** upi, card, netbanking, wallet ... as the gateway names it. */
  method: string
  /** Handed back at the gateway so far. */
  refundedPaise: number
  /** When the gateway made it. */
  at: Date
}

export interface GatewayEvent {
  /** The gateway's own id for this delivery's event: the same on every retry. */
  eventId: string
  /** payment.captured, payment.failed, order.paid, refund.processed ... */
  type: string
  /** The payment the event is about, when it has one. */
  payment: GatewayPayment | null
}

export interface GatewaySettlement {
  paymentId: string
  settlementId: string
  utr: string | null
  amountPaise: number
  feePaise: number
  taxPaise: number
  /** YYYY-MM-DD, in India. */
  settledOn: string
}

export interface NewOrder {
  /** Our order id, as the gateway's "receipt" (so the gateway's dashboard shows which order it is). */
  reference: string
  amountPaise: number
  /** Ids only: never a name or a phone number leaves for the gateway from here. */
  notes: Record<string, string>
}

export interface WebhookRequest {
  rawBody: Uint8Array
  /** Lower-cased header names. */
  headers: Readonly<Record<string, string | undefined>>
}

export interface GatewayAdapter {
  readonly provider: GatewayProvider
  /** Makes an order at the gateway and returns its id. Throws GatewayError when the gateway refuses or is down. */
  createOrder(creds: GatewayCredentials, order: NewOrder): Promise<{ providerOrderId: string }>
  /** What the browser needs to open the checkout for an order. */
  checkout(
    creds: GatewayCredentials,
    order: { providerOrderId: string; amountPaise: number; schoolName: string; description: string },
  ): ApiCheckout
  /** Whether a webhook's signature is the account's, over the exact bytes received. */
  verifyWebhook(creds: GatewayCredentials, request: WebhookRequest): boolean
  /** A verified webhook's body as an event. Throws on a body that isn't one. */
  parseWebhook(request: WebhookRequest): GatewayEvent
  /** Whether the checkout's hand-back to the browser (order, payment, signature) was signed by the gateway. */
  verifyReturn(
    creds: GatewayCredentials,
    back: { providerOrderId: string; providerPaymentId: string; signature: string },
  ): boolean
  /** Every payment the gateway made in a window (reconciliation), oldest first. */
  listPayments(creds: GatewayCredentials, window: { from: Date; to: Date }): Promise<GatewayPayment[]>
  /** The gateway's settlements of payments in a window (reconciliation). */
  listSettlements(creds: GatewayCredentials, window: { from: Date; to: Date }): Promise<GatewaySettlement[]>
  /** "Test connection": a harmless authenticated call. Never throws: a failure is its answer. */
  testConnection(creds: GatewayCredentials): Promise<{ ok: boolean; message: string }>
}

/** The gateway refused a call or couldn't be reached. `message` is safe to show and log (never a key or a secret). */
export class GatewayError extends Error {
  override name = 'GatewayError'
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

/**
 * The id an event is stored once under: the gateway's own (the same on every retry), or, when the header is missing,
 * the hash of the exact bytes (a retry is the same bytes). A payment is never dropped for want of a header.
 */
export function eventIdOf(header: string | undefined, rawBody: Uint8Array): string {
  return typeof header === 'string' && /^[A-Za-z0-9_.:-]{6,100}$/.test(header)
    ? header
    : `sha256:${createHash('sha256').update(rawBody).digest('hex')}`
}

export const hmacHex = (secret: string, data: string | Uint8Array): string =>
  createHmac('sha256', secret).update(data).digest('hex')

/** Compares a signature with what it should be, in constant time (and never throws on a length or a non-hex value). */
export function sameSignature(expectedHex: string, given: string | undefined): boolean {
  if (typeof given !== 'string' || !/^[0-9a-f]{64}$/i.test(given)) return false
  const a = Buffer.from(expectedHex, 'hex')
  const b = Buffer.from(given.toLowerCase(), 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

const PAYMENT_STATUSES = ['captured', 'failed', 'authorized', 'refunded', 'created'] as const

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A payment entity in Razorpay's shape (the simulated gateway speaks the same): { id, order_id, amount, currency,
 * status, method, amount_refunded, created_at }. Amounts are already in paise. Throws on anything else.
 */
export function paymentOfEntity(entity: unknown): GatewayPayment {
  if (!isRecord(entity)) throw new Error('gateway payment: not an object')
  const { id, order_id: orderId, amount, currency, status, method, amount_refunded: refunded, created_at: at } = entity
  if (typeof id !== 'string' || !/^[A-Za-z0-9_]{6,30}$/.test(id)) throw new Error('gateway payment: bad id')
  if (
    orderId !== null &&
    orderId !== undefined &&
    (typeof orderId !== 'string' || !/^[A-Za-z0-9_]{6,40}$/.test(orderId))
  ) {
    throw new Error('gateway payment: bad order id')
  }
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) {
    throw new Error('gateway payment: bad amount')
  }
  if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) throw new Error('gateway payment: bad currency')
  if (typeof status !== 'string' || !(PAYMENT_STATUSES as readonly string[]).includes(status)) {
    throw new Error('gateway payment: bad status')
  }
  const seconds = typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null
  return {
    id,
    orderId: typeof orderId === 'string' ? orderId : null,
    amountPaise: amount,
    currency: currency.toUpperCase(),
    status: status as GatewayPayment['status'],
    method: typeof method === 'string' && /^[a-z_]{1,30}$/.test(method) ? method : 'other',
    refundedPaise: typeof refunded === 'number' && Number.isSafeInteger(refunded) && refunded > 0 ? refunded : 0,
    at: seconds === null ? new Date(0) : new Date(seconds * 1000),
  }
}

/**
 * A webhook body in Razorpay's shape: { event, payload: { payment: { entity } } }. `eventId` comes from the gateway's
 * header (the same on every retry of the event); a body with no payment (a settlement event, say) has payment null.
 */
export function eventOfBody(text: string, eventId: string | undefined): GatewayEvent {
  const body: unknown = JSON.parse(text)
  if (!isRecord(body) || typeof body.event !== 'string' || !/^[a-z_.]{3,60}$/.test(body.event)) {
    throw new Error('gateway event: no event name')
  }
  if (typeof eventId !== 'string' || !/^[A-Za-z0-9_.:-]{6,100}$/.test(eventId))
    throw new Error('gateway event: no event id')
  const payload = isRecord(body.payload) ? body.payload : {}
  const payment = isRecord(payload.payment) ? payload.payment.entity : undefined
  return { eventId, type: body.event, payment: payment === undefined ? null : paymentOfEntity(payment) }
}
