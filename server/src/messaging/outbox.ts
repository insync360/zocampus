// Development and tests only: the messages the log transport "delivered" (GET /api/dev/outbox). Only messages the
// gateway let through reach it; a message suppressed in UAT never does.
import type { MessageChannel, MessagePurpose } from '@shared/uat'

export interface OutboxEntry {
  channel: MessageChannel
  /** E.164 phone, email address or push address. */
  to: string
  purpose: MessagePurpose
  code?: string
  link?: string
  text?: string
  /** Push: the notification's title and id. */
  title?: string
  tag?: string
  schoolName?: string
  /** The platform template it went as (Prompt 21), by key. */
  template?: string
  at: string
}

/** The last 100 messages, newest last. */
export class DevOutbox {
  private readonly entries: OutboxEntry[] = []

  add(message: Omit<OutboxEntry, 'at'>, at: Date): void {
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
