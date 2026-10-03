// Builds the outbound messaging for a process (createRuntime, and the unit-test app): the one gateway, over the log
// transport for every channel (the real adapters arrive in Prompt 21), and the dev outbox outside production.
import type { Config } from '../config'
import type { Database } from '../db/pool'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { MessageGateway } from './gateway'
import { DevOutbox } from './outbox'
import { LogTransport } from './transports'

export interface Messaging {
  gateway: MessageGateway
  /** Development and tests only: what the log transport "delivered" (GET /api/dev/outbox). */
  outbox: DevOutbox | undefined
}

export function createMessaging(config: Config, log: Logger, clock: Clock, db: Database): Messaging {
  const outbox = config.nodeEnv === 'production' ? undefined : new DevOutbox()
  const transport = new LogTransport(log, outbox, () => clock.now(), config.auth.logCodes)
  return { gateway: new MessageGateway({ db, transport, log, now: () => clock.now() }), outbox }
}

export { MessageGateway, OutboundRefusedError, type OutboundMessage, type SendResult, type SendScope } from './gateway'
export { DevOutbox, type OutboxEntry } from './outbox'
