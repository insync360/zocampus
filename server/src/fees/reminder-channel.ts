// Which channel a fee reminder goes on (the principal's Money: "Send in app" or "Send on WhatsApp"; the console's
// Defaulters tab still sends `paid`). Pure decisions, so the rules are tested without a database; the route reads the
// facts (is a WhatsApp provider wired, has the school switched WhatsApp on) and hands them in.
import type { ReminderSendChannel, WhatsAppReminderState } from '@shared/fee-reports'
import { AppError } from '../lib/errors'

/**
 * WhatsApp can carry a reminder only when the platform has a WhatsApp provider wired (gateway.wired('whatsapp'); none
 * is built yet, see docs/backend/messaging.md) AND the school has WhatsApp switched on (schools.messaging_channels).
 */
export function whatsappReminderState(
  providerWired: boolean,
  schoolChannels: readonly string[],
): WhatsAppReminderState {
  if (!providerWired) return 'not_connected'
  return schoolChannels.includes('whatsapp') ? 'available' : 'off_for_school'
}

export interface ReminderChannelPlan {
  /** Paid messages may go (as well as the app and push, which always go). */
  paid: boolean
  /** Paid messages only by WhatsApp: never SMS. */
  whatsappOnly: boolean
}

/**
 * What a request asks for. A channel wins over the old flag (the schema refuses both at once):
 *   app       the app and push only, never a paid message;
 *   whatsapp  the app plus WhatsApp, never SMS; refused (channel_not_configured) unless WhatsApp is available, so
 *             nothing is written and nothing falls back to another paid channel the sender did not pick;
 *   neither   `paid` as before.
 * The caps, billing, test mode and idempotency are unchanged: the send still goes through the one gateway.
 */
export function reminderChannelPlan(
  input: { paid?: boolean; channel?: ReminderSendChannel },
  whatsapp: WhatsAppReminderState,
): ReminderChannelPlan {
  if (input.channel === 'app') return { paid: false, whatsappOnly: false }
  if (input.channel === 'whatsapp') {
    if (whatsapp !== 'available') {
      throw new AppError(
        'channel_not_configured',
        whatsapp === 'not_connected'
          ? 'WhatsApp isn’t connected yet, so send the reminders in the app instead.'
          : 'WhatsApp is switched off for this school, so send the reminders in the app instead.',
        { details: { channel: 'whatsapp', state: whatsapp } },
      )
    }
    return { paid: true, whatsappOnly: true }
  }
  return { paid: input.paid ?? false, whatsappOnly: false }
}
