// THE OUTBOUND MESSAGE GATEWAY (Prompt 11; PRD COM-5, PLAT-3). Every message the server sends to a person, on every
// channel (SMS, WhatsApp, email, push), goes through MessageGateway.dispatch: sign-in and reset codes and invites today
// (auth/otp-sender.ts GatewayOtpSender), the platform's test message, and the circulars, reminders and notifications
// of later prompts. Nothing else may reach a transport (messaging-boundary.test.ts scans the source).
//
// For each message the gateway loads the school's policy (its lifecycle state, training flag, UAT whitelist, paid
// channels and monthly cap, read as that school through RLS). A school's own message (anything but a code or an
// invite) first goes only on a channel the school has (shared/uat.ts routeMessage: a paid channel that is off falls
// back to email, else suppressed_channel_off) and stops at the monthly cap (suppressed_cap); then, for every message:
//   - a school in test mode (UAT, Handover, any training sandbox; shared/uat.ts testModeOf) gets only whitelisted
//     recipients delivered; everyone else is recorded as `suppressed_uat` and never reaches a transport;
//   - any other school gets everything delivered;
// then writes one message_log row per message (recipient masked, no content) in the school, after the delivery
// attempts, so the row says what really happened (delivered, suppressed or failed).
//
// Push (Prompt 15) is a channel like the others: a school message on it is always allowed (push is free, never paid,
// never capped), the UAT whitelist applies to the person behind the device (their phone or email), and it is logged.
// Its address (`to`) is the push subscription's id, and `push` carries the subscription itself for the transport. A
// subscription the push service says is gone (404, 410) is logged as failed and returned in SendResult.gone, so the
// sender deletes it (src/notifications/push.ts).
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
  MESSAGE_STATUSES,
  capAllows,
  isPaidChannel,
  isSystemMessage,
  outboundDecision,
  routeMessage,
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
import { maskAddress, maskForLog, maskPushAddress } from './mask'
import { DeliveryGoneError, DeliveryRefusedError, type PushTarget, type Transport } from './transports'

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
  /** Push: the notification's title (text is its body, link the app path it opens). */
  title?: string
  /** Push: the notification id, so a repeat replaces the one on screen. */
  tag?: string
  /** Push: the subscription to deliver to (to is its id). */
  push?: PushTarget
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
  /** All suppressions; by reason in `byStatus`. */
  suppressed: number
  failed: number
  byStatus: Record<MessageStatus, number>
  /** Each school's test mode when the message was handled. */
  testModes: Record<string, TestMode | null>
  /** Addresses the channel says no longer exist (dead push subscriptions, by id): the sender deletes them. */
  gone: string[]
  /**
   * Every other failed delivery (address and push tag). `transient`: worth trying again later (a timeout, network
   * error, 429 or 5xx); false when the channel refused it for good (DeliveryRefusedError).
   */
  failures: { to: string; tag: string | undefined; transient: boolean }[]
}

interface SchoolPolicy {
  schoolId: string
  testMode: TestMode | null
  whitelist: Whitelist
  /** The paid channels the school switched on (sms, whatsapp). */
  channels: MessageChannel[]
  capPaise: number
}

/**
 * What the school has spent on paid messages this month, in paise.
 * TODO(Prompt 22, messaging costs): sum the month's provider cost from the per-send cost log. Nothing records a cost
 * yet (only the log transport exists), so this is 0 and only a zero cap stops paid sends.
 */
async function paidSpendThisMonthPaise(_policy: SchoolPolicy): Promise<number> {
  return 0
}

/**
 * What one paid message will cost, in paise, added to the running spend as a dispatch sends.
 * TODO(Prompt 22): the provider's price per channel (and per SMS segment), with the school's markup.
 */
function estimatedCostPaise(_message: OutboundMessage): number {
  return 0
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Pushes in flight at once in one dispatch: each push service call may take up to its timeout. */
const PUSH_CONCURRENCY = 8

/** Rows per INSERT into message_log (9 parameters each, well under Postgres's 65,535). */
const LOG_CHUNK = 500

export class MessageGateway {
  private readonly inFlight = new Set<Promise<unknown>>()

  constructor(
    private readonly deps: {
      db: Database
      /** Every channel without a transport of its own. */
      transport: Transport
      /** A channel's own transport (push: web push when configured). */
      channelTransports?: Partial<Record<MessageChannel, Transport>>
      log: Logger
      now: () => Date
    },
  ) {}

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
      byStatus: Object.fromEntries(MESSAGE_STATUSES.map((s) => [s, 0])) as Record<MessageStatus, number>,
      testModes: Object.fromEntries(policies.map((p) => [p.schoolId, p.testMode])),
      gone: [],
      failures: [],
    }
    const outcomes: { message: OutboundMessage; status: MessageStatus }[] = []
    // School messages name exactly one school (checked above). Without one, only system messages may go (the scope
    // checks above guarantee it; this keeps a later change from skipping the channel and cap rules silently).
    const school = policies.length === 1 ? policies[0]! : null
    if (!school && messages.some((m) => !isSystemMessage(m.purpose))) {
      throw new OutboundRefusedError('a school message needs exactly one school')
    }
    // The month's paid spend so far, plus what this dispatch adds as it goes, so a big batch can't overshoot the cap.
    let spent = school ? await paidSpendThisMonthPaise(school) : 0
    // One message per routed address: two people whose paid channel falls back to the same email get it once.
    const routedTo = new Set<string>()
    const count = (status: MessageStatus) => {
      result.byStatus[status]++
      if (status === 'delivered') result.delivered++
      else if (status === 'failed') result.failed++
      else result.suppressed++
    }
    const pushes = new Set<Promise<void>>()
    for (const original of messages) {
      // 1. The channel: a school message uses only channels the school has (system messages keep theirs).
      const routed = school ? routeMessage(original, school.channels) : { channel: original.channel, to: original.to }
      if (!routed) {
        this.deps.log.info(
          { channel: original.channel, recipient: maskForLog(original.to), purpose: original.purpose },
          'outbound message suppressed: the school has this paid channel off and the person has no email',
        )
        count('suppressed_channel_off')
        outcomes.push({ message: original, status: 'suppressed_channel_off' })
        continue
      }
      // A push is one item to one device: two items (two children absent) to the same device are two pushes.
      const key = `${routed.channel}:${routed.to.toLowerCase()}${routed.channel === 'push' ? `:${original.tag ?? ''}` : ''}`
      if (school && !isSystemMessage(original.purpose) && routedTo.has(key)) continue
      routedTo.add(key)
      const message: OutboundMessage = { ...original, channel: routed.channel, to: routed.to }
      // 2. The UAT whitelist, on the channel actually used. Unscoped (a root-address reset, checked above): delivered.
      // Otherwise any school that would deliver it.
      const deliver =
        policies.length === 0 ||
        policies.some(
          (p) => outboundDecision(p.testMode, p.whitelist, message.channel, message.recipient) === 'deliver',
        )
      // 3. The monthly cap, for a paid school message (system messages are the platform's cost).
      const overCap =
        deliver &&
        school !== null &&
        !isSystemMessage(message.purpose) &&
        isPaidChannel(message.channel) &&
        !capAllows(school.capPaise, spent)
      let status: MessageStatus = overCap ? 'suppressed_cap' : 'suppressed_uat'
      if (deliver && !overCap && message.channel === 'push') {
        // Pushes go out PUSH_CONCURRENCY at a time (free, never capped: no running spend to keep in order). The outcome
        // keeps the message's place in the log.
        const slot = outcomes.length
        outcomes.push({ message, status: 'failed' })
        const sending: Promise<void> = this.transmitOne(message, result).then((sent) => {
          outcomes[slot] = { message, status: sent }
          count(sent)
        })
        pushes.add(sending)
        void sending.finally(() => pushes.delete(sending))
        if (pushes.size >= PUSH_CONCURRENCY) await Promise.race(pushes)
        continue
      }
      if (deliver && !overCap) {
        status = await this.transmitOne(message, result)
        if (status === 'delivered' && school && !isSystemMessage(message.purpose) && isPaidChannel(message.channel)) {
          spent += estimatedCostPaise(message)
        }
      } else {
        this.deps.log.info(
          { channel: message.channel, recipient: maskForLog(message.to), purpose: message.purpose },
          overCap
            ? 'outbound message suppressed: the school reached its monthly messaging cap'
            : 'outbound message suppressed: the school is in test mode and the recipient is not on its whitelist',
        )
      }
      count(status)
      outcomes.push({ message, status })
    }
    await Promise.all(pushes)
    for (const policy of policies) await this.record(policy, outcomes, options.batchId ?? null)
    return result
  }

  /** Hands one message to its channel's transport. Never throws: a failure is logged and reported in `result`. */
  private async transmitOne(message: OutboundMessage, result: SendResult): Promise<MessageStatus> {
    try {
      const transport = this.deps.channelTransports?.[message.channel] ?? this.deps.transport
      await transport.transmit({
        channel: message.channel,
        to: message.to,
        purpose: message.purpose,
        code: message.code,
        link: message.link,
        text: message.text,
        title: message.title,
        tag: message.tag,
        push: message.push,
        schoolName: message.schoolName,
      })
      return 'delivered'
    } catch (error) {
      const gone = error instanceof DeliveryGoneError
      if (gone) result.gone.push(message.to)
      else
        result.failures.push({ to: message.to, tag: message.tag, transient: !(error instanceof DeliveryRefusedError) })
      this.deps.log[gone ? 'info' : 'error'](
        { err: error, channel: message.channel, recipient: maskForLog(message.to), purpose: message.purpose },
        'outbound message failed',
      )
      return 'failed'
    }
  }

  /** The school's policy, read as the school itself (RLS: its own row only). */
  private async policyOf(schoolId: string): Promise<SchoolPolicy> {
    const row = await withSchool(this.deps.db, schoolId, async ({ tx }) => {
      const { rows } = await tx.execute<{
        lifecycle_state: string
        is_training: boolean
        uat_whitelist: { phones?: unknown; emails?: unknown } | null
        messaging_channels: string[] | null
        messaging_cap_paise: string | number
      }>(sql`SELECT lifecycle_state, is_training, uat_whitelist, messaging_channels, messaging_cap_paise
               FROM schools WHERE id = ${schoolId}`)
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
      channels: (row.messaging_channels ?? []).filter((c): c is MessageChannel => c === 'sms' || c === 'whatsapp'),
      capPaise: Number(row.messaging_cap_paise),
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
                 ${message.purpose}, ${message.channel === 'push' ? maskPushAddress(message.to) : maskAddress(message.to)},
                 ${status}, ${policy.testMode}, ${batchId}::uuid)`,
        )
        await tx.execute(sql`
          INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, test_mode,
                                   batch_id)
          VALUES ${sql.join(rows, sql`, `)}`)
      }
    })
  }
}
