// Builds the outbound messaging for a process (createRuntime, and the unit-test app): the one gateway, with a transport
// per channel:
//   push      web push when PUSH_DELIVERY=webpush or fcm (Prompt 15), else the logging stub; an app device's push
//             (a message with an FCM token) goes through FCM when PUSH_DELIVERY=fcm (native app Phase 0), else the stub;
//   email     Amazon SES when wired (Prompt 21: production, EMAIL_PROVIDER=ses, EMAIL_PROVIDER_APPROVED=true), else the
//             logging stub;
//   sms       a DLT provider's adapter when wired (none is built: no provider is chosen yet), else the logging stub;
//   whatsapp  Meta's Cloud API when wired (WHATSAPP_PROVIDER=meta, approved, production; never in a test), else the
//             logging stub (sign-in and reset codes only, messaging/meta-whatsapp.ts);
// the dev outbox outside production, staging's OUTBOUND_ALLOWLIST, and the delivery callback verifiers
// (routes/messaging-callbacks.ts): the log stub's outside production, and each wired provider's.
import type { Config } from '../config'
import type { Database } from '../db/pool'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { FcmTransport, makeFcmSend } from './fcm'
import { MessageGateway } from './gateway'
import { messagingKeys } from './mask'
import { MetaCallbackVerifier, MetaWhatsAppTransport, makeMetaSend } from './meta-whatsapp'
import { DevOutbox } from './outbox'
import { LogCallbackVerifier, type CallbackVerifier } from './providers'
import { SesEmailTransport } from './ses'
import { LogTransport, WebPushTransport, type Transport } from './transports'

export interface Messaging {
  gateway: MessageGateway
  /** Development and tests only: what the log transport "delivered" (GET /api/dev/outbox). */
  outbox: DevOutbox | undefined
  /** The VAPID public key browsers subscribe with (GET /api/v1/push/config), or null when push isn't configured. */
  pushPublicKey: string | null
  /** Which live push transports this process built (never in a test): web push to browsers, FCM to app devices. */
  livePush: { webpush: boolean; fcm: boolean }
  /** Delivery callback verifiers by provider name (POST /api/webhooks/messaging/:provider). */
  callbacks: ReadonlyMap<string, CallbackVerifier>
  /**
   * The key message_log.recipient_hash is made with (mask.ts recipientHash), so a sender can match its own recipients
   * to their log rows (Prompt 22: a circular's delivered figures).
   */
  recipientKey: Buffer
}

export function createMessaging(config: Config, log: Logger, clock: Clock, db: Database): Messaging {
  const outbox = config.nodeEnv === 'production' ? undefined : new DevOutbox()
  const transport = new LogTransport(log, outbox, () => clock.now(), config.auth.logCodes)
  const keys = messagingKeys(config.auth.secret)
  const { delivery, vapid, fcm } = config.push
  const channelTransports: Partial<Record<'push' | 'email' | 'sms' | 'whatsapp', Transport>> = {}
  const live = config.nodeEnv !== 'test'
  if ((delivery === 'webpush' || delivery === 'fcm') && vapid && live)
    channelTransports.push = new WebPushTransport(vapid)
  const fcmTransport =
    delivery === 'fcm' && fcm && live ? new FcmTransport(makeFcmSend(fcm.projectId, fcm.serviceAccount)) : undefined
  // Never outside production: toMessagingConfig leaves email unset there, and this checks again.
  if (config.messaging.email && config.nodeEnv === 'production') {
    channelTransports.email = new SesEmailTransport({ settings: config.messaging.email, now: () => clock.now() })
  }
  // SMS: no adapter is built yet (messaging-config.ts BUILT_SMS_PROVIDERS is empty, so config.messaging.sms is always
  // unset). WhatsApp: Meta, only when configured and approved (toMessagingConfig sets it in production only), never in
  // a test.
  const whatsapp = config.messaging.whatsapp
  if (whatsapp?.name === 'meta' && live) {
    channelTransports.whatsapp = new MetaWhatsAppTransport(makeMetaSend(), {
      phoneNumberId: whatsapp.phoneNumberId,
      accessToken: whatsapp.accessToken,
      log,
    })
  }
  const callbacks = new Map<string, CallbackVerifier>()
  if (config.nodeEnv !== 'production') callbacks.set('log', new LogCallbackVerifier(keys.logCallback))
  // Meta's delivery reports (/api/webhooks/messaging/meta): signed with the app secret.
  if (whatsapp?.name === 'meta') {
    callbacks.set(
      'meta',
      new MetaCallbackVerifier({ appSecret: whatsapp.callbackSecret, verifyToken: whatsapp.verifyToken }),
    )
  }
  const outboundAllowlist = config.messaging.outboundAllowlist
  if (outboundAllowlist && (channelTransports.email || channelTransports.sms || channelTransports.whatsapp)) {
    log.info(
      { phones: outboundAllowlist.phones.length, emails: outboundAllowlist.emails.length },
      'staging: real SMS, WhatsApp and email go only to OUTBOUND_ALLOWLIST',
    )
  }
  return {
    gateway: new MessageGateway({
      db,
      transport,
      channelTransports,
      fcmTransport,
      log,
      now: () => clock.now(),
      recipientKey: keys.recipient,
      outboundAllowlist,
    }),
    outbox,
    pushPublicKey: vapid?.publicKey ?? null,
    livePush: { webpush: channelTransports.push !== undefined, fcm: fcmTransport !== undefined },
    callbacks,
    recipientKey: keys.recipient,
  }
}

export { MessageGateway, OutboundRefusedError, type OutboundMessage, type SendResult, type SendScope } from './gateway'
export { DevOutbox, type OutboxEntry } from './outbox'
export type { PushTarget } from './transports'
