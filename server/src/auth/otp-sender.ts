// How one-time codes and invite links reach people. OtpSender is what sign-in calls; its only implementation,
// GatewayOtpSender, hands every message to the outbound message gateway (src/messaging/gateway.ts), which applies the
// UAT guard (a school in test mode delivers only to its whitelist; the rest is logged as suppressed) and logs each
// message in the school's message_log. There is no way to send a code that skips the gateway
// (messaging-boundary.test.ts). The transports themselves (the log transport now; WhatsApp and SMS in Prompt 21) live
// in src/messaging/transports.ts.
import type { MessageGateway, SendScope } from '../messaging/gateway'

export interface OutgoingMessage {
  channel: 'sms' | 'email'
  /** E.164 phone or email address. */
  to: string
  purpose: 'sign_in_code' | 'reset_code' | 'invite'
  code?: string
  link?: string
  schoolName?: string
  /**
   * The schools this message is about: the school of the request, or for a parent at the root address every school
   * with a guardian holding that phone. Empty only when no school can be named (a reset asked for at the root
   * address).
   */
  schoolIds: readonly string[]
}

export interface OtpSender {
  deliver(message: OutgoingMessage): Promise<void>
}

export class GatewayOtpSender implements OtpSender {
  constructor(private readonly gateway: MessageGateway) {}

  async deliver(message: OutgoingMessage): Promise<void> {
    const { schoolIds, ...rest } = message
    const [first, ...more] = schoolIds
    // No school can be named only for a reset asked for at the root address (the gateway refuses anything else).
    const scope: SendScope = first ? { schools: [first, ...more] } : { unscoped: 'root_password_reset' }
    await this.gateway.dispatch(
      [
        {
          ...rest,
          recipient: message.channel === 'email' ? { email: message.to } : { phone: message.to },
        },
      ],
      { scope },
    )
  }
}
