// WhatsApp through Meta's Cloud API (WhatsApp sign-in codes, Dec 2026; spec docs/superpowers/specs/
// 2026-12-05-whatsapp-otp-design.md): the `meta` WhatsApp provider. Two parts:
//
// 1. MetaWhatsAppTransport sends a sign-in or reset code as Meta's Authentication template (zocampus_otp, the name and
//    language come from the platform's `otp` template row, migration 0042): the code is the body's one parameter and
//    the copy-code button's parameter. It is built over an injected MetaSend, so tests never reach Meta; the live
//    sender (makeMetaSend) is only ever built by messaging/index.ts, in production, when WHATSAPP_PROVIDER=meta is
//    configured and approved (messaging-config.ts). ONLY the gateway may use it (messaging-boundary.test.ts).
//    - Language: the parent's (en, hi, kn, te). A language listed in WHATSAPP_LANGUAGES_PENDING (Telugu, Dec 2026: Meta
//      has no Telugu zocampus_otp yet) goes straight out in English, without a request Meta would refuse. Meta error
//      132001 (no template in that language: Hindi or Kannada not yet approved) is retried ONCE in English. That is the
//      only second request this adapter ever makes.
//    - Errors map onto the transport errors the gateway knows:
//        131026, 131047, 131051, 133010 (not a WhatsApp user, undeliverable)   DeliveryRefusedError 'recipient', never
//                                                                              retried: the only refusal sign-in tells a
//                                                                              parent about (code_undeliverable)
//        401, 403, Graph code 190 (token), 10 and 200 (permission)             DeliveryRefusedError 'config', logged
//        429, 5xx, Meta's throughput limits, no answer                         a plain Error: transient. The gateway's
//                                                                              caller decides about a retry; this
//                                                                              adapter never loops.
//        any other 4xx                                                         DeliveryRefusedError
//    - Never in a log or an error: the access token, the code, the full phone number, or Meta's error text (it can
//      quote the number). Only the HTTP status and Meta's numeric code.
//    - Cost: costs.ts has no WhatsApp rate (codes are SYSTEM_PURPOSES, never billed to a school; Meta bills the
//      platform per authentication message), so a receipt costs 0.
//    - Scope: only sign-in and reset codes go on WhatsApp for now (the owner's call, 5 Dec 2026); anything else is
//      refused here, whatever template row it carries.
//
// 2. MetaCallbackVerifier checks Meta's webhook (routes/messaging-callbacks.ts, /api/webhooks/messaging/meta):
//    GET answers the subscription check (hub.mode=subscribe, hub.verify_token = WHATSAPP_VERIFY_TOKEN) with
//    hub.challenge; POST must carry X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body under the app secret,
//    WHATSAPP_CALLBACK_SECRET>, compared in constant time. Its statuses (sent, delivered, read, failed) become
//    DeliveryReports keyed by the message id (wamid) the send returned. Inbound messages and anything else on the same
//    webhook are ignored.
import { timingSafeEqual } from 'node:crypto'
import { isDeliveryStatus } from '@shared/messaging'
import type { Logger } from '../lib/logger'
import { bodySignature, sameHex, type CallbackRequest, type CallbackVerifier, type DeliveryReport } from './providers'
import { DeliveryRefusedError, type TransmitReceipt, type Transmission, type Transport } from './transports'

/**
 * The Graph API version every call is pinned to. v23.0 (released May 2025) is the newest version this codebase or its
 * docs name; Meta supports a version for at least two years, so move it forward deliberately, with a test run.
 */
export const GRAPH_API_VERSION = 'v23.0'
export const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`

/** The language the 132001 fallback retries in (the otp template's English row). */
const FALLBACK_LANGUAGE = 'en'

/**
 * Template languages Meta has not approved zocampus_otp in: a code for a person in one of these is sent in English
 * (FALLBACK_LANGUAGE) from the start. Migration 0049 already names the Telugu row's WhatsApp language 'te'.
 *
 * TODO(owner): submit a Telugu ('te') version of the zocampus_otp Authentication template in Meta's WhatsApp Manager.
 * Once Meta approves it, remove 'te' from this set (and its test in meta-whatsapp.test.ts), so Telugu parents get
 * their code in Telugu.
 */
export const WHATSAPP_LANGUAGES_PENDING: ReadonlySet<string> = new Set(['te'])
const SEND_TIMEOUT_MS = 10_000

/** One POST to the Graph API: the HTTP status and the parsed JSON body (null when the body isn't JSON). */
export type MetaSend = (url: string, body: unknown, token: string) => Promise<{ status: number; json: unknown }>

/** Not a WhatsApp user, a number that can't receive it, or a message type it won't take: no retry can help. */
const UNDELIVERABLE = new Set([131026, 131047, 131051, 133010])
/** The token or the app's permissions: a configuration problem only the owner can fix. */
const CONFIG = new Set([190, 10, 200])
/** Meta's own throttles (sent as 400 or 429): worth trying again later. */
const THROTTLED = new Set([4, 80007, 130429, 131048, 131056])
const TEMPLATE_LANGUAGE_MISSING = 132001

function graphErrorCode(json: unknown): number | undefined {
  const code = (json as { error?: { code?: unknown } } | null)?.error?.code
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined
}

function messageIdOf(json: unknown): string | undefined {
  const messages = (json as { messages?: unknown } | null)?.messages
  const id = Array.isArray(messages) ? (messages[0] as { id?: unknown } | undefined)?.id : undefined
  return typeof id === 'string' && id.trim() !== '' && id.length <= 200 ? id : undefined
}

export interface MetaTransportSettings {
  phoneNumberId: string
  accessToken: string
  /** Where a configuration refusal is logged (never with the token). */
  log?: Logger
}

export class MetaWhatsAppTransport implements Transport {
  readonly live = true

  constructor(
    private readonly graph: MetaSend,
    private readonly settings: MetaTransportSettings,
  ) {
    if (!/^[0-9]{5,30}$/.test(settings.phoneNumberId)) throw new Error('meta: the phone number id must be digits')
  }

  /** Codes are the platform's cost (SYSTEM_PURPOSES): nothing is estimated against a school's cap. */
  quotePaise(): number {
    return 0
  }

  async transmit(message: Transmission): Promise<TransmitReceipt> {
    if (message.channel !== 'whatsapp') throw new Error('meta: not a WhatsApp message')
    if (message.purpose !== 'sign_in_code' && message.purpose !== 'reset_code') {
      throw new DeliveryRefusedError('meta: only sign-in and reset codes go on WhatsApp')
    }
    const template = message.template
    const code = message.code ?? template?.params[0]
    if (!template?.whatsappTemplateName || !template.whatsappLanguage) {
      throw new DeliveryRefusedError('meta: no approved WhatsApp template for this message', 'config')
    }
    if (!code) throw new DeliveryRefusedError('meta: a code message without its code')
    const to = message.to.replace(/^\+/, '')
    if (!/^[1-9][0-9]{7,14}$/.test(to)) throw new DeliveryRefusedError('meta: not an E.164 phone number')

    const language = WHATSAPP_LANGUAGES_PENDING.has(template.whatsappLanguage)
      ? FALLBACK_LANGUAGE
      : template.whatsappLanguage
    const first = await this.post(to, template.whatsappTemplateName, language, code)
    const answer =
      graphErrorCode(first.json) === TEMPLATE_LANGUAGE_MISSING && language !== FALLBACK_LANGUAGE
        ? // Hindi or Kannada not approved (yet): the code in English beats no code. Once, never more.
          await this.post(to, template.whatsappTemplateName, FALLBACK_LANGUAGE, code)
        : first
    if (answer.status >= 200 && answer.status < 300) {
      // A 2xx is a hand-over: a body we can't read costs only the message id, never a retry (it would send twice).
      return { provider: 'meta', providerMessageId: messageIdOf(answer.json), costPaise: 0 }
    }
    throw this.errorOf(answer.status, graphErrorCode(answer.json))
  }

  private async post(
    to: string,
    name: string,
    language: string,
    code: string,
  ): Promise<{ status: number; json: unknown }> {
    const body = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name,
        language: { code: language },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
        ],
      },
    }
    const url = `${GRAPH_API_BASE}/${this.settings.phoneNumberId}/messages`
    try {
      return await this.graph(url, body, this.settings.accessToken)
    } catch {
      // No answer (a timeout, a network failure): transient. Nothing of the request in the error.
      throw new Error('whatsapp (meta) failed (no answer)')
    }
  }

  private errorOf(status: number, code: number | undefined): Error {
    const detail = `${status}${code !== undefined ? ` code ${code}` : ''}`
    if (code !== undefined && UNDELIVERABLE.has(code)) {
      return new DeliveryRefusedError(`whatsapp (meta) refused: undeliverable (${detail})`, 'recipient')
    }
    if (status === 401 || status === 403 || (code !== undefined && CONFIG.has(code))) {
      this.settings.log?.error(
        { provider: 'meta', status, code, reason: 'config' },
        'whatsapp (meta) refused the platform’s credentials: check WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID',
      )
      return new DeliveryRefusedError(`whatsapp (meta) refused: config (${detail})`, 'config')
    }
    if (status === 429 || status >= 500 || (code !== undefined && THROTTLED.has(code))) {
      return new Error(`whatsapp (meta) failed (${detail})`)
    }
    return new DeliveryRefusedError(`whatsapp (meta) refused (${detail})`)
  }
}

/** The live sender: fetch with a 10 s limit and the token as a Bearer header. Built only by messaging/index.ts. */
export function makeMetaSend(fetchImpl: typeof fetch = fetch): MetaSend {
  return async (url, body, token) => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    const text = await res.text()
    let json: unknown = null
    try {
      json = text ? (JSON.parse(text) as unknown) : null
    } catch {
      json = null
    }
    return { status: res.status, json }
  }
}

// ── Delivery reports ────────────────────────────────────────────────────────────────────────────────────────────────

/** The most statuses one webhook may carry (Meta batches a handful). More is refused as unreadable. */
const MAX_STATUSES = 500
const CHALLENGE = /^[A-Za-z0-9_-]{1,200}$/

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8')
  const y = Buffer.from(b, 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

export class MetaCallbackVerifier implements CallbackVerifier {
  readonly provider = 'meta'
  private readonly appSecret: string
  private readonly verifyToken: string | undefined

  constructor(settings: { appSecret: string; verifyToken: string | undefined }) {
    if (!settings.appSecret) throw new Error('meta: the app secret is required')
    this.appSecret = settings.appSecret
    this.verifyToken = settings.verifyToken || undefined
  }

  /** Meta's subscription check: the challenge back, only for the right verify token. */
  challenge(query: Record<string, string | undefined>): string | null {
    const token = query['hub.verify_token']
    const answer = query['hub.challenge']
    if (!this.verifyToken || query['hub.mode'] !== 'subscribe' || typeof token !== 'string') return null
    if (!sameText(token, this.verifyToken)) return null
    return typeof answer === 'string' && CHALLENGE.test(answer) ? answer : null
  }

  sign(rawBody: Uint8Array | string): string {
    return `sha256=${bodySignature(this.appSecret, rawBody)}`
  }

  verify(request: CallbackRequest): boolean {
    const header = request.headers['x-hub-signature-256'] ?? ''
    const match = /^sha256=([0-9a-f]{64})$/i.exec(header)
    return match !== null && sameHex(match[1]!, bodySignature(this.appSecret, request.rawBody))
  }

  /**
   * entry[].changes[].value.statuses[] → reports. A status Meta adds later (or one we don't track) is skipped, not
   * refused: a refusal makes Meta resend the whole webhook for days.
   */
  parse(rawBody: string, now: Date): DeliveryReport[] {
    const body = JSON.parse(rawBody) as { entry?: unknown }
    if (body === null || typeof body !== 'object' || !Array.isArray(body.entry)) {
      throw new Error('meta callback: no entries')
    }
    const reports: DeliveryReport[] = []
    for (const entry of body.entry as unknown[]) {
      const changes = (entry as { changes?: unknown } | null)?.changes
      if (!Array.isArray(changes)) continue
      for (const change of changes as unknown[]) {
        const statuses = (change as { value?: { statuses?: unknown } } | null)?.value?.statuses
        if (!Array.isArray(statuses)) continue
        for (const s of statuses as unknown[]) {
          const { id, status, timestamp } = (s ?? {}) as { id?: unknown; status?: unknown; timestamp?: unknown }
          // No usable id names no message of ours: skipped like an unknown one (a refusal makes Meta resend for days).
          if (typeof id !== 'string' || id.trim() === '' || id.length > 200) continue
          if (!isDeliveryStatus(status)) continue
          if (reports.length >= MAX_STATUSES) throw new Error('meta callback: too many statuses')
          const seconds = typeof timestamp === 'string' || typeof timestamp === 'number' ? Number(timestamp) : NaN
          const at = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : now
          reports.push({ providerMessageId: id, status, at })
        }
      }
    }
    return reports
  }
}
