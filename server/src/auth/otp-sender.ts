// How one-time codes and invite links reach people. OtpSender is the interface; the WhatsApp and SMS adapters arrive
// in Prompt 21 (messaging, costs and caps). For now LogOtpSender writes the message to the server log at info, with
// the phone or email masked (the code itself is logged: that is how staging signs in, "code from the log"), and, in
// development and tests only, to an in-memory outbox that GET /api/dev/outbox lists.
import type { Logger } from '../lib/logger'
import { maskPhone } from './phone'

export interface OutgoingMessage {
  channel: 'sms' | 'email'
  /** E.164 phone or email address. */
  to: string
  purpose: 'sign_in_code' | 'reset_code' | 'invite'
  code?: string
  link?: string
  schoolName?: string
}

export interface OtpSender {
  deliver(message: OutgoingMessage): Promise<void>
}

export interface OutboxEntry extends OutgoingMessage {
  at: string
}

/** Development and tests only: the last 100 messages, newest last. */
export class DevOutbox {
  private readonly entries: OutboxEntry[] = []

  add(message: OutgoingMessage, at: Date): void {
    this.entries.push({ ...message, at: at.toISOString() })
    if (this.entries.length > 100) this.entries.shift()
  }

  list(to?: string): OutboxEntry[] {
    return to ? this.entries.filter((e) => e.to === to) : [...this.entries]
  }

  /** The newest message to `to`, if any. */
  latest(to: string): OutboxEntry | undefined {
    return this.list(to).at(-1)
  }

  clear(): void {
    this.entries.length = 0
  }
}

function maskAddress(to: string): string {
  if (to.includes('@')) {
    const [local, domain] = to.split('@')
    return `${local!.slice(0, 1)}***@${domain}`
  }
  return maskPhone(to)
}

export class LogOtpSender implements OtpSender {
  constructor(
    private readonly log: Logger,
    private readonly outbox?: DevOutbox,
    private readonly now: () => Date = () => new Date(),
    /** False in production unless AUTH_LOG_CODES=true (staging): the code and link are then left out. */
    private readonly logCodes = true,
  ) {}

  async deliver(message: OutgoingMessage): Promise<void> {
    // devCode / devLink: field names the redaction layer leaves alone on purpose (this adapter exists to show them).
    this.log.info(
      {
        channel: message.channel,
        recipient: maskAddress(message.to),
        purpose: message.purpose,
        ...(this.logCodes ? { devCode: message.code, devLink: message.link } : {}),
      },
      this.logCodes
        ? 'one-time message (log sender; no SMS or email is sent)'
        : 'one-time message NOT delivered: no sender is configured (AUTH_LOG_CODES is off)',
    )
    this.outbox?.add(message, this.now())
  }
}
