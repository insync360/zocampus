// How one-time codes and invite links reach people. OtpSender is what sign-in calls; its only implementation,
// GatewayOtpSender, hands every message to the outbound message gateway (src/messaging/gateway.ts), which applies the
// UAT guard (a school in test mode delivers only to its whitelist; the rest is logged as suppressed) and logs each
// message in the school's message_log. There is no way to send a code that skips the gateway
// (messaging-boundary.test.ts). The transports live in src/messaging (transports.ts, providers.ts, ses.ts).
//
// A code to a phone (Prompt 21; AUTH-1) goes by WhatsApp when a WhatsApp provider is wired, as the platform's "otp"
// template, and falls back to SMS (the same template, DLT-registered) when WhatsApp fails to take it and an SMS
// provider is wired. With neither wired (development, tests, staging and production until a provider is approved) it
// goes to the logging stub as before, on "sms", so the dev outbox and "code from the log" work exactly as they did.
// Codes are exempt from the school's cap and never billed to it (shared/uat.ts SYSTEM_PURPOSES).
//
// deliver() answers 'undeliverable' only when WhatsApp refused this NUMBER (not a WhatsApp user, a number that can't
// receive it: DeliveryRefusedError reason 'recipient') and there is no SMS to fall back on: sign-in then tells a known
// parent plainly (code_undeliverable). Everything else answers 'sent': delivered, suppressed (UAT, staging), transient
// failures (a timeout, 429, 5xx), and the platform's own faults (a bad token, no approved template, any other refusal),
// which say nothing about the person and would otherwise turn the answer into "this number is a parent's" for every
// number. Those are logged at error level by the gateway and the transport.
import type { MessageGateway, OutboundMessage, SendScope } from '../messaging/gateway'

export interface OutgoingMessage {
  channel: 'sms' | 'email'
  /** E.164 phone or email address. */
  to: string
  purpose: 'sign_in_code' | 'reset_code' | 'invite'
  code?: string
  link?: string
  schoolName?: string
  /** The person's language for the code's template (en, hi, kn, te; anything else is English). */
  language?: string
  /**
   * The schools this message is about: the school of the request, or for a parent at the root address every school
   * with a guardian holding that phone. Empty only when no school can be named (a reset asked for at the root
   * address).
   */
  schoolIds: readonly string[]
}

export type DeliveryOutcome = 'sent' | 'undeliverable'

export interface OtpSender {
  deliver(message: OutgoingMessage): Promise<DeliveryOutcome>
  /**
   * Whether deliver() can answer 'undeliverable' for a code to a phone: WhatsApp is wired and SMS is not. Only then is
   * it worth waiting for the send; otherwise sign-in answers without waiting, as it always has.
   */
  readonly confirmsCodeDelivery: boolean
}

export class GatewayOtpSender implements OtpSender {
  constructor(private readonly gateway: MessageGateway) {}

  get confirmsCodeDelivery(): boolean {
    return this.gateway.wired('whatsapp') && !this.gateway.wired('sms')
  }

  async deliver(message: OutgoingMessage): Promise<DeliveryOutcome> {
    const { schoolIds, ...rest } = message
    const [first, ...more] = schoolIds
    // No school can be named only for a reset asked for at the root address (the gateway refuses anything else).
    const scope: SendScope = first ? { schools: [first, ...more] } : { unscoped: 'root_password_reset' }
    const outbound: OutboundMessage = {
      ...rest,
      recipient: message.channel === 'email' ? { email: message.to } : { phone: message.to },
    }
    const isCode = message.purpose === 'sign_in_code' || message.purpose === 'reset_code'
    if (message.channel !== 'sms' || !isCode || message.code === undefined) {
      await this.gateway.dispatch([outbound], { scope })
      return 'sent'
    }
    const code: OutboundMessage = { ...outbound, template: { key: 'otp', vars: { code: message.code } } }
    if (this.gateway.wired('whatsapp')) {
      const sent = await this.gateway.dispatch([{ ...code, channel: 'whatsapp' }], { scope })
      // Delivered, or suppressed (UAT, staging): SMS would be held by the same guard, so only a failure falls back.
      if (sent.failed === 0) return 'sent'
      if (!this.gateway.wired('sms')) {
        // Only a refusal of the number itself (see the header).
        return sent.failures.some((f) => f.recipientRefused === true) ? 'undeliverable' : 'sent'
      }
    }
    await this.gateway.dispatch([code], { scope })
    return 'sent'
  }
}
