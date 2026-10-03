// The transports: what actually hands a message to a channel. ONLY the gateway (./gateway.ts) may use them; a source
// scan (messaging-boundary.test.ts) fails if anything else imports this module, calls transmit(), implements a
// transport, or imports a messaging vendor's SDK. Prompt 21 adds the SMS, WhatsApp, SES and push adapters here.
//
// LogTransport is the only one for now (every channel): it writes the message to the server log with the recipient
// masked, and in development and tests to the dev outbox. The code or link itself is logged only when allowed
// (AUTH_LOG_CODES on staging; always outside production), because whoever reads logs could otherwise sign in as anyone.
// No SMS, WhatsApp, email or push is ever sent from here.
import type { MessageChannel, MessagePurpose } from '@shared/uat'
import type { Logger } from '../lib/logger'
import { maskForLog } from './mask'
import type { DevOutbox } from './outbox'

export interface Transmission {
  channel: MessageChannel
  /** The channel's address: an E.164 phone (sms, whatsapp), an email address, or a push address. */
  to: string
  purpose: MessagePurpose
  code?: string
  link?: string
  text?: string
  schoolName?: string
}

export interface Transport {
  transmit(message: Transmission): Promise<void>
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
        recipient: maskForLog(message.to),
        purpose: message.purpose,
        ...(this.logCodes ? { devCode: message.code, devLink: message.link } : {}),
      },
      this.logCodes
        ? 'outbound message (log transport; no SMS, WhatsApp, email or push is sent)'
        : 'outbound message NOT delivered: no sender is configured (AUTH_LOG_CODES is off)',
    )
    this.outbox?.add(message, this.now())
  }
}
