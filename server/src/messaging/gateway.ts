// THE OUTBOUND MESSAGE GATEWAY (Prompt 11; PRD COM-5, PLAT-3; costs and caps Prompt 21, COM-3, COM-4). Every message
// the server sends to a person, on every channel (SMS, WhatsApp, email, push), goes through MessageGateway.dispatch:
// sign-in and reset codes and invites (auth/otp-sender.ts GatewayOtpSender), the platform's test message, pushes
// (notifications/push.ts), and the circulars and reminders of later prompts. Nothing else may reach a transport
// (messaging-boundary.test.ts scans the source).
//
// For each message the gateway loads the school's policy (its lifecycle state, training flag, UAT whitelist, paid
// channels, monthly cap and markup, read as that school through RLS), then, in order:
//   1. the channel: a school's own message (anything but a code or an invite) goes only on a channel the school has
//      (shared/uat.ts routeMessage: a paid channel that is off falls back to email, else suppressed_channel_off);
//   2. the UAT guard: a school in test mode (UAT, Handover, any training sandbox) delivers only to its whitelist;
//      everyone else is suppressed_uat and never reaches a transport;
//   3. the staging guard (Prompt 21): on staging, a LIVE transport (a wired SMS, WhatsApp or email adapter; not the
//      logging stub, not push) delivers only to the deployment's OUTBOUND_ALLOWLIST; anyone else is
//      suppressed_staging, whatever the school's state;
//   4. the monthly cap (Prompt 21), for a paid school message (SMS or WhatsApp; never a code or an invite): the
//      transport's quote plus the school's markup is the message's billed estimate, and it goes only while it fits
//      (shared/messaging.ts capAllowsSend: spent < cap and spent + estimate <= cap); otherwise suppressed_cap. Push and
//      in-app always go, so at 100% the school is on "push only". The spend is the IST month's SUM(billed_paise) from
//      message_log plus what this dispatch has billed so far, so a batch never overshoots. A dispatch with paid school
//      messages holds a per-school advisory lock in one transaction from reading the spend to writing its rows, so two
//      dispatches at once can't both spend the last of the cap. When the month reaches 80% of the cap, the school's
//      admins get one in-app warning per month (costs.ts warnCapReached);
// then it writes one message_log row per message (recipient masked and hashed, no content) in the school, after the
// delivery attempts, so the row says what really happened: the status, the template, the provider and its message id
// (for delivery callbacks), the provider's cost, and for a paid school message the markup and the billed amount
// (cost × (1 + markup), rounded half up: shared/messaging.ts billedPaise).
//
// Templates (Prompt 21): a message may name a platform template (shared/messaging.ts TEMPLATE_KEYS) with its
// variables; the gateway resolves it in the message's language (English when that language has none) from
// platform_message_templates, and the SMS and WhatsApp adapters send the template (DLT id, WhatsApp name), never free
// text. The logging stub logs as before.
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
//     address): delivered if any of them would deliver it, and logged in each (the provider's cost on the first
//     school's row only, so the platform's cost is counted once).
//   - { unscoped: 'root_password_reset' }: a staff password reset asked for at the root address, where no school can
//     be named. Only reset codes; delivered (the person asked for their own reset) and written to the server log only.
//     messaging-boundary.test.ts allows it in auth/otp-sender.ts alone.
// A test message (purpose test_message) must find every school in test mode when it is dispatched, or nothing is sent:
// the platform's check before it can't race a school going live.
import { sql } from 'drizzle-orm'
import { billedPaise, capAllowsSend, capWarningDue, type TemplateKey } from '@shared/messaging'
import {
  MESSAGE_STATUSES,
  isPaidChannel,
  isSystemMessage,
  outboundDecision,
  recipientWhitelisted,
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
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import { paidSpendThisMonth, warnCapReached } from './costs'
import { maskAddress, maskForLog, maskPushAddress, messagingKeys, recipientHash } from './mask'
import { loadTemplates, resolveTemplate, type ResolvedTemplate } from './templates'
import {
  DeliveryGoneError,
  DeliveryRefusedError,
  type PushTarget,
  type TransmitReceipt,
  type Transmission,
  type Transport,
} from './transports'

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
  /** The platform template it goes as (SMS and WhatsApp need one), with its variables. */
  template?: { key: TemplateKey; vars: Record<string, string> }
  /** The person's language for the template (en, hi, kn; anything else is English). */
  language?: string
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
  /** What this dispatch billed the school (paise; paid school messages only). */
  billedPaise: number
}

interface SchoolPolicy {
  schoolId: string
  testMode: TestMode | null
  whitelist: Whitelist
  /** The paid channels the school switched on (sms, whatsapp). */
  channels: MessageChannel[]
  capPaise: number
  markupPct: number
}

/** One message's fate, as message_log records it. */
interface Outcome {
  message: OutboundMessage
  status: MessageStatus
  template?: ResolvedTemplate
  receipt?: TransmitReceipt
  /** Paid school messages only: the markup applied and the amount billed. */
  markupPct?: number
  billedPaise?: number
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Pushes in flight at once in one dispatch: each push service call may take up to its timeout. */
const PUSH_CONCURRENCY = 8

/** Rows per INSERT into message_log (16 parameters each, well under Postgres's 65,535). */
const LOG_CHUNK = 500

/** The largest cost one message may report (₹10,00,000): anything larger is a provider bug, recorded as the quote. */
const MAX_COST_PAISE = 100_000_000

/** A whole, non-negative paise amount, or the fallback. */
const paise = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_COST_PAISE ? value : fallback

export interface GatewayDeps {
  db: Database
  /** Every channel without a transport of its own (the logging stub). */
  transport: Transport
  /** A channel's own transport (push: web push when configured; SMS, WhatsApp, email: a wired provider). */
  channelTransports?: Partial<Record<MessageChannel, Transport>>
  log: Logger
  now: () => Date
  /** The key message_log.recipient_hash is made with (mask.ts messagingKeys). Tests may leave it out. */
  recipientKey?: Buffer
  /** Staging only (APP_ENV=staging): the addresses a live SMS, WhatsApp or email transport may reach. */
  outboundAllowlist?: Whitelist
}

/** Used only by tests that build a gateway without a key: never in a running server (createMessaging passes one). */
const TEST_RECIPIENT_KEY = messagingKeys('test-only-recipient-key-not-for-any-server').recipient

export class MessageGateway {
  private readonly inFlight = new Set<Promise<unknown>>()

  constructor(private readonly deps: GatewayDeps) {}

  /** Whether a channel has a real provider behind it (not the logging stub). */
  wired(channel: MessageChannel): boolean {
    return this.deps.channelTransports?.[channel]?.live === true
  }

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

  private transportFor(channel: MessageChannel): Transport {
    return this.deps.channelTransports?.[channel] ?? this.deps.transport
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
    // School messages name exactly one school (checked above). Without one, only system messages may go (the scope
    // checks above guarantee it; this keeps a later change from skipping the channel and cap rules silently).
    const school = policies.length === 1 ? policies[0]! : null
    if (!school && messages.some((m) => !isSystemMessage(m.purpose))) {
      throw new OutboundRefusedError('a school message needs exactly one school')
    }
    const keys = [...new Set(messages.flatMap((m) => (m.template ? [m.template.key] : [])))]
    const templates = await loadTemplates(this.deps.db, keys)
    const resolve = (m: OutboundMessage) =>
      m.template ? resolveTemplate(templates, m.template.key, m.language, m.template.vars) : undefined

    const paid = school !== null && messages.some((m) => !isSystemMessage(m.purpose) && isPaidChannel(m.channel))
    if (!paid || !school) {
      const { result, outcomes } = await this.process(messages, policies, school, 0, resolve)
      for (const policy of policies) {
        await withSchool(this.deps.db, policy.schoolId, (s) =>
          this.record(s, policy, outcomes, options.batchId ?? null, policy === policies[0]),
        )
      }
      return result
    }
    // Paid school messages: one transaction under the school's spend lock, from reading the month's spend to writing
    // the rows and the cap warning, so concurrent dispatches see each other's spend.
    return withSchool(this.deps.db, school.schoolId, async (s) => {
      await s.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`messaging-spend:${s.schoolId}`}, 0))`)
      const now = this.deps.now()
      const spentBefore = await paidSpendThisMonth(s, now)
      const { result, outcomes, spent } = await this.process(messages, policies, school, spentBefore, resolve)
      await this.record(s, school, outcomes, options.batchId ?? null, true)
      if (capWarningDue(school.capPaise, spent)) {
        await warnCapReached(s, { capPaise: school.capPaise, spentPaise: spent, now })
      }
      return result
    })
  }

  /** The channel, guards, cap and transports for each message (see the header). Logs nothing to the database. */
  private async process(
    messages: readonly OutboundMessage[],
    policies: readonly SchoolPolicy[],
    school: SchoolPolicy | null,
    spentBefore: number,
    resolve: (m: OutboundMessage) => ResolvedTemplate | undefined,
  ): Promise<{ result: SendResult; outcomes: Outcome[]; spent: number }> {
    const result: SendResult = {
      delivered: 0,
      suppressed: 0,
      failed: 0,
      byStatus: Object.fromEntries(MESSAGE_STATUSES.map((s) => [s, 0])) as Record<MessageStatus, number>,
      testModes: Object.fromEntries(policies.map((p) => [p.schoolId, p.testMode])),
      gone: [],
      failures: [],
      billedPaise: 0,
    }
    const outcomes: Outcome[] = []
    // The month's paid spend so far, plus what this dispatch adds as it goes, so a big batch can't overshoot the cap.
    let spent = spentBefore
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
      const template = resolve(message)
      const transport = this.transportFor(message.channel)
      // 2. The UAT whitelist, on the channel actually used. Unscoped (a root-address reset, checked above): delivered.
      // Otherwise any school that would deliver it.
      const uatAllows =
        policies.length === 0 ||
        policies.some(
          (p) => outboundDecision(p.testMode, p.whitelist, message.channel, message.recipient) === 'deliver',
        )
      // 3. Staging: a real SMS, WhatsApp or email only to the deployment's allowlist.
      const stagingBlocks =
        uatAllows &&
        this.deps.outboundAllowlist !== undefined &&
        transport.live === true &&
        message.channel !== 'push' &&
        !recipientWhitelisted(this.deps.outboundAllowlist, message.channel, message.recipient)
      // 4. The monthly cap, for a paid school message (system messages are the platform's cost).
      const billable = school !== null && !isSystemMessage(message.purpose) && isPaidChannel(message.channel)
      const transmission = toTransmission(message, template)
      const quote = paise(transport.quotePaise?.(transmission), 0)
      const overCap =
        uatAllows &&
        !stagingBlocks &&
        billable &&
        !capAllowsSend(school.capPaise, spent, billedPaise(quote, school.markupPct))
      const deliver = uatAllows && !stagingBlocks && !overCap
      if (deliver && message.channel === 'push') {
        // Pushes go out PUSH_CONCURRENCY at a time (free, never capped: no running spend to keep in order). The outcome
        // keeps the message's place in the log.
        const slot = outcomes.length
        outcomes.push({ message, status: 'failed', template })
        const sending: Promise<void> = this.transmitOne(transport, transmission, message, result).then((sent) => {
          outcomes[slot] = { message, status: sent.status, template, receipt: sent.receipt }
          count(sent.status)
        })
        pushes.add(sending)
        void sending.finally(() => pushes.delete(sending))
        if (pushes.size >= PUSH_CONCURRENCY) await Promise.race(pushes)
        continue
      }
      if (deliver) {
        const sent = await this.transmitOne(transport, transmission, message, result)
        const outcome: Outcome = { message, status: sent.status, template, receipt: sent.receipt }
        if (sent.status === 'delivered' && billable) {
          const cost = paise(sent.receipt?.costPaise, quote)
          const billed = billedPaise(cost, school.markupPct)
          outcome.receipt = { provider: sent.receipt?.provider ?? 'log', ...sent.receipt, costPaise: cost }
          outcome.markupPct = school.markupPct
          outcome.billedPaise = billed
          spent += billed
          result.billedPaise += billed
        }
        count(outcome.status)
        outcomes.push(outcome)
        continue
      }
      const status: MessageStatus = !uatAllows
        ? 'suppressed_uat'
        : stagingBlocks
          ? 'suppressed_staging'
          : 'suppressed_cap'
      this.deps.log.info(
        { channel: message.channel, recipient: maskForLog(message.to), purpose: message.purpose },
        status === 'suppressed_cap'
          ? 'outbound message suppressed: the school reached its monthly messaging cap (push and in-app still go)'
          : status === 'suppressed_staging'
            ? 'outbound message suppressed: staging delivers only to OUTBOUND_ALLOWLIST'
            : 'outbound message suppressed: the school is in test mode and the recipient is not on its whitelist',
      )
      count(status)
      outcomes.push({ message, status, template })
    }
    await Promise.all(pushes)
    return { result, outcomes, spent }
  }

  /** Hands one message to its transport. Never throws: a failure is logged and reported in `result`. */
  private async transmitOne(
    transport: Transport,
    transmission: Transmission,
    message: OutboundMessage,
    result: SendResult,
  ): Promise<{ status: MessageStatus; receipt?: TransmitReceipt }> {
    try {
      const receipt = (await transport.transmit(transmission)) ?? undefined
      return { status: 'delivered', receipt }
    } catch (error) {
      const gone = error instanceof DeliveryGoneError
      if (gone) result.gone.push(message.to)
      else
        result.failures.push({ to: message.to, tag: message.tag, transient: !(error instanceof DeliveryRefusedError) })
      // The error's name and message only: transports keep addresses, codes and texts out of them.
      this.deps.log[gone ? 'info' : 'error'](
        {
          err: { name: (error as Error)?.name, message: (error as Error)?.message },
          channel: message.channel,
          recipient: maskForLog(message.to),
          purpose: message.purpose,
        },
        'outbound message failed',
      )
      return { status: 'failed' }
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
        messaging_markup_pct: number
      }>(sql`SELECT lifecycle_state, is_training, uat_whitelist, messaging_channels, messaging_cap_paise,
                    messaging_markup_pct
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
      markupPct: Number(row.messaging_markup_pct),
    }
  }

  /**
   * Writes the outcomes to the school's message_log. `primary`: this school's rows carry the provider's cost (a code
   * logged at several schools is paid for once). Billing applies only to the one school a paid message names.
   */
  private async record(
    { tx, schoolId }: SchoolScope,
    policy: SchoolPolicy,
    outcomes: readonly Outcome[],
    batchId: string | null,
    primary: boolean,
  ): Promise<void> {
    if (!outcomes.length) return
    const at = this.deps.now()
    const key = this.deps.recipientKey ?? TEST_RECIPIENT_KEY
    for (let i = 0; i < outcomes.length; i += LOG_CHUNK) {
      const rows = outcomes.slice(i, i + LOG_CHUNK).map(({ message, status, template, receipt, ...bill }) => {
        const delivered = status === 'delivered'
        const cost = delivered && primary ? paise(receipt?.costPaise, 0) : 0
        return sql`(${uuidv7(at.getTime())}::uuid, ${schoolId}::uuid, ${at.toISOString()}::timestamptz,
                 ${message.channel}, ${message.purpose},
                 ${message.channel === 'push' ? maskPushAddress(message.to) : maskAddress(message.to)},
                 ${status}, ${policy.testMode}, ${batchId}::uuid, ${template?.id ?? null}::uuid,
                 ${recipientHash(key, message.to)}, ${delivered ? (receipt?.provider ?? null) : null},
                 ${delivered ? (receipt?.providerMessageId ?? null) : null}, ${cost},
                 ${bill.markupPct ?? null}::smallint, ${bill.billedPaise ?? 0})`
      })
      await tx.execute(sql`
        INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, test_mode,
                                 batch_id, template_id, recipient_hash, provider, provider_message_id,
                                 provider_cost_paise, markup_pct, billed_paise)
        VALUES ${sql.join(rows, sql`, `)}`)
    }
  }
}

/** What a transport is handed: the message (never the whitelist or the recipient's other addresses) and its template. */
function toTransmission(message: OutboundMessage, template: ResolvedTemplate | undefined): Transmission {
  return {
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
    ...(template ? { template } : {}),
  }
}
