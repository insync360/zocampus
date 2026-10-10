// The payment gateway adapters and their wiring (Prompt 19), with no network and no database: the Razorpay adapter
// against a stub fetch (it is written to Razorpay's documented API and never called for real in tests or development),
// the shared event parsing, the signature checks, and which adapters each environment may wire at all.
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config'
import type { Database } from '../db/pool'
import { createPayments } from '../payments'
import {
  eventOfBody,
  GatewayError,
  hmacHex,
  paymentOfEntity,
  sameSignature,
  type GatewayCredentials,
} from '../payments/gateway'
import { toPaymentsConfig } from '../payments/payments-config'
import { RAZORPAY_API, RazorpayAdapter } from '../payments/razorpay'
import { checkoutToken, returnSignature, SimulatedGateway, simWebhookFor } from '../payments/simulated'

const creds: GatewayCredentials = {
  schoolId: '00000000-0000-7000-8000-000000000001',
  accountId: '00000000-0000-7000-8000-000000000002',
  mode: 'test',
  keyId: 'rzp_test_AbCdEfGh123456',
  webhookToken: 't'.repeat(43),
  keySecret: 'key-secret-for-tests-only',
  webhookSecret: 'webhook-secret-for-tests-only',
}

interface Call {
  url: string
  init: RequestInit
}

/** A fetch that answers from a script and records what it was asked. */
function stubFetch(answers: ((call: Call) => { status?: number; body: unknown } | Error)[]) {
  const calls: Call[] = []
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const call = { url, init }
    calls.push(call)
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)]!(call)
    if (answer instanceof Error) throw answer
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 })
  }
  return { calls, fetchImpl }
}

const payment = (over: Record<string, unknown> = {}) => ({
  id: 'pay_29QQoUBi66xm2f',
  entity: 'payment',
  order_id: 'order_9A33XWu170gUtm',
  amount: 2_000_000,
  currency: 'INR',
  status: 'captured',
  method: 'upi',
  amount_refunded: 0,
  email: 'parent@example.com',
  contact: '+919845022187',
  created_at: 1_790_000_000,
  ...over,
})

describe('the Razorpay adapter (stub fetch only)', () => {
  it('makes an order with Basic auth, paise, INR, our order id as the receipt and ids-only notes', async () => {
    const { calls, fetchImpl } = stubFetch([
      () => ({ body: { id: 'order_9A33XWu170gUtm', amount: 2_000_000, currency: 'INR', status: 'created' } }),
    ])
    const adapter = new RazorpayAdapter(fetchImpl)
    const made = await adapter.createOrder(creds, {
      reference: '019d4657-0000-7acc-99ce-775e68e7f901',
      amountPaise: 2_000_000,
      notes: { order_id: 'x' },
    })
    expect(made).toEqual({ providerOrderId: 'order_9A33XWu170gUtm' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(`${RAZORPAY_API}/v1/orders`)
    expect(calls[0]!.init.method).toBe('POST')
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers.authorization).toBe(`Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64')}`)
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      amount: 2_000_000,
      currency: 'INR',
      receipt: '019d4657-0000-7acc-99ce-775e68e7f901',
      notes: { order_id: 'x' },
    })
  })

  it('refuses an order the gateway made for a different amount, or without an id', async () => {
    const wrong = new RazorpayAdapter(
      stubFetch([() => ({ body: { id: 'order_9A33XWu170gUtm', amount: 100, currency: 'INR' } })]).fetchImpl,
    )
    await expect(wrong.createOrder(creds, { reference: 'r', amountPaise: 2_000_000, notes: {} })).rejects.toThrow(
      /different amount/,
    )
    const none = new RazorpayAdapter(stubFetch([() => ({ body: {} })]).fetchImpl)
    await expect(none.createOrder(creds, { reference: 'r', amountPaise: 100, notes: {} })).rejects.toThrow(GatewayError)
  })

  it('an error carries the gateway’s description and status, never the key or the secret', async () => {
    const refused = new RazorpayAdapter(
      stubFetch([
        () => ({
          status: 400,
          body: { error: { code: 'BAD_REQUEST_ERROR', description: 'Order amount less than minimum amount allowed' } },
        }),
      ]).fetchImpl,
    )
    const error = await refused
      .createOrder(creds, { reference: 'r', amountPaise: 100, notes: {} })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GatewayError)
    expect((error as GatewayError).message).toContain('Order amount less than minimum')
    expect((error as GatewayError).status).toBe(400)
    const down = new RazorpayAdapter(
      stubFetch([() => new Error(`connect ECONNREFUSED with Basic ${creds.keySecret}`)]).fetchImpl,
    )
    const unreachable = await down
      .createOrder(creds, { reference: 'r', amountPaise: 100, notes: {} })
      .catch((e: unknown) => e)
    expect((unreachable as Error).message).toBe('Razorpay could not be reached.')
    for (const e of [error, unreachable]) {
      expect(JSON.stringify({ m: (e as Error).message, s: (e as Error).stack })).not.toContain(creds.keySecret)
    }
  })

  it('checks a webhook’s signature over the exact bytes, and reads the event with the gateway’s event id', () => {
    const adapter = new RazorpayAdapter(stubFetch([]).fetchImpl)
    const body = JSON.stringify({
      entity: 'event',
      event: 'payment.captured',
      payload: { payment: { entity: payment() } },
    })
    const rawBody = new TextEncoder().encode(body)
    const signature = createHmac('sha256', creds.webhookSecret).update(body).digest('hex')
    const headers = { 'x-razorpay-signature': signature, 'x-razorpay-event-id': 'evt_Jx1y2z3A4b5C6d' }
    expect(adapter.verifyWebhook(creds, { rawBody, headers })).toBe(true)
    expect(
      adapter.verifyWebhook(creds, {
        rawBody,
        headers: { ...headers, 'x-razorpay-signature': signature.toUpperCase() },
      }),
    ).toBe(true)
    // One byte different, the key secret instead of the webhook secret, no header, not hex: refused.
    expect(adapter.verifyWebhook(creds, { rawBody: new TextEncoder().encode(body + ' '), headers })).toBe(false)
    expect(
      adapter.verifyWebhook(creds, { rawBody, headers: { 'x-razorpay-signature': hmacHex(creds.keySecret, body) } }),
    ).toBe(false)
    expect(adapter.verifyWebhook(creds, { rawBody, headers: {} })).toBe(false)
    expect(adapter.verifyWebhook(creds, { rawBody, headers: { 'x-razorpay-signature': 'zz' } })).toBe(false)
    const event = adapter.parseWebhook({ rawBody, headers })
    expect(event).toMatchObject({
      eventId: 'evt_Jx1y2z3A4b5C6d',
      type: 'payment.captured',
      payment: {
        id: 'pay_29QQoUBi66xm2f',
        orderId: 'order_9A33XWu170gUtm',
        amountPaise: 2_000_000,
        currency: 'INR',
        status: 'captured',
        method: 'upi',
      },
    })
    // No event id header: stored once under the hash of its bytes (a retry is the same bytes), never dropped.
    const hashed = adapter.parseWebhook({ rawBody, headers: {} })
    expect(hashed.eventId).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(adapter.parseWebhook({ rawBody, headers: { 'x-razorpay-event-id': 'bad id' } }).eventId).toBe(hashed.eventId)
    expect(hashed.payment?.id).toBe('pay_29QQoUBi66xm2f')
  })

  it('checks the checkout’s return: HMAC of "order|payment" under the key secret', () => {
    const adapter = new RazorpayAdapter(stubFetch([]).fetchImpl)
    const signature = createHmac('sha256', creds.keySecret)
      .update('order_9A33XWu170gUtm|pay_29QQoUBi66xm2f')
      .digest('hex')
    const back = { providerOrderId: 'order_9A33XWu170gUtm', providerPaymentId: 'pay_29QQoUBi66xm2f', signature }
    expect(adapter.verifyReturn(creds, back)).toBe(true)
    expect(adapter.verifyReturn(creds, { ...back, providerPaymentId: 'pay_29QQoUBi66xm2g' })).toBe(false)
    expect(
      adapter.verifyReturn(creds, {
        ...back,
        signature: hmacHex(creds.webhookSecret, 'order_9A33XWu170gUtm|pay_29QQoUBi66xm2f'),
      }),
    ).toBe(false)
  })

  it('the checkout carries the public key id and the order, never a secret', () => {
    const adapter = new RazorpayAdapter(stubFetch([]).fetchImpl)
    const checkout = adapter.checkout(creds, {
      providerOrderId: 'order_9A33XWu170gUtm',
      amountPaise: 2_000_000,
      schoolName: 'Aarambh Public School',
      description: 'School fees',
    })
    expect(checkout).toEqual({
      provider: 'razorpay',
      keyId: creds.keyId,
      providerOrderId: 'order_9A33XWu170gUtm',
      amountPaise: 2_000_000,
      currency: 'INR',
      name: 'Aarambh Public School',
      description: 'School fees',
    })
    expect(JSON.stringify(checkout)).not.toContain(creds.keySecret)
    expect(JSON.stringify(checkout)).not.toContain(creds.webhookSecret)
  })

  it('lists a window’s payments a page at a time, oldest first', async () => {
    const page = (n: number, from: number) =>
      Array.from({ length: n }, (_, i) =>
        payment({ id: `pay_${String(from + i).padStart(14, '0')}`, created_at: 1_790_000_000 - (from + i) }),
      )
    const { calls, fetchImpl } = stubFetch([
      () => ({ body: { entity: 'collection', count: 100, items: page(100, 0) } }),
      () => ({ body: { entity: 'collection', count: 3, items: page(3, 100) } }),
    ])
    const adapter = new RazorpayAdapter(fetchImpl)
    const from = new Date(1_789_000_000_000)
    const to = new Date(1_790_000_500_000)
    const listed = await adapter.listPayments(creds, { from, to })
    expect(listed).toHaveLength(103)
    expect(calls.map((c) => c.url)).toEqual([
      `${RAZORPAY_API}/v1/payments?from=1789000000&to=1790000500&count=100&skip=0`,
      `${RAZORPAY_API}/v1/payments?from=1789000000&to=1790000500&count=100&skip=100`,
    ])
    expect(listed[0]!.at.getTime()).toBeLessThan(listed[102]!.at.getTime())
    // The payer's email and phone never leave the adapter.
    expect(JSON.stringify(listed)).not.toContain('parent@example.com')
    expect(JSON.stringify(listed)).not.toContain('9845022187')
  })

  it('reads the settlement report a day at a time, payments only', async () => {
    const { calls, fetchImpl } = stubFetch([
      () => ({
        body: {
          items: [
            {
              entity_id: 'pay_29QQoUBi66xm2f',
              type: 'payment',
              settlement_id: 'setl_DGlQ1Rj8os78Ec',
              settlement_utr: '1568176960vxp0rj',
              amount: 2_000_000,
              fee: 40_000,
              tax: 7_200,
              settled_at: 1_790_050_000,
            },
            { entity_id: 'rfnd_DfjjhJC6eDvUAi', type: 'refund', settlement_id: 'setl_DGlQ1Rj8os78Ec', amount: 100 },
          ],
        },
      }),
      () => ({ body: { items: [] } }),
    ])
    const adapter = new RazorpayAdapter(fetchImpl)
    const rows = await adapter.listSettlements(creds, {
      from: new Date('2026-10-02T06:00:00Z'),
      to: new Date('2026-10-03T06:00:00Z'),
    })
    expect(calls.map((c) => c.url)).toEqual([
      `${RAZORPAY_API}/v1/settlements/recon/combined?year=2026&month=10&day=2&count=100&skip=0`,
      `${RAZORPAY_API}/v1/settlements/recon/combined?year=2026&month=10&day=3&count=100&skip=0`,
    ])
    expect(rows).toEqual([
      {
        paymentId: 'pay_29QQoUBi66xm2f',
        settlementId: 'setl_DGlQ1Rj8os78Ec',
        utr: '1568176960vxp0rj',
        amountPaise: 2_000_000,
        feePaise: 40_000,
        taxPaise: 7_200,
        settledOn: '2026-09-22',
      },
    ])
  })

  it('"test connection" never throws: a refused key and an unreachable gateway are its answers', async () => {
    const ok = new RazorpayAdapter(stubFetch([() => ({ body: { items: [] } })]).fetchImpl)
    expect(await ok.testConnection(creds)).toEqual({ ok: true, message: 'Razorpay accepted the test key.' })
    const refused = new RazorpayAdapter(
      stubFetch([() => ({ status: 401, body: { error: { description: 'Authentication failed' } } })]).fetchImpl,
    )
    expect(await refused.testConnection(creds)).toEqual({
      ok: false,
      message: 'Razorpay did not accept the key ID and key secret.',
    })
    const down = new RazorpayAdapter(stubFetch([() => new Error('boom')]).fetchImpl)
    expect(await down.testConnection(creds)).toEqual({ ok: false, message: 'Razorpay could not be reached.' })
  })
})

describe('events and signatures', () => {
  it('a payment entity must be whole paise, a known status and well-formed ids', () => {
    expect(paymentOfEntity(payment())).toMatchObject({ amountPaise: 2_000_000, refundedPaise: 0, method: 'upi' })
    expect(paymentOfEntity(payment({ method: 'Wallet!!' })).method).toBe('other')
    expect(paymentOfEntity(payment({ order_id: null })).orderId).toBeNull()
    for (const bad of [
      { amount: 20.5 },
      { amount: -1 },
      { amount: '2000000' },
      { status: 'paid' },
      { id: 'p' },
      { id: 'pay_<script>' },
      { currency: 'RUPEES' },
      { order_id: 'order id' },
    ]) {
      expect(() => paymentOfEntity(payment(bad)), JSON.stringify(bad)).toThrow()
    }
    expect(() => paymentOfEntity(null)).toThrow()
    expect(() => paymentOfEntity([payment()])).toThrow()
  })

  it('an event needs a name and the gateway’s event id; one with no payment has none', () => {
    expect(eventOfBody(JSON.stringify({ event: 'settlement.processed', payload: {} }), 'evt_1234567')).toEqual({
      eventId: 'evt_1234567',
      type: 'settlement.processed',
      payment: null,
    })
    expect(() => eventOfBody(JSON.stringify({ payload: {} }), 'evt_1234567')).toThrow()
    expect(() => eventOfBody(JSON.stringify({ event: 'payment.captured' }), undefined)).toThrow()
    expect(() => eventOfBody(JSON.stringify({ event: 'payment.captured' }), 'evt 1')).toThrow()
    expect(() => eventOfBody('not json', 'evt_1234567')).toThrow()
    expect(() =>
      eventOfBody(
        JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'x' } } } }),
        'evt_1234567',
      ),
    ).toThrow()
  })

  it('signatures compare in constant time and never throw on junk', () => {
    const expected = hmacHex('secret', 'body')
    expect(sameSignature(expected, expected)).toBe(true)
    for (const given of [undefined, '', 'abc', expected.slice(0, 63), expected + '0', expected.replace(/.$/, 'g')]) {
      expect(sameSignature(expected, given)).toBe(false)
    }
  })

  it('the simulated gateway signs as a gateway does: webhook under the webhook secret, return and page under the key secret', () => {
    const sim = new SimulatedGateway(undefined as unknown as Database)
    const simCreds = { ...creds, keyId: 'sim_0123456789abcdef01' }
    const paid = {
      id: 'pay_sim_AAAAAAAAAAAAAA',
      orderId: 'order_sim_BBBBBBBBBBBBBB',
      amountPaise: 500,
      status: 'captured' as const,
      method: 'upi',
      at: new Date('2026-10-02T04:30:00Z'),
    }
    const hook = simWebhookFor(simCreds, paid, 'evt_sim_CCCCCCCCCCCCCC')
    expect(hook.path).toBe(`/api/webhooks/payments/simulated/${simCreds.webhookToken}`)
    const request = { rawBody: new TextEncoder().encode(hook.body), headers: hook.headers }
    expect(sim.verifyWebhook(simCreds, request)).toBe(true)
    expect(sim.verifyWebhook({ ...simCreds, webhookSecret: 'another-school' }, request)).toBe(false)
    expect(sim.parseWebhook(request)).toMatchObject({
      eventId: 'evt_sim_CCCCCCCCCCCCCC',
      type: 'payment.captured',
      payment: { id: paid.id, orderId: paid.orderId, amountPaise: 500 },
    })
    expect(
      sim.verifyReturn(simCreds, {
        providerOrderId: paid.orderId,
        providerPaymentId: paid.id,
        signature: returnSignature(simCreds, paid.orderId, paid.id),
      }),
    ).toBe(true)
    expect(
      sim.verifyReturn(simCreds, {
        providerOrderId: paid.orderId,
        providerPaymentId: paid.id,
        signature: checkoutToken(simCreds, paid.orderId),
      }),
    ).toBe(false)
    const checkout = sim.checkout(simCreds, { providerOrderId: paid.orderId })
    expect(checkout.provider).toBe('simulated')
    expect(JSON.stringify(checkout)).not.toContain(simCreds.keySecret)
    expect(JSON.stringify(checkout)).not.toContain(simCreds.webhookSecret)
  })
})

describe('which gateways an environment may wire', () => {
  const production = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://app_user:x@db.example:5432/school_os',
    TRUSTED_PROXY_HOPS: '2',
    IP_HASH_SECRET: 'p'.repeat(40),
    AUTH_SECRET: 'a'.repeat(40),
    SCHOOL_BASE_DOMAIN: 'zocampus.in',
    TRUST_FORWARDED_HOST: 'true',
    APP_ORIGINS: 'https://app.zocampus.in',
    FILE_STORE: 's3',
    FILES_BUCKET: 'school-os-files',
    AWS_REGION: 'ap-south-1',
  }

  it('development and tests: the simulated gateway only; Razorpay is never wired', () => {
    for (const nodeEnv of ['development', 'test'] as const) {
      expect(toPaymentsConfig({}, nodeEnv)).toEqual({ simulated: true, razorpay: false, forceTest: false })
      const payments = createPayments(
        { nodeEnv, payments: toPaymentsConfig({}, nodeEnv) },
        undefined as unknown as Database,
      )
      expect(payments.providers).toEqual(['simulated'])
      expect(payments.isWired('razorpay')).toBe(false)
      expect(() => payments.adapterOf('razorpay')).toThrow(/isn’t available/)
    }
  })

  it('production refuses the simulated gateway: not wired, and the switch for it stops the server', () => {
    expect(toPaymentsConfig({ APP_ENV: 'production' }, 'production')).toEqual({
      simulated: false,
      razorpay: true,
      forceTest: false,
    })
    // Even asked for, production's config never says yes.
    expect(toPaymentsConfig({ APP_ENV: 'production', PAYMENT_SIMULATED_GATEWAY: 'true' }, 'production').simulated).toBe(
      false,
    )
    const config = loadConfig({ ...production, APP_ENV: 'production' })
    expect(config.payments).toEqual({ simulated: false, razorpay: true, forceTest: false })
    const payments = createPayments(config, undefined as unknown as Database, {
      fetch: (async () => new Response('{}')) as typeof fetch,
    })
    expect(payments.providers).toEqual(['razorpay'])
    expect(payments.isWired('simulated')).toBe(false)
    expect(() => payments.adapterOf('simulated')).toThrow(/isn’t available/)
    expect(() => loadConfig({ ...production, APP_ENV: 'production', PAYMENT_SIMULATED_GATEWAY: 'true' })).toThrow(
      /PAYMENT_SIMULATED_GATEWAY/,
    )
  })

  it('staging may switch the simulated gateway on (for the demo school); it is off unless asked for', () => {
    expect(loadConfig({ ...production, APP_ENV: 'staging' }).payments).toEqual({
      simulated: false,
      razorpay: true,
      forceTest: true,
    })
    expect(loadConfig({ ...production, APP_ENV: 'staging', PAYMENT_SIMULATED_GATEWAY: 'true' }).payments).toEqual({
      simulated: true,
      razorpay: true,
      forceTest: true,
    })
    // A development config handed to a production process still wires no simulated gateway by itself.
    const sneaky = createPayments(
      { nodeEnv: 'production', payments: { simulated: false, razorpay: true, forceTest: false } },
      undefined as unknown as Database,
    )
    expect(sneaky.isWired('simulated')).toBe(false)
  })
})
