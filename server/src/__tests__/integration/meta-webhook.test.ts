// Meta's WhatsApp webhook end to end against Postgres (WhatsApp sign-in codes, Dec 2026): the subscription check, the
// X-Hub-Signature-256 check, and delivery reports moving a code's message_log row forward. A sign-in code is "sent"
// through the real gateway and the meta transport over a fake Graph API (nothing reaches Meta), so the row carries a
// wamid exactly as production would.
import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { GatewayOtpSender } from '../../auth/otp-sender'
import { MessageGateway } from '../../messaging/gateway'
import { messagingKeys } from '../../messaging/mask'
import { MetaCallbackVerifier, MetaWhatsAppTransport, type MetaSend } from '../../messaging/meta-whatsapp'
import type { CallbackVerifier } from '../../messaging/providers'
import type { Transport } from '../../messaging/transports'
import { createAuthHarness, type Harness } from './auth-harness'

let h: Harness
const APP_SECRET = 'meta-app-secret-for-tests'
const VERIFY_TOKEN = 'meta-verify-token-for-tests'
const PATH = '/api/webhooks/messaging/meta'

beforeAll(async () => {
  h = await createAuthHarness()
  // As production wires it when WHATSAPP_PROVIDER=meta (messaging/index.ts); tests never configure a real provider.
  ;(h.runtime.deps.messaging.callbacks as Map<string, CallbackVerifier>).set(
    'meta',
    new MetaCallbackVerifier({ appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN }),
  )
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

beforeEach(async () => {
  await h.db.pool.query('DELETE FROM message_log')
})

const stub: Transport = { transmit: async () => ({ provider: 'log', costPaise: 0 }) }

/** Sends a sign-in code to school A's parent over the meta transport; Meta "answers" with this wamid. */
async function sendCode(wamid: string): Promise<void> {
  const send: MetaSend = async () => ({ status: 200, json: { messages: [{ id: wamid }] } })
  const gateway = new MessageGateway({
    db: h.appDb,
    transport: stub,
    channelTransports: {
      whatsapp: new MetaWhatsAppTransport(send, { phoneNumberId: '109876543210987', accessToken: 'token' }),
    },
    log: h.runtime.deps.log,
    now: () => h.runtime.clock.now(),
    recipientKey: messagingKeys('meta-webhook-test-secret-at-least-32-bytes').recipient,
  })
  const outcome = await new GatewayOtpSender(gateway).deliver({
    channel: 'sms',
    to: h.phoneA,
    purpose: 'sign_in_code',
    code: '482913',
    schoolIds: [h.a.id],
  })
  expect(outcome).toBe('sent')
}

async function row(wamid: string): Promise<{ channel: string; status: string; delivery_status: string | null }> {
  const { rows } = await h.db.pool.query(
    `SELECT channel, status, delivery_status FROM message_log WHERE provider = 'meta' AND provider_message_id = $1`,
    [wamid],
  )
  expect(rows).toHaveLength(1)
  return rows[0]
}

const statusBody = (wamid: string, status: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '102290129340398',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '918978982847', phone_number_id: '109876543210987' },
              statuses: [{ id: wamid, status, timestamp: '1764909000', recipient_id: '919845022187', ...extra }],
            },
          },
        ],
      },
    ],
  })

const sign = (body: string, secret = APP_SECRET) =>
  `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`

const post = (body: string, signature?: string) =>
  h.app.request(PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(signature ? { 'x-hub-signature-256': signature } : {}) },
    body,
  })

describe('the subscription check', () => {
  const challenge = (token: string) =>
    h.app.request(`${PATH}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(token)}&hub.challenge=1158201444`)

  it('challenge answered with correct verify token', async () => {
    const res = await challenge(VERIFY_TOKEN)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('1158201444')
  })

  it('challenge refused with wrong token', async () => {
    const res = await challenge('not-the-token')
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('1158201444')
  })
})

describe('delivery reports', () => {
  it('unsigned post is 401 and records nothing', async () => {
    const wamid = `wamid.${randomUUID()}`
    await sendCode(wamid)
    const body = statusBody(wamid, 'delivered')
    expect((await post(body)).status).toBe(401)
    expect((await post(body, sign(body, 'another-app-secret'))).status).toBe(401)
    expect((await post(body, sign(statusBody(wamid, 'read')))).status).toBe(401) // tampered
    expect((await row(wamid)).delivery_status).toBeNull()
  })

  it('signed delivered status updates the log', async () => {
    const wamid = `wamid.${randomUUID()}`
    await sendCode(wamid)
    expect(await row(wamid)).toEqual({ channel: 'whatsapp', status: 'delivered', delivery_status: null })
    const body = statusBody(wamid, 'delivered')
    const res = await post(body, sign(body))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ updated: 1, unchanged: 0, unknown: 0 })
    expect((await row(wamid)).delivery_status).toBe('delivered')
  })

  it('webhook failed status marks the log failed', async () => {
    // Meta took the code (200, so sign-in said "sent") and later reports it undeliverable (131026).
    const wamid = `wamid.${randomUUID()}`
    await sendCode(wamid)
    const sent = statusBody(wamid, 'sent')
    await post(sent, sign(sent))
    const body = statusBody(wamid, 'failed', {
      errors: [{ code: 131026, title: 'Message undeliverable', message: 'Message undeliverable' }],
    })
    expect(await (await post(body, sign(body))).json()).toEqual({ updated: 1, unchanged: 0, unknown: 0 })
    expect((await row(wamid)).delivery_status).toBe('failed')
  })

  it('duplicate status ignored', async () => {
    const wamid = `wamid.${randomUUID()}`
    await sendCode(wamid)
    const body = statusBody(wamid, 'delivered')
    expect(await (await post(body, sign(body))).json()).toEqual({ updated: 1, unchanged: 0, unknown: 0 })
    const { rows: before } = await h.db.pool.query(
      `SELECT delivery_updated_at FROM message_log WHERE provider_message_id = $1`,
      [wamid],
    )
    expect(await (await post(body, sign(body))).json()).toEqual({ updated: 0, unchanged: 1, unknown: 0 })
    const { rows: after } = await h.db.pool.query(
      `SELECT delivery_updated_at FROM message_log WHERE provider_message_id = $1`,
      [wamid],
    )
    expect(after).toEqual(before)
    expect((await row(wamid)).delivery_status).toBe('delivered')
  })

  it('unknown message id is ignored', async () => {
    const body = statusBody(`wamid.${randomUUID()}`, 'delivered')
    const res = await post(body, sign(body))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ updated: 0, unchanged: 0, unknown: 1 })
    const { rows } = await h.db.pool.query(
      `SELECT count(*)::int AS n FROM message_log WHERE delivery_status IS NOT NULL`,
    )
    expect(rows[0].n).toBe(0)
  })

  it('an inbound message on the same webhook is answered 200 and changes nothing', async () => {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: 'wamid.in', type: 'text' }] } }] }],
    })
    const res = await post(body, sign(body))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ updated: 0, unchanged: 0, unknown: 0 })
  })
})
