// Builds the outbound messaging for a process (createRuntime, and the unit-test app): the one gateway, over the log
// transport for every channel (the SMS, WhatsApp and email adapters arrive in Prompt 21) except push when
// PUSH_DELIVERY=webpush (Prompt 15: web push with the server's VAPID keys), and the dev outbox outside production.
import type { Config } from '../config'
import type { Database } from '../db/pool'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { MessageGateway } from './gateway'
import { DevOutbox } from './outbox'
import { LogTransport, WebPushTransport, type Transport } from './transports'

export interface Messaging {
  gateway: MessageGateway
  /** Development and tests only: what the log transport "delivered" (GET /api/dev/outbox). */
  outbox: DevOutbox | undefined
  /** The VAPID public key browsers subscribe with (GET /api/v1/push/config), or null when push isn't configured. */
  pushPublicKey: string | null
}

export function createMessaging(config: Config, log: Logger, clock: Clock, db: Database): Messaging {
  const outbox = config.nodeEnv === 'production' ? undefined : new DevOutbox()
  const transport = new LogTransport(log, outbox, () => clock.now(), config.auth.logCodes)
  const { delivery, vapid } = config.push
  const channelTransports: { push?: Transport } =
    delivery === 'webpush' && vapid && config.nodeEnv !== 'test' ? { push: new WebPushTransport(vapid) } : {}
  return {
    gateway: new MessageGateway({ db, transport, channelTransports, log, now: () => clock.now() }),
    outbox,
    pushPublicKey: vapid?.publicKey ?? null,
  }
}

export { MessageGateway, OutboundRefusedError, type OutboundMessage, type SendResult, type SendScope } from './gateway'
export { DevOutbox, type OutboxEntry } from './outbox'
export type { PushTarget } from './transports'
