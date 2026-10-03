// The transports: what actually hands a message to a channel. ONLY the gateway (./gateway.ts) may use them; a source
// scan (messaging-boundary.test.ts) fails if anything else imports this module, calls transmit(), implements a
// transport, or imports a messaging vendor's SDK. Prompt 21 adds the SMS, WhatsApp and SES adapters here.
//
// LogTransport (every channel by default): it writes the message to the server log with the recipient masked, and in
// development and tests to the dev outbox. The code or link itself is logged only when allowed (AUTH_LOG_CODES on
// staging; always outside production), because whoever reads logs could otherwise sign in as anyone. No SMS,
// WhatsApp, email or push is ever sent from it.
//
// WebPushTransport (Prompt 15, the push channel when PUSH_DELIVERY=webpush): encrypts the payload for the browser
// (RFC 8291) and POSTs it to the subscription's push service with a VAPID signature (RFC 8292), through the web-push
// library. A 404 or 410 from the push service means the subscription is dead: it throws DeliveryGoneError, which the
// gateway reports back (SendResult.gone) so the sender deletes the subscription. The gateway picks the transport per
// channel (messaging/index.ts wires them).
import webpush from 'web-push'
import type { MessageChannel, MessagePurpose } from '@shared/uat'
import type { Logger } from '../lib/logger'
import { maskForLog } from './mask'
import type { DevOutbox } from './outbox'
import type { VapidKeys } from './push-config'

/** A browser's push subscription (PushSubscription.toJSON()). */
export interface PushTarget {
  endpoint: string
  p256dh: string
  auth: string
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
  /** Push: where and how to deliver it. */
  push?: PushTarget
  schoolName?: string
}

export interface Transport {
  transmit(message: Transmission): Promise<void>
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
}

export class LogTransport implements Transport {
  constructor(
    private readonly log: Logger,
    private readonly outbox: DevOutbox | undefined,
    private readonly now: () => Date,
    /** False in production unless AUTH_LOG_CODES=true (staging): the code, link and text are then left out. */
    private readonly logCodes: boolean,
  ) {}

  async transmit(message: Transmission): Promise<void> {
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
    // The subscription's keys never reach the outbox.
    const { push: _keys, ...entry } = message
    this.outbox?.add(entry, this.now())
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
  constructor(
    private readonly vapid: VapidKeys,
    private readonly deliver: WebPushSend = webpush.sendNotification as unknown as WebPushSend,
  ) {}

  async transmit(message: Transmission): Promise<void> {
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
  }
}
