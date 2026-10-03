// THE OUTBOUND MESSAGE GATEWAY (Prompt 11; PRD COM-5, PLAT-3). Every message the server sends to a person, on every
// channel (SMS, WhatsApp, email, push), goes through MessageGateway.dispatch: sign-in and reset codes and invites today
// (auth/otp-sender.ts GatewayOtpSender), the platform's test message, and the circulars, reminders and notifications
// of later prompts. Nothing else may reach a transport (messaging-boundary.test.ts scans the source).
//
// For each message the gateway loads the school's policy (its lifecycle state, training flag and UAT whitelist, read
// as that school through RLS), and:
//   - a school in test mode (UAT, Handover, any training sandbox; shared/uat.ts testModeOf) gets only whitelisted
//     recipients delivered; everyone else is recorded as `suppressed_uat` and never reaches a transport;
//   - any other school gets everything delivered;
// then writes one message_log row per message (recipient masked, no content) in the school, after the delivery
// attempts, so the row says what really happened (delivered, suppressed or failed).
//
// The scope is explicit and checked here, not trusted:
//   - { schools: [one] }: the usual case; the only one allowed for anything but a sign-in or reset code.
//   - { schools: [several] }: a sign-in or reset code for a person tied to several schools (a parent at the root
//     address): delivered if any of them would deliver it, and logged in each.
//   - { unscoped: 'root_password_reset' }: a staff password reset asked for at the root address, where no school can
//     be named. Only reset codes; delivered (the person asked for their own reset) and written to the server log only.
//     messaging-boundary.test.ts allows it in auth/otp-sender.ts alone.
// A test message (purpose test_message) must find every school in test mode when it is dispatched, or nothing is sent:
// the platform's check before it can't race a school going live.
import { sql } from 'drizzle-orm'
import {
  outboundDecision,
  testModeOf,
  type MessageChannel,
  type MessagePurpose,
  type MessageStatus,
  type Recipient,
  type TestMode,
  type Whitelist,
} from '@shared/uat'
import { isLifecycleState } from '@shared/lifecycle'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import { maskAddress, maskForLog } from './mask'
import type { Transport } from './transports'

export interface OutboundMessage {
  channel: MessageChannel
  /** The channel's address: an E.164 phone (sms, whatsapp), an email address, or a push address. */
  to: string
  /** Who it is for, matched against the whitelist: the phone and email (for push, the person's). */
  recipient: Recipient
  purpose: MessagePurpose
  code?: string
  link?: string
  text?: string
  schoolName?: string
}

export type SendScope = { schools: readonly [string, ...string[]] } | { unscoped: 'root_password_reset' }

export interface SendOptions {
  scope: SendScope
  /** Groups the rows of one send in message_log (the platform's test message). */
  batchId?: string
}

/** The scope doesn't fit the messages (a wiring bug), or a test message found a school not in test mode. */
export class OutboundRefusedError extends Error {
  override name = 'OutboundRefusedError'
}

const AUTH_PURPOSES: readonly MessagePurpose[] = ['sign_in_code', 'reset_code']

export interface SendResult {
  delivered: number
  suppressed: number
  failed: number
  /** Each school's test mode when the message was handled. */
  testModes: Record<string, TestMode | null>
}

interface SchoolPolicy {
  schoolId: string
  testMode: TestMode | null
  whitelist: Whitelist
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Rows per INSERT into message_log (9 parameters each, well under Postgres's 65,535). */
const LOG_CHUNK = 500

export class MessageGateway {
  private readonly inFlight = new Set<Promise<unknown>>()

  constructor(private readonly deps: { db: Database; transport: Transport; log: Logger; now: () => Date }) {}

  /** Sends (or suppresses) each message and logs what happened. Never throws for a failed delivery. */
  dispatch(messages: readonly OutboundMessage[], options: SendOptions): Promise<SendResult> {
    const sending = this.dispatchNow(messages, options)
    const tracked = sending.catch(() => undefined)
    this.inFlight.add(tracked)
    void tracked.finally(() => this.inFlight.delete(tracked))
    return sending
  }

  /**
   * Resolves once every send started so far has finished (delivered, suppressed or failed, and logged). Sign-in doesn't
   * await its sends (the response must not reveal them); tests and graceful shutdown wait here instead.
   */
  async idle(): Promise<void> {
    while (this.inFlight.size) await Promise.all(this.inFlight)
  }

  private async dispatchNow(messages: readonly OutboundMessage[], options: SendOptions): Promise<SendResult> {
    const { scope } = options
    if ('unscoped' in scope) {
      if (scope.unscoped !== 'root_password_reset' || messages.some((m) => m.purpose !== 'reset_code')) {
        throw new OutboundRefusedError('only a reset code may go out without a school')
      }
    } else if (!Array.isArray(scope.schools) || scope.schools.length === 0) {
      throw new OutboundRefusedError('a message needs its school')
    }
    const schoolIds = 'schools' in scope ? [...new Set(scope.schools)] : []
    if (schoolIds.length > 1 && messages.some((m) => !AUTH_PURPOSES.includes(m.purpose))) {
      throw new OutboundRefusedError('only sign-in and reset codes may name several schools')
    }
    const policies = await Promise.all(schoolIds.map((id) => this.policyOf(id)))
    // Checked now, against the state read for this very dispatch: a test message never reaches a school that isn't in
    // test mode, even if it went live after the platform planned the message.
    if (messages.some((m) => m.purpose === 'test_message') && policies.some((p) => p.testMode === null)) {
      throw new OutboundRefusedError('a test message goes only to a school in test mode')
    }
    const result: SendResult = {
      delivered: 0,
      suppressed: 0,
      failed: 0,
      testModes: Object.fromEntries(policies.map((p) => [p.schoolId, p.testMode])),
    }
    const outcomes: { message: OutboundMessage; status: MessageStatus }[] = []
    for (const message of messages) {
      // Unscoped (a root-address reset, checked above): delivered. Otherwise any school that would deliver it.
      const deliver =
        policies.length === 0 ||
        policies.some(
          (p) => outboundDecision(p.testMode, p.whitelist, message.channel, message.recipient) === 'deliver',
        )
      let status: MessageStatus = 'suppressed_uat'
      if (deliver) {
        try {
          await this.deps.transport.transmit({
            channel: message.channel,
            to: message.to,
            purpose: message.purpose,
            code: message.code,
            link: message.link,
            text: message.text,
            schoolName: message.schoolName,
          })
          status = 'delivered'
        } catch (error) {
          status = 'failed'
          this.deps.log.error(
            { err: error, channel: message.channel, recipient: maskForLog(message.to), purpose: message.purpose },
            'outbound message failed',
          )
        }
      } else {
        this.deps.log.info(
          { channel: message.channel, recipient: maskForLog(message.to), purpose: message.purpose },
          'outbound message suppressed: the school is in test mode and the recipient is not on its whitelist',
        )
      }
      if (status === 'delivered') result.delivered++
      else if (status === 'failed') result.failed++
      else result.suppressed++
      outcomes.push({ message, status })
    }
    for (const policy of policies) await this.record(policy, outcomes, options.batchId ?? null)
    return result
  }

  /** The school's policy, read as the school itself (RLS: its own row only). */
  private async policyOf(schoolId: string): Promise<SchoolPolicy> {
    const row = await withSchool(this.deps.db, schoolId, async ({ tx }) => {
      const { rows } = await tx.execute<{
        lifecycle_state: string
        is_training: boolean
        uat_whitelist: { phones?: unknown; emails?: unknown } | null
      }>(sql`SELECT lifecycle_state, is_training, uat_whitelist FROM schools WHERE id = ${schoolId}`)
      return rows[0]
    })
    // An unknown school can't be checked: fail closed (deliver nothing, log nothing anywhere it could leak).
    if (!row || !isLifecycleState(row.lifecycle_state)) {
      throw new Error(`message gateway: no such school ${schoolId}`)
    }
    return {
      schoolId,
      testMode: testModeOf(row.lifecycle_state, row.is_training),
      whitelist: { phones: strings(row.uat_whitelist?.phones), emails: strings(row.uat_whitelist?.emails) },
    }
  }

  private async record(
    policy: SchoolPolicy,
    outcomes: readonly { message: OutboundMessage; status: MessageStatus }[],
    batchId: string | null,
  ): Promise<void> {
    if (!outcomes.length) return
    const at = this.deps.now()
    await withSchool(this.deps.db, policy.schoolId, async ({ tx, schoolId }) => {
      for (let i = 0; i < outcomes.length; i += LOG_CHUNK) {
        const rows = outcomes.slice(i, i + LOG_CHUNK).map(
          ({ message, status }) =>
            sql`(${uuidv7(at.getTime())}::uuid, ${schoolId}::uuid, ${at.toISOString()}::timestamptz, ${message.channel},
                 ${message.purpose}, ${maskAddress(message.to)}, ${status}, ${policy.testMode}, ${batchId}::uuid)`,
        )
        await tx.execute(sql`
          INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, test_mode,
                                   batch_id)
          VALUES ${sql.join(rows, sql`, `)}`)
      }
    })
  }
}
