// The fee reminder send rules (the principal's Money: "Send in app" / "Send on WhatsApp"), shared by the web and the app: kept pure so they can be tested without a screen.
import type { ApiReminderEstimate, ApiReminderRun, ReminderSendChannel } from './fee-reports'

/**
 * One Idempotency-Key per send: the same key while the same send (channel and students) is retried after a lost
 * response, so the server replays it rather than sending twice; a fresh key for a different channel or a different
 * list of students (reusing one there is refused with idempotency_key_reused); and a fresh key once a send succeeds.
 */
export function reminderKeys(newKey: () => string) {
  const keys = new Map<string, string>()
  const id = (channel: ReminderSendChannel, studentIds: readonly string[]) => `${channel}|${studentIds.join(',')}`
  return {
    keyFor(channel: ReminderSendChannel, studentIds: readonly string[]): string {
      const k = id(channel, studentIds)
      let key = keys.get(k)
      if (!key) {
        key = newKey()
        keys.set(k, key)
      }
      return key
    },
    /** The send went through: the next one is a new send. */
    sent(channel: ReminderSendChannel, studentIds: readonly string[]) {
      keys.delete(id(channel, studentIds))
    },
  }
}

/**
 * Why "Send on WhatsApp" can't go, when no WhatsApp message would: `held_back` when the messages would be held (the
 * school's test mode or the monthly cap), `no_whatsapp` when no guardian of these families has WhatsApp. Null when it
 * can go, or when nobody would be reminded at all (the dialog says so already).
 */
export type WhatsAppBlock = 'held_back' | 'no_whatsapp'

export function whatsappBlock(
  estimate: Pick<ApiReminderEstimate, 'accounts' | 'whatsapp' | 'notReached'>,
): WhatsAppBlock | null {
  if (estimate.accounts === 0 || estimate.whatsapp > 0) return null
  return estimate.notReached > 0 ? 'held_back' : 'no_whatsapp'
}

/** What the toast says went: WhatsApp only when the run really planned WhatsApp messages; the app otherwise. */
export function reminderSentVia(
  channel: ReminderSendChannel,
  run: Pick<ApiReminderRun, 'paidFamilies'>,
): 'whatsapp' | 'app' {
  return channel === 'whatsapp' && run.paidFamilies > 0 ? 'whatsapp' : 'app'
}
