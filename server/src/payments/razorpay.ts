// The Razorpay adapter (Prompt 19; PRD FEE-8), written to Razorpay's documented API. NEVER called in tests or in
// development: createPayments wires it only with NODE_ENV=production (payments-config.ts), and it is used only for a
// school that saved its own keys. Its unit tests pass a stub `fetch`; nothing here opens a connection by itself.
//
//   Orders        POST /v1/orders { amount (paise), currency, receipt, notes }            → { id: "order_…" }
//   Payments      GET  /v1/payments?from=&to=&count=&skip=   (unix seconds, 100 a page)   → { items: [payment] }
//   Settlements   GET  /v1/settlements/recon/combined?year=&month=&day=&count=&skip=      → { items: [{ entity_id,
//                 type: "payment", settlement_id, settlement_utr, amount, fee, tax, settled_at }] }
//   Auth          HTTP Basic, key id : key secret
//   Webhook       X-Razorpay-Signature = hex HMAC-SHA256(raw body, webhook secret); X-Razorpay-Event-Id is the same on
//                 every retry of an event
//   Checkout      the handler gets razorpay_payment_id, razorpay_order_id and razorpay_signature =
//                 hex HMAC-SHA256(order_id + "|" + payment_id, key secret)
//
// Errors carry the HTTP status and Razorpay's own description, never the request (which holds the key).
import type { ApiCheckout } from '@shared/fee-online'
import { istDateOf } from '../lib/clock'
import {
  eventIdOf,
  eventOfBody,
  GatewayError,
  hmacHex,
  paymentOfEntity,
  sameSignature,
  type GatewayAdapter,
  type GatewayCredentials,
  type GatewayPayment,
  type GatewaySettlement,
  type NewOrder,
  type WebhookRequest,
} from './gateway'

export const RAZORPAY_API = 'https://api.razorpay.com'
const PAGE = 100
/** A window never lists more than this many pages: a school's online payments in a few days are far fewer. */
const MAX_PAGES = 200
const TIMEOUT_MS = 15_000

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export class RazorpayAdapter implements GatewayAdapter {
  readonly provider = 'razorpay' as const

  constructor(private readonly fetchImpl: Fetch) {}

  private async call(
    creds: GatewayCredentials,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    let response: Response
    try {
      response = await this.fetchImpl(`${RAZORPAY_API}${path}`, {
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64')}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      // The cause may quote the request: only that it failed leaves here.
      throw new GatewayError('Razorpay could not be reached.')
    }
    let json: unknown = null
    try {
      json = await response.json()
    } catch {
      json = null
    }
    if (!response.ok) {
      const description = isRecord(json) && isRecord(json.error) ? json.error.description : undefined
      throw new GatewayError(
        typeof description === 'string' && description.trim()
          ? `Razorpay refused the request: ${description.trim().slice(0, 160)}`
          : `Razorpay answered ${response.status}.`,
        response.status,
      )
    }
    return json
  }

  async createOrder(creds: GatewayCredentials, order: NewOrder): Promise<{ providerOrderId: string }> {
    const json = await this.call(creds, 'POST', '/v1/orders', {
      amount: order.amountPaise,
      currency: 'INR',
      receipt: order.reference.slice(0, 40),
      notes: order.notes,
    })
    const id = isRecord(json) ? json.id : undefined
    if (typeof id !== 'string' || !/^[A-Za-z0-9_]{6,40}$/.test(id)) {
      throw new GatewayError('Razorpay answered without an order id.')
    }
    // The gateway must have made the order we asked for.
    if (isRecord(json) && (json.amount !== order.amountPaise || json.currency !== 'INR')) {
      throw new GatewayError('Razorpay made an order for a different amount.')
    }
    return { providerOrderId: id }
  }

  checkout(
    creds: GatewayCredentials,
    order: { providerOrderId: string; amountPaise: number; schoolName: string; description: string },
  ): ApiCheckout {
    return {
      provider: 'razorpay',
      // Public by design: Checkout runs in the browser with it. The key secret never leaves the server.
      keyId: creds.keyId,
      providerOrderId: order.providerOrderId,
      amountPaise: order.amountPaise,
      currency: 'INR',
      name: order.schoolName,
      description: order.description,
    }
  }

  verifyWebhook(creds: GatewayCredentials, request: WebhookRequest): boolean {
    return sameSignature(hmacHex(creds.webhookSecret, request.rawBody), request.headers['x-razorpay-signature'])
  }

  parseWebhook(request: WebhookRequest) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(request.rawBody)
    return eventOfBody(text, eventIdOf(request.headers['x-razorpay-event-id'], request.rawBody))
  }

  verifyReturn(
    creds: GatewayCredentials,
    back: { providerOrderId: string; providerPaymentId: string; signature: string },
  ): boolean {
    return sameSignature(hmacHex(creds.keySecret, `${back.providerOrderId}|${back.providerPaymentId}`), back.signature)
  }

  async listPayments(creds: GatewayCredentials, window: { from: Date; to: Date }): Promise<GatewayPayment[]> {
    const from = Math.floor(window.from.getTime() / 1000)
    const to = Math.ceil(window.to.getTime() / 1000)
    const out: GatewayPayment[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const json = await this.call(creds, 'GET', `/v1/payments?from=${from}&to=${to}&count=${PAGE}&skip=${page * PAGE}`)
      const items = isRecord(json) && Array.isArray(json.items) ? json.items : null
      if (!items) throw new GatewayError('Razorpay answered without a list of payments.')
      for (const item of items) out.push(paymentOfEntity(item))
      if (items.length < PAGE) return out.sort((a, b) => a.at.getTime() - b.at.getTime())
    }
    throw new GatewayError('Razorpay listed more payments than one reconciliation reads.')
  }

  async listSettlements(creds: GatewayCredentials, window: { from: Date; to: Date }): Promise<GatewaySettlement[]> {
    const out: GatewaySettlement[] = []
    // One call per day (in India) of the window.
    const lastDay = istDateOf(window.to)
    for (let day = istDateOf(window.from); day <= lastDay; day = nextDay(day)) {
      const [year, month, date] = day.split('-').map(Number) as [number, number, number]
      for (let page = 0; page < MAX_PAGES; page++) {
        const json = await this.call(
          creds,
          'GET',
          `/v1/settlements/recon/combined?year=${year}&month=${month}&day=${date}&count=${PAGE}&skip=${page * PAGE}`,
        )
        const items = isRecord(json) && Array.isArray(json.items) ? json.items : null
        if (!items) throw new GatewayError('Razorpay answered without a list of settlements.')
        for (const item of items) {
          const row = settlementOf(item, day)
          if (row) out.push(row)
        }
        if (items.length < PAGE) break
      }
    }
    return out
  }

  async testConnection(creds: GatewayCredentials): Promise<{ ok: boolean; message: string }> {
    try {
      await this.call(creds, 'GET', '/v1/payments?count=1')
      return { ok: true, message: `Razorpay accepted the ${creds.mode} key.` }
    } catch (error) {
      if (error instanceof GatewayError) {
        return {
          ok: false,
          message: error.status === 401 ? 'Razorpay did not accept the key ID and key secret.' : error.message,
        }
      }
      return { ok: false, message: 'Razorpay could not be reached.' }
    }
  }
}

function nextDay(iso: string): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}

/** One line of the settlement report, when it is a payment's (refunds and adjustments have lines too). */
function settlementOf(item: unknown, day: string): GatewaySettlement | null {
  if (!isRecord(item) || item.type !== 'payment') return null
  const { entity_id: paymentId, settlement_id: settlementId, settlement_utr: utr, amount, fee, tax } = item
  if (typeof paymentId !== 'string' || !/^[A-Za-z0-9_]{6,30}$/.test(paymentId)) return null
  if (typeof settlementId !== 'string' || !settlementId.trim()) return null
  const whole = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)
  const settledAt = typeof item.settled_at === 'number' && item.settled_at > 0 ? item.settled_at : null
  return {
    paymentId,
    settlementId: settlementId.slice(0, 40),
    utr: typeof utr === 'string' && utr.trim() ? utr.trim().slice(0, 40) : null,
    amountPaise: whole(amount),
    feePaise: whole(fee),
    taxPaise: whole(tax),
    settledOn: settledAt === null ? day : istDateOf(new Date(settledAt * 1000)),
  }
}
