// Meta's WhatsApp Cloud API transport and webhook verifier (WhatsApp sign-in codes, Dec 2026). A fake MetaSend stands
// in for the Graph API: nothing here reaches Meta, and the test environment can never build the live sender.
import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { ConfigError, loadConfig } from '../config'
import { fixedClock } from '../lib/clock'
import { createLogger, type Logger } from '../lib/logger'
import { createMessaging } from '../messaging'
import {
  GRAPH_API_VERSION,
  MetaCallbackVerifier,
  MetaWhatsAppTransport,
  makeMetaSend,
  WHATSAPP_LANGUAGES_PENDING,
  type MetaSend,
} from '../messaging/meta-whatsapp'
import type { ResolvedTemplate } from '../messaging/templates'
import { DeliveryRefusedError, type Transmission } from '../messaging/transports'

const TOKEN = 'EAAG-system-user-token-secret-value'
const PHONE_NUMBER_ID = '109876543210987'

const otp = (language: 'en' | 'hi' | 'kn' | 'te'): ResolvedTemplate => ({
  id: '00000000-0000-4000-8000-000000000001',
  key: 'otp',
  language,
  text: '482913 is your ZoCampus sign-in code.',
  params: ['482913'],
  dltTemplateId: null,
  whatsappTemplateName: 'zocampus_otp',
  whatsappLanguage: language,
})

const message = (language: 'en' | 'hi' | 'kn' | 'te' = 'hi'): Transmission => ({
  channel: 'whatsapp',
  to: '+919845022187',
  purpose: 'sign_in_code',
  code: '482913',
  template: otp(language),
})

const expectedBody = (language: string) => ({
  messaging_product: 'whatsapp',
  to: '919845022187',
  type: 'template',
  template: {
    name: 'zocampus_otp',
    language: { code: language },
    components: [
      { type: 'body', parameters: [{ type: 'text', text: '482913' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '482913' }] },
    ],
  },
})

/** A fake Graph API: answers in order, recording each call. */
function fakeMeta(...answers: { status: number; json: unknown }[]) {
  const calls: { url: string; body: unknown; token: string }[] = []
  const send: MetaSend = async (url, body, token) => {
    calls.push({ url, body, token })
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)]!
    return answer
  }
  return { calls, send }
}

const ok = { status: 200, json: { messaging_product: 'whatsapp', messages: [{ id: 'wamid.HBgM123' }] } }
const graphError = (status: number, code: number) => ({
  status,
  json: { error: { message: 'Recipient +919845022187 is not a WhatsApp user', type: 'OAuthException', code } },
})

const transport = (send: MetaSend, log?: Logger) =>
  new MetaWhatsAppTransport(send, { phoneNumberId: PHONE_NUMBER_ID, accessToken: TOKEN, log })

describe('MetaWhatsAppTransport', () => {
  it('sends authentication template with code in body and button', async () => {
    const meta = fakeMeta(ok)
    const receipt = await transport(meta.send).transmit(message('hi'))
    expect(receipt).toEqual({ provider: 'meta', providerMessageId: 'wamid.HBgM123', costPaise: 0 })
    expect(meta.calls).toHaveLength(1)
    expect(meta.calls[0]!.url).toBe(`https://graph.facebook.com/${GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/messages`)
    expect(GRAPH_API_VERSION).toBe('v23.0')
    expect(meta.calls[0]!.body).toEqual(expectedBody('hi'))
    expect(meta.calls[0]!.token).toBe(TOKEN)
  })

  it('missing language falls back to en once', async () => {
    const meta = fakeMeta(graphError(404, 132001), ok)
    const receipt = await transport(meta.send).transmit(message('kn'))
    expect(receipt.providerMessageId).toBe('wamid.HBgM123')
    expect(
      meta.calls.map((c) => (c.body as { template: { language: { code: string } } }).template.language.code),
    ).toEqual(['kn', 'en'])
    expect(meta.calls[1]!.body).toEqual(expectedBody('en'))
    // English missing too: refused after the one retry, never a third request.
    const none = fakeMeta(graphError(404, 132001))
    // Refused, but not because of the number: the platform's template setup (never code_undeliverable).
    await expect(transport(none.send).transmit(message('hi'))).rejects.toMatchObject({
      name: 'DeliveryRefusedError',
      reason: 'other',
    })
    expect(none.calls).toHaveLength(2)
    // Already English: no retry.
    const en = fakeMeta(graphError(404, 132001))
    await expect(transport(en.send).transmit(message('en'))).rejects.toBeInstanceOf(DeliveryRefusedError)
    expect(en.calls).toHaveLength(1)
  })

  // TODO(owner): Meta has no Telugu zocampus_otp yet. Once the owner's Telugu template is approved, 'te' leaves
  // WHATSAPP_LANGUAGES_PENDING and this test changes to expect 'te' on the wire.
  it('a Telugu code goes out on the approved English template, in one request', async () => {
    expect(WHATSAPP_LANGUAGES_PENDING.has('te')).toBe(true)
    const meta = fakeMeta(ok)
    const receipt = await transport(meta.send).transmit(message('te'))
    expect(receipt).toEqual({ provider: 'meta', providerMessageId: 'wamid.HBgM123', costPaise: 0 })
    expect(meta.calls).toHaveLength(1)
    expect(meta.calls[0]!.body).toEqual(expectedBody('en'))
    // English refused too: no second request (it was English already).
    const none = fakeMeta(graphError(404, 132001))
    await expect(transport(none.send).transmit(message('te'))).rejects.toBeInstanceOf(DeliveryRefusedError)
    expect(none.calls).toHaveLength(1)
    // Approved languages are untouched.
    for (const lang of ['en', 'hi', 'kn'] as const) expect(WHATSAPP_LANGUAGES_PENDING.has(lang)).toBe(false)
  })

  it('not a whatsapp user is refused', async () => {
    for (const code of [131026, 131047, 131051, 133010]) {
      const meta = fakeMeta(graphError(400, code))
      const thrown = await transport(meta.send)
        .transmit(message())
        .catch((e: unknown) => e)
      expect(thrown).toBeInstanceOf(DeliveryRefusedError)
      expect((thrown as DeliveryRefusedError).reason).toBe('recipient')
      expect(meta.calls).toHaveLength(1)
      // Meta's own text quotes the number: never in the error.
      expect((thrown as Error).message).not.toContain('9845022187')
      expect((thrown as Error).message).toContain(String(code))
    }
  })

  it('429 maps to transient error, adapter sends once', async () => {
    for (const answer of [graphError(429, 130429), { status: 503, json: null }, graphError(400, 131056)]) {
      const meta = fakeMeta(answer)
      const thrown = await transport(meta.send)
        .transmit(message())
        .catch((e: unknown) => e)
      expect(thrown).toBeInstanceOf(Error)
      expect(thrown).not.toBeInstanceOf(DeliveryRefusedError)
      expect(meta.calls).toHaveLength(1)
    }
    // No answer at all (a timeout): transient, and nothing of the request in the error.
    const thrown: unknown = await transport(async () => {
      throw new Error(`fetch failed for ${TOKEN}`)
    })
      .transmit(message())
      .catch((e: unknown) => e)
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown).not.toBeInstanceOf(DeliveryRefusedError)
    expect((thrown as Error).message).not.toContain(TOKEN)
  })

  it('token error is refused and never logs the token', async () => {
    const log = createLogger({ level: 'silent', release: 'test' })
    const spies = (['error', 'warn', 'info', 'debug'] as const).map((level) => vi.spyOn(log, level))
    for (const answer of [graphError(401, 190), graphError(403, 200), graphError(400, 190)]) {
      const thrown: unknown = await transport(fakeMeta(answer).send, log)
        .transmit(message())
        .catch((e: unknown) => e)
      expect(thrown).toBeInstanceOf(DeliveryRefusedError)
      expect((thrown as DeliveryRefusedError).reason).toBe('config')
      expect((thrown as Error).message).toContain('config')
      expect((thrown as Error).message).not.toContain(TOKEN)
    }
    const calls = spies.flatMap((s) => s.mock.calls)
    expect(calls.length).toBeGreaterThan(0)
    expect(JSON.stringify(calls)).not.toContain(TOKEN)
    expect(JSON.stringify(calls)).not.toContain('9845022187')
    expect(JSON.stringify(calls)).toContain('config')
  })

  it('takes only sign-in and reset codes with an approved template', async () => {
    const meta = fakeMeta(ok)
    await expect(
      transport(meta.send).transmit({ ...message(), purpose: 'circular', code: undefined, text: 'x' }),
    ).rejects.toBeInstanceOf(DeliveryRefusedError)
    await expect(
      transport(meta.send).transmit({ ...message(), template: { ...otp('en'), whatsappTemplateName: null } }),
    ).rejects.toBeInstanceOf(DeliveryRefusedError)
    expect(meta.calls).toHaveLength(0)
    await transport(meta.send).transmit({ ...message('en'), purpose: 'reset_code' })
    expect(meta.calls).toHaveLength(1)
  })

  it('a 2xx without a readable id is still a hand-over (never sent twice)', async () => {
    const meta = fakeMeta({ status: 200, json: null })
    expect(await transport(meta.send).transmit(message())).toEqual({
      provider: 'meta',
      providerMessageId: undefined,
      costPaise: 0,
    })
  })

  it('the live sender posts JSON with the bearer token and a time limit', async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const send = makeMetaSend((async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 })
    }) as unknown as typeof fetch)
    expect(await send('https://graph.facebook.com/v23.0/1/messages', { a: 1 }, TOKEN)).toEqual({
      status: 200,
      json: { messages: [{ id: 'wamid.1' }] },
    })
    const headers = seen[0]!.init.headers as Record<string, string>
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(seen[0]!.init.body).toBe('{"a":1}')
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal)
  })
})

const prod = {
  DATABASE_URL: 'postgres://app_user:x@localhost:5432/school_os',
  NODE_ENV: 'production',
  APP_ENV: 'production',
  AUTH_SECRET: 'a-production-secret-of-at-least-32-bytes!!',
  IP_HASH_SECRET: 'an-ip-hash-secret-of-at-least-32-bytes!!!',
  TRUSTED_PROXY_HOPS: '2',
  SCHOOL_BASE_DOMAIN: 'zocampus.in',
  TRUST_FORWARDED_HOST: 'true',
  AWS_REGION: 'ap-south-1',
}
const meta = {
  WHATSAPP_PROVIDER: 'meta',
  WHATSAPP_PROVIDER_APPROVED: 'true',
  WHATSAPP_ACCESS_TOKEN: TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: PHONE_NUMBER_ID,
  WHATSAPP_CALLBACK_SECRET: 'meta-app-secret',
  WHATSAPP_VERIFY_TOKEN: 'verify-me',
}

describe('Meta configuration', () => {
  it('config: WHATSAPP_PROVIDER=meta is accepted in production when approved', () => {
    expect(loadConfig({ ...prod, ...meta }).messaging.whatsapp).toEqual({
      name: 'meta',
      accessToken: TOKEN,
      phoneNumberId: PHONE_NUMBER_ID,
      callbackSecret: 'meta-app-secret',
      verifyToken: 'verify-me',
    })
    // Not approved: nothing is wired.
    expect(loadConfig({ ...prod, ...meta, WHATSAPP_PROVIDER_APPROVED: 'false' }).messaging.whatsapp).toBeUndefined()
    // Approved but missing a credential: refused, without the token in the message.
    const problems = (() => {
      try {
        loadConfig({ ...prod, ...meta, WHATSAPP_CALLBACK_SECRET: '' })
        return ''
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError)
        return (error as Error).message
      }
    })()
    expect(problems).toContain('WHATSAPP_CALLBACK_SECRET')
    expect(problems).not.toContain(TOKEN)
    // The phone number id is digits only (it goes into the Graph API's URL path).
    for (const bad of ['12345/../x', '+919845022187', 'abc12345']) {
      expect(() => loadConfig({ ...prod, ...meta, WHATSAPP_PHONE_NUMBER_ID: bad })).toThrow(ConfigError)
    }
  })

  it('wires the meta transport and its webhook verifier in production, never the transport in a test', () => {
    const log = createLogger({ level: 'silent', release: 'test' })
    const config = loadConfig({ ...prod, ...meta })
    const db = {} as Parameters<typeof createMessaging>[3]
    const wired = createMessaging(config, log, fixedClock('2026-12-05T04:30:00Z'), db)
    expect(wired.gateway.wired('whatsapp')).toBe(true)
    expect(wired.gateway.wired('sms')).toBe(false)
    expect(wired.callbacks.get('meta')?.provider).toBe('meta')
    expect(wired.callbacks.has('log')).toBe(false)
    // Even a config that somehow says meta builds no live transport under NODE_ENV=test.
    const forced = { ...config, nodeEnv: 'test' as const }
    expect(createMessaging(forced, log, fixedClock('2026-12-05T04:30:00Z'), db).gateway.wired('whatsapp')).toBe(false)
  })
})

describe('MetaCallbackVerifier', () => {
  const verifier = new MetaCallbackVerifier({ appSecret: 'meta-app-secret', verifyToken: 'verify-me' })
  const signed = (body: string, secret = 'meta-app-secret') =>
    `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
  const request = (body: string, signature?: string) => ({
    rawBody: new TextEncoder().encode(body),
    headers: signature ? { 'x-hub-signature-256': signature } : {},
    query: {},
  })

  it('answers the subscription check only with the verify token', () => {
    const q = { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '1158201444' }
    expect(verifier.challenge(q)).toBe('1158201444')
    expect(verifier.challenge({ ...q, 'hub.verify_token': 'wrong' })).toBeNull()
    expect(verifier.challenge({ ...q, 'hub.mode': 'unsubscribe' })).toBeNull()
    expect(verifier.challenge({ ...q, 'hub.challenge': '<script>' })).toBeNull()
    const noToken = new MetaCallbackVerifier({ appSecret: 's', verifyToken: undefined })
    expect(noToken.challenge(q)).toBeNull()
  })

  it('checks X-Hub-Signature-256 over the raw body', () => {
    const body = '{"entry":[]}'
    expect(verifier.verify(request(body, signed(body)))).toBe(true)
    expect(verifier.verify(request(body, signed(body).toUpperCase().replace('SHA256', 'sha256')))).toBe(true)
    expect(verifier.verify(request(body))).toBe(false)
    expect(verifier.verify(request(body, signed(body, 'another-secret')))).toBe(false)
    expect(verifier.verify(request(`${body} `, signed(body)))).toBe(false)
    expect(verifier.verify(request(body, signed(body).replace('sha256=', 'sha1=')))).toBe(false)
  })

  it('reads statuses, skips inbound messages and statuses it does not track', () => {
    const now = new Date('2026-12-05T04:30:00Z')
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba',
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  { id: 'wamid.A', status: 'delivered', timestamp: '1764909000', recipient_id: '919845022187' },
                  { id: 'wamid.B', status: 'failed', timestamp: '1764909060', errors: [{ code: 131026 }] },
                  { id: 'wamid.C', status: 'deleted', timestamp: '1764909060' },
                  { id: 'wamid.D', status: 'sent' },
                ],
              },
            },
            { field: 'messages', value: { messages: [{ id: 'wamid.in', text: { body: 'hi' } }] } },
          ],
        },
      ],
    })
    expect(verifier.parse(body, now)).toEqual([
      { providerMessageId: 'wamid.A', status: 'delivered', at: new Date(1764909000 * 1000) },
      { providerMessageId: 'wamid.B', status: 'failed', at: new Date(1764909060 * 1000) },
      { providerMessageId: 'wamid.D', status: 'sent', at: now },
    ])
    expect(() => verifier.parse('{"nope":1}', now)).toThrow()
    // A status with no usable id names no message of ours: skipped, not a 400 that Meta would resend for days.
    expect(
      verifier.parse(
        JSON.stringify({
          entry: [{ changes: [{ value: { statuses: [{ status: 'read' }, { id: ' ', status: 'read' }] } }] }],
        }),
        now,
      ),
    ).toEqual([])
  })

  it('takes up to 500 statuses in one webhook, and refuses more', () => {
    const now = new Date('2026-12-05T04:30:00Z')
    const body = (n: number) =>
      JSON.stringify({
        entry: [
          {
            changes: [
              { value: { statuses: Array.from({ length: n }, (_, i) => ({ id: `wamid.${i}`, status: 'sent' })) } },
            ],
          },
        ],
      })
    expect(verifier.parse(body(500), now)).toHaveLength(500)
    expect(() => verifier.parse(body(501), now)).toThrow('too many statuses')
  })
})
