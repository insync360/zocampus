// The transports: what actually hands a message to a channel. ONLY the gateway (./gateway.ts) may use them; a source
// scan (messaging-boundary.test.ts) fails if anything else imports this module, calls transmit(), implements a
// transport, or imports a messaging vendor's SDK. Prompt 21's adapters live beside it: the SMS and WhatsApp provider
// adapters (./providers.ts) and Amazon SES (./ses.ts), each also a Transport and covered by the same scan.
//
// A transport answers what it did (TransmitReceipt): the provider, the provider's message id (the key its delivery
// callbacks use) and its cost in paise. `live` says it really sends (web push, SES, a wired provider); only a live
// transport counts as "wired" for the sign-in code's WhatsApp → SMS choice and is held to staging's allowlist.
// quotePaise is the cost the gateway checks against the school's cap before sending (shared/messaging.ts).
//
// LogTransport (every channel by default, the "logging stub"): it writes the message to the server log with the
// recipient masked, and in development and tests to the dev outbox. The code or link itself is logged only when
// allowed (AUTH_LOG_CODES on staging; always outside production), because whoever reads logs could otherwise sign in
// as anyone. No SMS, WhatsApp, email or push is ever sent from it; it costs nothing, and it names each message
// (provider "log", a random id) so the delivery callback endpoint can be exercised locally.
//
// WebPushTransport (Prompt 15, the push channel when PUSH_DELIVERY=webpush): encrypts the payload for the browser
// (RFC 8291) and POSTs it to the subscription's push service with a VAPID signature (RFC 8292), through the web-push
// library. A 404 or 410 from the push service means the subscription is dead: it throws DeliveryGoneError, which the
// gateway reports back (SendResult.gone) so the sender deletes the subscription. The gateway picks the transport per
// channel (messaging/index.ts wires them); an app device's push (Transmission.fcm) goes to FcmTransport (./fcm.ts).
import { randomUUID } from 'node:crypto'
import webpush from 'web-push'
import type { MessageChannel, MessagePurpose } from '@shared/uat'
import type { Logger } from '../lib/logger'
import { maskForLog } from './mask'
import type { DevOutbox } from './outbox'
import type { ResolvedTemplate } from './templates'
import type { VapidKeys } from './push-config'

/** A browser's push subscription (PushSubscription.toJSON()). */
export interface PushTarget {
  endpoint: string
  p256dh: string
  auth: string
}

/** An app install's FCM registration (push_devices.fcm_token). */
export interface FcmTarget {
  token: string
}

export interface Transmission {
  channel: MessageChannel
  /** The channel's address: an E.164 phone (sms, whatsapp), an email address, or a push address. */
  to: string
  purpose: MessagePurpose
  code?: string
  link?: string
  text?: string
  /** Push: the notification's title (text is its body, link the app path it opens). */
  title?: string
  /** Push: the notification id, so a repeat replaces the one on screen. */
  tag?: string
  /** Push: where and how to deliver it to a browser (web push). */
  push?: PushTarget
  /** Push: the app install's FCM registration token. Set instead of `push`; the gateway routes it to FcmTransport. */
  fcm?: FcmTarget
  schoolName?: string
  /** The platform template it goes as (SMS needs its DLT id, WhatsApp its approved name), resolved by the gateway. */
  template?: ResolvedTemplate
}

/** What a transport did with a message. */
export interface TransmitReceipt {
  /** The provider adapter's name (message_log.provider): log, webpush, ses, or the SMS/WhatsApp provider. */
  provider: string
  /** The provider's id for the message, when it gives one (delivery callbacks name it). */
  providerMessageId?: string
  /** What the provider charges for it, in whole paise (0 when free). */
  costPaise: number
}

export interface Transport {
  /** Hands the message over; throws when it couldn't (DeliveryGoneError, DeliveryRefusedError, or any other error). */
  transmit(message: Transmission): Promise<TransmitReceipt | void>
  /** True for a transport that really sends (not a logging stub). */
  readonly live?: boolean
  /** The provider's cost of one message in whole paise, before sending (the cap's estimate). Default 0. */
  quotePaise?(message: Transmission): number
}

/** The address no longer exists (a push subscription the browser dropped): stop sending to it. */
export class DeliveryGoneError extends Error {
  override name = 'DeliveryGoneError'
}

/**
 * The channel refused the message for good (a 4xx other than 404/410/429: a bad request, a payload too large, a key
 * mismatch after a VAPID rotation): trying again won't help, so the sender doesn't. Any other error counts as
 * transient (a timeout, a network error, 429, a 5xx) and may be retried.
 */
export class DeliveryRefusedError extends Error {
  override name = 'DeliveryRefusedError'
  constructor(
    message: string,
    /**
     * Why: 'recipient' when the address itself can't take it (not a WhatsApp user, a number that can't receive it):
     * the only refusal sign-in may tell a person about (code_undeliverable). 'config' for the platform's own
     * credentials or setup, 'other' for anything else. Neither of those says anything about the person.
     */
    readonly reason: 'recipient' | 'config' | 'other' = 'other',
  ) {
    super(message)
  }
}

export class LogTransport implements Transport {
  constructor(
    private readonly log: Logger,
    private readonly outbox: DevOutbox | undefined,
    private readonly now: () => Date,
    /** False in production unless AUTH_LOG_CODES=true (staging): the code, link and text are then left out. */
    private readonly logCodes: boolean,
  ) {}

  readonly live = false

  async transmit(message: Transmission): Promise<TransmitReceipt> {
    // devCode / devLink: field names the redaction layer leaves alone on purpose (this adapter exists to show them).
    this.log.info(
      {
        channel: message.channel,
        recipient: message.channel === 'push' ? 'push subscription' : maskForLog(message.to),
        purpose: message.purpose,
        ...(this.logCodes ? { devCode: message.code, devLink: message.link } : {}),
      },
      this.logCodes
        ? 'outbound message (log transport; no SMS, WhatsApp, email or push is sent)'
        : 'outbound message NOT delivered: no sender is configured (AUTH_LOG_CODES is off)',
    )
    // The subscription's keys and the FCM token never reach the outbox; nor does the resolved template (the text is enough).
    const { push: _keys, fcm: _token, template, ...entry } = message
    this.outbox?.add({ ...entry, ...(template ? { template: template.key } : {}) }, this.now())
    return { provider: 'log', providerMessageId: randomUUID(), costPaise: 0 }
  }
}

/** What web-push's sendNotification does, injectable so tests never reach a push service. */
export type WebPushSend = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: {
    vapidDetails: { subject: string; publicKey: string; privateKey: string }
    TTL: number
    urgency: 'normal' | 'high'
    timeout: number
    contentEncoding: 'aes128gcm'
    topic?: string
  },
) => Promise<{ statusCode: number }>

/** How long a push service keeps an undelivered push (a phone that is off): a day. */
const PUSH_TTL_SECONDS = 24 * 60 * 60
const PUSH_TIMEOUT_MS = 10_000

export class WebPushTransport implements Transport {
  readonly live = true

  constructor(
    private readonly vapid: VapidKeys,
    private readonly deliver: WebPushSend = webpush.sendNotification as unknown as WebPushSend,
  ) {}

  async transmit(message: Transmission): Promise<TransmitReceipt> {
    if (message.channel !== 'push' || !message.push) throw new Error('web push: not a push message')
    // Only what the person sees in the app (shared/notifications.ts PushPayload): never a phone, email or code.
    const payload = JSON.stringify({
      title: message.title ?? '',
      body: message.text ?? '',
      url: message.link ?? '/',
      tag: message.tag ?? '',
    })
    try {
      await this.deliver(
        { endpoint: message.push.endpoint, keys: { p256dh: message.push.p256dh, auth: message.push.auth } },
        payload,
        {
          vapidDetails: this.vapid,
          TTL: PUSH_TTL_SECONDS,
          urgency: 'high',
          timeout: PUSH_TIMEOUT_MS,
          contentEncoding: 'aes128gcm',
        },
      )
    } catch (error) {
      const status = (error as { statusCode?: unknown }).statusCode
      if (status === 404 || status === 410) throw new DeliveryGoneError(`push subscription gone (${status})`)
      // Never the endpoint or the push service's body in the error (the endpoint is the device's address): the status,
      // the size of the answer and the kind of failure are enough to tell a key mismatch (403) from an outage. A 403
      // after a VAPID key rotation clears itself: the app re-subscribes signed-in devices with the new key on load.
      const body = (error as { body?: unknown }).body
      const detail = [
        typeof status === 'number' ? String(status) : (error as { code?: unknown }).code,
        typeof body === 'string' && body ? `${body.length}-byte answer` : undefined,
      ].filter((x): x is string => typeof x === 'string')
      const message = `web push failed${detail.length ? ` (${detail.join(', ')})` : ''}`
      // Transient: 408, 429, 5xx, and a network failure (it carries a system error code such as ECONNRESET). Anything
      // else, including an error before any request (e.g. web-push rejecting a key), would fail the same way again.
      const networkCode = typeof (error as { code?: unknown }).code === 'string'
      const transient = typeof status === 'number' ? status === 408 || status === 429 || status >= 500 : networkCode
      if (!transient) throw new DeliveryRefusedError(message)
      throw new Error(message)
    }
    return { provider: 'webpush', costPaise: 0 }
  }
}
