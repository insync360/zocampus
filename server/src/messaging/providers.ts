// SMS and WhatsApp provider adapters (Prompt 21; PRD COM-3, AUTH-1). No provider is chosen, approved or signed up for
// yet, so this file holds the interfaces a provider must implement and the transports that put one behind the gateway,
// but NO vendor implementation: SMS and WhatsApp go to the logging stub (transports.ts LogTransport) until the owner
// approves a provider, an adapter for it is written here (and listed in messaging-config.ts BUILT_*_PROVIDERS), and
// its Parameter Store values are set (docs/backend/messaging.md, "Wiring a provider").
//
// Only the gateway reaches these transports (messaging-boundary.test.ts: this file may implement a Transport and is the
// only place, with transports.ts and ses.ts, allowed to call a messaging vendor).
//
// Delivery callbacks: each provider posts status reports to POST /api/webhooks/messaging/<provider>
// (routes/messaging-callbacks.ts). A provider's CallbackVerifier checks the request's signature over the raw body
// before anything is read, then parses it into DeliveryReports; record_message_delivery (migration 0016) applies each.
// The only verifier wired today is the log stub's, outside production, so the endpoint can be exercised locally.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { isDeliveryStatus, type DeliveryStatus } from '@shared/messaging'
import { DeliveryRefusedError, type TransmitReceipt, type Transmission, type Transport } from './transports'

// ── What a provider implements ──────────────────────────────────────────────────────────────────────────────────────

/** One DLT-registered SMS. The text must match the registered template exactly once its variables are filled. */
export interface SmsMessage {
  /** E.164 (+91...). */
  to: string
  text: string
  dltTemplateId: string
}

/** One WhatsApp template message (business-initiated messages must use an approved template). */
export interface WhatsAppMessage {
  to: string
  templateName: string
  languageCode: string
  /** The body's variables, in order. */
  params: string[]
}

export interface ProviderReceipt {
  providerMessageId: string
  /** The provider's price for this message in whole paise, when it reports one; else the quote is used. */
  costPaise?: number
}

/**
 * An SMS provider (a DLT-registered Indian gateway). submit() throws DeliveryRefusedError when the provider refuses the
 * message for good (bad number, template mismatch, DND), anything else for a transient failure. Errors must never
 * carry the message text (it can hold a sign-in code) or the full number.
 */
export interface SmsProvider {
  readonly name: string
  /** The price of one message in whole paise (per 160-character segment for SMS), before sending. */
  quotePaise(message: SmsMessage): number
  submit(message: SmsMessage): Promise<ProviderReceipt>
}

/** A WhatsApp provider (Meta Cloud API or a BSP). As SmsProvider. */
export interface WhatsAppProvider {
  readonly name: string
  quotePaise(message: WhatsAppMessage): number
  submit(message: WhatsAppMessage): Promise<ProviderReceipt>
}

/** One status report from a provider's callback. */
export interface DeliveryReport {
  providerMessageId: string
  status: DeliveryStatus
  at: Date
}

/** A request as the callback route hands it over: the raw body (signatures cover the exact bytes) and the headers. */
export interface CallbackRequest {
  /** The body's exact bytes, as the provider signed them (decoded only after the signature holds). */
  rawBody: Uint8Array
  /** Lowercase header names. */
  headers: Record<string, string | undefined>
  query: Record<string, string | undefined>
}

export interface CallbackVerifier {
  /** The provider name, as message_log.provider records it. */
  readonly provider: string
  /** True only for a request the provider really signed. Checked before the body is parsed. */
  verify(request: CallbackRequest): boolean
  /** The reports in a verified body; throws on a body it can't read. */
  parse(rawBody: string, now: Date): DeliveryReport[]
  /** Webhook subscription check (Meta's GET hub.challenge), when the provider has one: the answer, or null to refuse. */
  challenge?(query: Record<string, string | undefined>): string | null
}

// ── The transports that put a provider behind the gateway ───────────────────────────────────────────────────────────

const SMS_SEGMENT_CHARS = 160
const SMS_UNICODE_SEGMENT_CHARS = 70

/** How many SMS segments a text takes (GSM-7 160 per part; anything else, e.g. Hindi, Kannada or Telugu, 70). */
export function smsSegments(text: string): number {
  const unicode = [...text].some((ch) => ch.codePointAt(0)! > 0x7f)
  const per = unicode ? SMS_UNICODE_SEGMENT_CHARS : SMS_SEGMENT_CHARS
  return Math.max(1, Math.ceil([...text].length / per))
}

function smsOf(message: Transmission): SmsMessage {
  const template = message.template
  if (message.channel !== 'sms') throw new Error('sms: not an SMS')
  // India: an SMS without a registered DLT template is blocked by the operators. Refused here, for good.
  if (!template?.dltTemplateId) throw new DeliveryRefusedError('sms: no DLT-registered template for this message')
  return { to: message.to, text: template.text, dltTemplateId: template.dltTemplateId }
}

function whatsappOf(message: Transmission): WhatsAppMessage {
  const template = message.template
  if (message.channel !== 'whatsapp') throw new Error('whatsapp: not a WhatsApp message')
  if (!template?.whatsappTemplateName || !template.whatsappLanguage) {
    throw new DeliveryRefusedError('whatsapp: no approved WhatsApp template for this message')
  }
  return {
    to: message.to,
    templateName: template.whatsappTemplateName,
    languageCode: template.whatsappLanguage,
    params: template.params,
  }
}

/** Safe for the cap's estimate: a message that can't go (no template) costs nothing, since it will be refused. */
function quoteOrZero(quote: () => number): number {
  try {
    const paise = quote()
    return Number.isSafeInteger(paise) && paise >= 0 ? paise : 0
  } catch {
    return 0
  }
}

const PROVIDER_NAME = /^[a-z0-9-]{2,30}$/

function checkName(name: string): void {
  if (!PROVIDER_NAME.test(name)) throw new Error('messaging provider: its name must be lowercase letters, digits, -')
}

export class SmsTransport implements Transport {
  readonly live = true

  constructor(private readonly provider: SmsProvider) {
    checkName(provider.name)
  }

  quotePaise(message: Transmission): number {
    return quoteOrZero(() => this.provider.quotePaise(smsOf(message)))
  }

  async transmit(message: Transmission): Promise<TransmitReceipt> {
    const sms = smsOf(message)
    const receipt = await this.provider.submit(sms)
    return {
      provider: this.provider.name,
      providerMessageId: receipt.providerMessageId,
      // A quote that fails after the message went must not turn a sent message into a failed one.
      costPaise: receipt.costPaise ?? quoteOrZero(() => this.provider.quotePaise(sms)),
    }
  }
}

export class WhatsAppTransport implements Transport {
  readonly live = true

  constructor(private readonly provider: WhatsAppProvider) {
    checkName(provider.name)
  }

  quotePaise(message: Transmission): number {
    return quoteOrZero(() => this.provider.quotePaise(whatsappOf(message)))
  }

  async transmit(message: Transmission): Promise<TransmitReceipt> {
    const wa = whatsappOf(message)
    const receipt = await this.provider.submit(wa)
    return {
      provider: this.provider.name,
      providerMessageId: receipt.providerMessageId,
      costPaise: receipt.costPaise ?? quoteOrZero(() => this.provider.quotePaise(wa)),
    }
  }
}

// ── Callback signatures ─────────────────────────────────────────────────────────────────────────────────────────────

/** Constant-time comparison of two signatures given as hex (any length; a different length is simply false). */
export function sameHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false
  const x = Buffer.from(a.toLowerCase(), 'hex')
  const y = Buffer.from(b.toLowerCase(), 'hex')
  return x.length === y.length && timingSafeEqual(x, y)
}

/** HMAC-SHA256 of the raw body's bytes, hex: what the log stub (and Meta, under its app secret) signs. */
export function bodySignature(secret: string | Buffer, rawBody: Uint8Array | string): string {
  return createHmac('sha256', secret)
    .update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody)
    .digest('hex')
}

/**
 * The log stub's callbacks (development and tests only; never mounted in production). A STUB of a provider's
 * verification: header X-Stub-Signature: sha256=<HMAC-SHA256 of the raw body>, under a per-deployment key derived from
 * AUTH_SECRET. Body: { "reports": [{ "id": <providerMessageId>, "status": "sent|delivered|read|failed", "at"?: ISO }] }.
 * A real provider replaces this with its own scheme (docs/backend/messaging.md lists what each needs).
 */
export class LogCallbackVerifier implements CallbackVerifier {
  readonly provider = 'log'

  constructor(private readonly key: Buffer) {}

  sign(rawBody: Uint8Array | string): string {
    return `sha256=${bodySignature(this.key, rawBody)}`
  }

  verify(request: CallbackRequest): boolean {
    const header = request.headers['x-stub-signature'] ?? ''
    const match = /^sha256=([0-9a-f]{64})$/i.exec(header)
    return match !== null && sameHex(match[1]!, bodySignature(this.key, request.rawBody))
  }

  parse(rawBody: string, now: Date): DeliveryReport[] {
    const body = JSON.parse(rawBody) as { reports?: unknown }
    if (!Array.isArray(body.reports) || body.reports.length > 100) throw new Error('log callback: no reports')
    return body.reports.map((r: unknown) => {
      const { id, status, at } = (r ?? {}) as { id?: unknown; status?: unknown; at?: unknown }
      if (typeof id !== 'string' || id.trim() === '' || id.length > 200 || !isDeliveryStatus(status)) {
        throw new Error('log callback: a report needs an id and a status')
      }
      const when = typeof at === 'string' ? new Date(at) : now
      if (Number.isNaN(when.getTime())) throw new Error('log callback: a bad time')
      return { providerMessageId: id, status, at: when }
    })
  }
}
