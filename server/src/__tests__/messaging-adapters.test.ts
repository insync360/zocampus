// The channel adapters (Prompt 21) with fake providers and a fake fetch: nothing here reaches a real provider. SES's
// signed request, the SMS and WhatsApp transports over a provider interface, the log stub's callback signature, and
// the recipient hash.
import { describe, expect, it } from 'vitest'
import { messagingKeys, recipientHash } from '../messaging/mask'
import {
  LogCallbackVerifier,
  SmsTransport,
  WhatsAppTransport,
  smsSegments,
  type SmsProvider,
  type WhatsAppProvider,
} from '../messaging/providers'
import { TransmitTimeoutError, cleanReceipt, guardedRecipient, paiseOr, withTimeout } from '../messaging/outcome'
import { SesEmailTransport, renderEmail } from '../messaging/ses'
import type { ResolvedTemplate } from '../messaging/templates'
import { DeliveryRefusedError, type Transmission } from '../messaging/transports'

const NOW = new Date('2026-10-02T04:30:00Z')
const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' }

const otp: ResolvedTemplate = {
  id: '00000000-0000-4000-8000-000000000001',
  key: 'otp',
  language: 'en',
  text: '482913 is your ZoCampus sign-in code. Do not share it with anyone.',
  params: ['482913'],
  dltTemplateId: '1207160000000000001',
  whatsappTemplateName: 'zocampus_otp',
  whatsappLanguage: 'en',
}

describe('SES email', () => {
  const email: Transmission = {
    channel: 'email',
    to: 'meera@school.in',
    purpose: 'reset_code',
    code: '482913',
    schoolName: 'Aarambh',
  }
  const calls: { url: string; init: RequestInit }[] = []
  const transport = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new SesEmailTransport({
      settings: { from: 'ZoCampus <no-reply@zocampus.in>', region: 'ap-south-1', configurationSet: 'events' },
      now: () => NOW,
      credentials,
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, init })
        return new Response(JSON.stringify(body), { status, headers })
      }) as unknown as typeof fetch,
    })

  it('sends one SigV4-signed SESv2 SendEmail and returns its message id, at no cost', async () => {
    calls.length = 0
    const receipt = await transport(200, { MessageId: 'ses-123' }).transmit(email)
    expect(receipt).toEqual({ provider: 'ses', providerMessageId: 'ses-123', costPaise: 0 })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://email.ap-south-1.amazonaws.com/v2/email/outbound-emails')
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261002\/ap-south-1\/ses\/aws4_request, SignedHeaders=.*host.*, Signature=[0-9a-f]{64}$/,
    )
    expect(headers.host).toBeUndefined() // fetch sets it from the URL
    const body = JSON.parse(String(calls[0]!.init.body))
    expect(body).toMatchObject({
      FromEmailAddress: 'ZoCampus <no-reply@zocampus.in>',
      Destination: { ToAddresses: ['meera@school.in'] },
      ConfigurationSetName: 'events',
    })
    expect(body.Content.Simple.Body.Text.Data).toContain('482913')
  })

  it('refuses for good on a 4xx, retries on a 5xx or 429, and never puts the address or body in the error', async () => {
    const refused = await transport(
      400,
      { message: 'Email address is not verified: meera@school.in' },
      {
        'x-amzn-errortype': 'MessageRejected:http://internal.amazon.com/',
      },
    )
      .transmit(email)
      .catch((e: Error) => e)
    expect(refused).toBeInstanceOf(DeliveryRefusedError)
    expect((refused as Error).message).toBe('ses: 400 MessageRejected')
    for (const status of [429, 500, 503]) {
      const error = await transport(status, {})
        .transmit(email)
        .catch((e: Error) => e)
      expect(error).not.toBeInstanceOf(DeliveryRefusedError)
      expect((error as Error).message).not.toContain('meera')
    }
  })

  it('writes a plain-text email for each purpose', () => {
    expect(renderEmail(email)).toMatchObject({ subject: 'Your ZoCampus code (Aarambh)' })
    expect(renderEmail({ ...email, purpose: 'invite', code: undefined, link: 'https://x.test/i/abc' }).body).toContain(
      'https://x.test/i/abc',
    )
    expect(renderEmail({ ...email, purpose: 'test_message', text: 'Hello', title: undefined })).toEqual({
      subject: 'Aarambh',
      body: 'Hello',
    })
  })
})

describe('SMS and WhatsApp over a provider interface', () => {
  const submitted: unknown[] = []
  const sms: SmsProvider = {
    name: 'dlt-fake',
    quotePaise: (m) => 12 * smsSegments(m.text),
    submit: async (m) => {
      submitted.push(m)
      return { providerMessageId: 'sms-1' }
    },
  }
  const wa: WhatsAppProvider = {
    name: 'wa-fake',
    quotePaise: () => 11,
    submit: async (m) => {
      submitted.push(m)
      return { providerMessageId: 'wa-1', costPaise: 12 }
    },
  }
  const code = (channel: 'sms' | 'whatsapp', template?: ResolvedTemplate): Transmission => ({
    channel,
    to: '+919845022187',
    purpose: 'sign_in_code',
    code: '482913',
    template,
  })

  it('sends an SMS as its DLT template, priced per segment', async () => {
    submitted.length = 0
    const t = new SmsTransport(sms)
    expect(t.live).toBe(true)
    expect(t.quotePaise(code('sms', otp))).toBe(12)
    expect(await t.transmit(code('sms', otp))).toEqual({
      provider: 'dlt-fake',
      providerMessageId: 'sms-1',
      costPaise: 12,
    })
    expect(submitted).toEqual([{ to: '+919845022187', text: otp.text, dltTemplateId: '1207160000000000001' }])
  })

  it('sends WhatsApp as the approved template with its parameters, at the provider’s reported price', async () => {
    submitted.length = 0
    const receipt = await new WhatsAppTransport(wa).transmit(code('whatsapp', otp))
    expect(receipt).toEqual({ provider: 'wa-fake', providerMessageId: 'wa-1', costPaise: 12 })
    expect(submitted).toEqual([
      { to: '+919845022187', templateName: 'zocampus_otp', languageCode: 'en', params: ['482913'] },
    ])
  })

  it('refuses (for good) a message without a registered template, and quotes it at nothing', async () => {
    const unregistered = { ...otp, dltTemplateId: null, whatsappTemplateName: null, whatsappLanguage: null }
    for (const [t, channel] of [
      [new SmsTransport(sms), 'sms'],
      [new WhatsAppTransport(wa), 'whatsapp'],
    ] as const) {
      await expect(t.transmit(code(channel))).rejects.toBeInstanceOf(DeliveryRefusedError)
      await expect(t.transmit(code(channel, unregistered))).rejects.toBeInstanceOf(DeliveryRefusedError)
      expect(t.quotePaise(code(channel))).toBe(0)
    }
  })

  it('counts SMS segments: 160 characters, or 70 for Hindi, Kannada and Telugu', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1)
    expect(smsSegments('a'.repeat(161))).toBe(2)
    expect(smsSegments('क'.repeat(70))).toBe(1)
    expect(smsSegments('क'.repeat(71))).toBe(2)
    expect(smsSegments('తె'.repeat(35))).toBe(1)
    expect(smsSegments('తె'.repeat(36))).toBe(2)
    expect(smsSegments('')).toBe(1)
  })
})

describe('the log stub’s callback signature (a stub until a provider exists)', () => {
  const keys = messagingKeys('callback-test-secret-at-least-32-bytes!')
  const verifier = new LogCallbackVerifier(keys.logCallback)
  const body = JSON.stringify({ reports: [{ id: 'm-1', status: 'delivered', at: '2026-10-02T04:31:00Z' }] })
  const req = (signature: string | undefined, rawBody = body) => ({
    rawBody: new TextEncoder().encode(rawBody),
    headers: { 'x-stub-signature': signature },
    query: {},
  })

  it('accepts its own signature over the exact body, and nothing else', () => {
    expect(verifier.verify(req(verifier.sign(body)))).toBe(true)
    expect(verifier.verify(req(verifier.sign(body).toUpperCase().replace('SHA256=', 'sha256=')))).toBe(true)
    expect(verifier.verify(req(undefined))).toBe(false)
    expect(verifier.verify(req('sha256=00'))).toBe(false)
    expect(verifier.verify(req(verifier.sign(body), `${body} `))).toBe(false)
    expect(verifier.verify(req(new LogCallbackVerifier(Buffer.alloc(32)).sign(body)))).toBe(false)
  })

  it('reads reports, and refuses a body that isn’t one', () => {
    expect(verifier.parse(body, new Date(0))).toEqual([
      { providerMessageId: 'm-1', status: 'delivered', at: new Date('2026-10-02T04:31:00Z') },
    ])
    expect(() => verifier.parse('{"reports":[{"id":"m","status":"bounced"}]}', new Date(0))).toThrow()
    expect(() => verifier.parse('{"reports":[{"id":"","status":"read"}]}', new Date(0))).toThrow()
    expect(() => verifier.parse('nope', new Date(0))).toThrow()
  })
})

describe('the recipient hash', () => {
  const key = messagingKeys('hash-test-secret-at-least-32-bytes-long!').recipient

  it('is keyed, stable, case-insensitive for email, and never the address', () => {
    const h = recipientHash(key, '+919845022187')
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(recipientHash(key, '+919845022187')).toBe(h)
    expect(recipientHash(key, 'QA@School.in')).toBe(recipientHash(key, 'qa@school.in'))
    expect(recipientHash(messagingKeys('another-secret-that-is-32-bytes-long!!').recipient, '+919845022187')).not.toBe(
      h,
    )
  })
})

describe('the gateway’s per-message helpers', () => {
  it('times out a provider that never answers', async () => {
    const never = new Promise<never>(() => undefined)
    await expect(withTimeout(never, 20)).rejects.toBeInstanceOf(TransmitTimeoutError)
    await expect(withTimeout(Promise.resolve(7), 20)).resolves.toBe(7)
  })

  it('keeps only a receipt message_log can hold', () => {
    expect(cleanReceipt({ provider: 'fake', providerMessageId: 'm-1', costPaise: 1 })).toEqual({
      provider: 'fake',
      id: 'm-1',
    })
    expect(cleanReceipt({ provider: 'Fake', providerMessageId: 'm-1', costPaise: 1 })).toEqual({
      provider: null,
      id: null,
    })
    expect(cleanReceipt({ provider: 'fake', providerMessageId: ' ', costPaise: 1 })).toEqual({
      provider: 'fake',
      id: null,
    })
    expect(cleanReceipt({ provider: 'fake', providerMessageId: 'x'.repeat(201), costPaise: 1 }).id).toBeNull()
    expect(cleanReceipt(undefined)).toEqual({ provider: null, id: null })
  })

  it('guards the address actually used, except for push', () => {
    expect(guardedRecipient({ channel: 'sms', to: '+911', recipient: { phone: '+912' } })).toEqual({ phone: '+911' })
    expect(guardedRecipient({ channel: 'email', to: 'a@b.in', recipient: { email: 'c@d.in' } })).toEqual({
      email: 'a@b.in',
    })
    expect(guardedRecipient({ channel: 'push', to: 'sub', recipient: { phone: '+912' } })).toEqual({ phone: '+912' })
  })

  it('caps a believable cost at ₹10', () => {
    expect(paiseOr(13, 0)).toBe(13)
    expect(paiseOr(1_001, 13)).toBe(13)
    expect(paiseOr(-1, 13)).toBe(13)
    expect(paiseOr(1.5, 13)).toBe(13)
  })
})
