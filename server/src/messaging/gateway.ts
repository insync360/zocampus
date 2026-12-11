// THE OUTBOUND MESSAGE GATEWAY (Prompt 11; PRD COM-5, PLAT-3; costs and caps Prompt 21, COM-3, COM-4). Every message
// the server sends to a person, on every channel (SMS, WhatsApp, email, push), goes through MessageGateway.dispatch:
// sign-in and reset codes and invites (auth/otp-sender.ts GatewayOtpSender), the platform's test message, pushes
// (notifications/push.ts), and the circulars and reminders of later prompts. Nothing else may reach a transport
// (messaging-boundary.test.ts scans the source).
//
// For each message the gateway loads the school's policy (its lifecycle state, training flag, UAT whitelist, paid
// channels, monthly cap and markup, read as that school through RLS), then, in order:
//   1. the channel: a school's own message (anything but a code or an invite) goes only on a channel the school has
//      (shared/uat.ts routeMessage: a paid channel that is off falls back to email, else suppressed_channel_off). A
//      wired SMS or WhatsApp adapter needs a registered template; a message without one goes by email when the person
//      has one, else suppressed_channel_off;
//   2. the UAT guard: a school in test mode (UAT, Handover, any training sandbox) delivers only to its whitelist;
//      everyone else is suppressed_uat and never reaches a transport. For SMS, WhatsApp and email it checks the address
//      the message really goes to; for push, the person behind the device (outcome.ts guardedRecipient);
//   2a. consent (Prompt 35, CMP-1): a paid school message (SMS or WhatsApp; never a code or an invite) to a guardian
//      goes only if that guardian has agreed to the channel (src/privacy/consents.ts: no answer, declined and
//      withdrawn all mean no). Otherwise it is suppressed_consent, before the cap, so it reserves no spend. Push and
//      in-app notices are the app itself and always go. A phone that is no guardian's is not held to it;
//   3. the staging guard (Prompt 21): on staging, a LIVE transport (a wired SMS, WhatsApp or email adapter; not the
//      logging stub) delivers only to the deployment's OUTBOUND_ALLOWLIST; anyone else is suppressed_staging, whatever
//      the school's state. Push is not held to it: it reaches only devices that subscribed while signed in to staging
//      (testers' own), and Prompt 15's staging check pushes to a demo parent (docs/backend/messaging.md, open question);
//   4. the monthly cap (Prompt 21), for a paid school message (SMS or WhatsApp; never a code or an invite): the
//      transport's quote plus the school's markup is the message's billed estimate, and it goes only while it fits
//      (shared/messaging.ts capAllowsSend: spent < cap and spent + estimate <= cap); otherwise suppressed_cap. Push and
//      in-app always go, so at 100% the school is on "push only". A message is never billed more than the estimate the
//      cap approved (a provider reporting more is logged; the platform absorbs the difference), so the cap holds.
//      Reserve, then send: a dispatch with paid school messages takes the school's advisory lock in a SHORT
//      transaction, reads the month's spend (message_log plus live holds, costs.ts), decides every message, writes one
//      hold for its billed estimates and commits. It sends outside any transaction (each hand-over with a timeout),
//      then a second short transaction writes the message_log rows and releases the hold. Concurrent dispatches see
//      each other's holds, nothing waits on a provider while holding a connection, and a dispatch that dies between
//      the two leaves a hold that expires (the cap errs towards stopping). When the month reaches 80% of the cap, the
//      school's admins get one in-app warning per month (costs.ts warnCapReached);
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
import { paidChannelsWithoutConsent } from '../privacy/consents'
import { holdSpend, paidSpendThisMonth, releaseHold, warnCapReached } from './costs'
import { maskAddress, maskForLog, maskPushAddress, recipientHash } from './mask'
import {
  MAX_MESSAGE_COST_PAISE,
  cleanReceipt,
  guardedRecipient,
  hasRegisteredTemplate,
  paiseOr,
  toTransmission,
  withTimeout,
} from './outcome'
import { loadTemplates, resolveTemplate, type ResolvedTemplate } from './templates'
import {
  DeliveryGoneError,
  DeliveryRefusedError,
  type FcmTarget,
  type PushTarget,
  type TransmitReceipt,
  type Transmission,
  type Transport,
} from './transports'

export interface OutboundMessage {
  channel: MessageChannel
  /** The channel's address: an E.164 phone (sms, whatsapp), an email address, or a push address. */
  to: string
  /** Who it is for: the phone and email (for push, the person's, which the whitelist is checked against). */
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
  /** Push: an app install's FCM token, in place of `push` (to is the device row's id). */
  fcm?: FcmTarget
  schoolName?: string
  /** The platform template it goes as (SMS and WhatsApp need one), with its variables. */
  template?: { key: TemplateKey; vars: Record<string, string> }
  /** The person's language for the template (en, hi, kn, te; anything else is English). */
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
   * error, 429 or 5xx); false when the channel refused it for good (DeliveryRefusedError). `recipientRefused`: the
   * channel refused this address itself (DeliveryRefusedError reason 'recipient'), not the platform's setup.
   */
  failures: { to: string; tag: string | undefined; transient: boolean; recipientRefused?: boolean }[]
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

/** One message as planned: suppressed (with why), or to send (with its transport and, if billable, its estimate). */
interface Planned {
  message: OutboundMessage
  status: MessageStatus | 'send'
  template?: ResolvedTemplate
  transport?: Transport
  transmission?: Transmission
  quotePaise: number
  /** Paid school messages only: the billed amount the cap approved (the most it may be billed). */
  estimatePaise?: number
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

const NO_PHONES: ReadonlySet<string> = new Set()

/** The phones a batch's paid school messages go to (the address, and the person's phone when it differs). */
function paidPhones(messages: readonly OutboundMessage[]): string[] {
  const phones = new Set<string>()
  for (const m of messages) {
    if (isSystemMessage(m.purpose) || !isPaidChannel(m.channel)) continue
    phones.add(m.to)
    if (m.recipient.phone) phones.add(m.recipient.phone)
  }
  return [...phones]
}

/** Pushes in flight at once in one dispatch: each push service call may take up to its timeout. */
const PUSH_CONCURRENCY = 8

/** Rows per INSERT into message_log (16 parameters each, well under Postgres's 65,535). */
const LOG_CHUNK = 500

/** How often the log of a dispatch that already sent is tried before it is given up (and logged). */
const SETTLE_ATTEMPTS = 3
const SETTLE_BACKOFF_MS = 500

/** How long a dispatch waits for another's spend lock (only ever held for a few short statements). */
const SPEND_LOCK_TIMEOUT = '5s'

export interface GatewayDeps {
  db: Database
  /** Every channel without a transport of its own (the logging stub). */
  transport: Transport
  /** A channel's own transport (push: web push when configured; SMS, WhatsApp, email: a wired provider). */
  channelTransports?: Partial<Record<MessageChannel, Transport>>
  /** The push channel's transport for app devices (a message with `fcm`): FCM when configured, else the logging stub. */
  fcmTransport?: Transport
  log: Logger
  now: () => Date
  /** The key message_log.recipient_hash is made with (mask.ts messagingKeys, derived from AUTH_SECRET). */
  recipientKey: Buffer
  /** Staging only (APP_ENV=staging): the addresses a live SMS, WhatsApp or email transport may reach. */
  outboundAllowlist?: Whitelist
}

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

  private transportFor(channel: MessageChannel, fcm?: FcmTarget): Transport {
    // An app device's push never goes to web push: FCM when configured, otherwise the logging stub.
    if (channel === 'push' && fcm) return this.deps.fcmTransport ?? this.deps.transport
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
    const batchId = options.batchId ?? null
    // One instant for the whole dispatch: the month it is checked against is the month its rows are logged in.
    const now = this.deps.now()

    const paid = school !== null && messages.some((m) => !isSystemMessage(m.purpose) && isPaidChannel(m.channel))
    if (!paid || !school) {
      const plan = this.plan(messages, policies, school, 0, resolve, NO_PHONES)
      const { result, outcomes } = await this.handOver(plan, policies)
      for (const policy of policies) {
        await withSchool(this.deps.db, policy.schoolId, (s) =>
          this.record(s, policy, outcomes, batchId, policy === policies[0], now),
        )
      }
      return result
    }
    // Paid school messages. 1: under the school's spend lock, a short transaction decides and reserves.
    const { plan, holdId } = await withSchool(this.deps.db, school.schoolId, async (s) => {
      await this.lockSpend(s)
      const spentBefore = await paidSpendThisMonth(s, now)
      const noConsent = await paidChannelsWithoutConsent(s, paidPhones(messages))
      const planned = this.plan(messages, policies, school, spentBefore, resolve, noConsent)
      const estimate = planned.reduce((n, p) => n + (p.status === 'send' ? (p.estimatePaise ?? 0) : 0), 0)
      // Sequential hand-overs, plus pushes PUSH_CONCURRENCY at a time: the longest the dispatch can take.
      const toSend = planned.filter((p) => p.status === 'send')
      const pushCount = toSend.filter((p) => p.message.channel === 'push').length
      const sends = toSend.length - pushCount + Math.ceil(pushCount / PUSH_CONCURRENCY)
      return { plan: planned, holdId: await holdSpend(s, estimate, now, sends) }
    })
    // 2: the sends, outside any transaction.
    const { result, outcomes } = await this.handOver(plan, policies, school.markupPct)
    // 3: a short transaction logs what happened, releases the hold, and warns at 80%. The messages already went, so a
    // failure here is retried, then logged, never thrown: a caller must not send them again. The hold then stays
    // until it expires (the cap errs towards stopping). The rows' ids are fixed before the first try, so a retry after a
    // commit whose answer was lost writes (and bills) nothing twice.
    const ids = outcomes.map(() => uuidv7(now.getTime()))
    for (let attempt = 1; ; attempt++) {
      try {
        await withSchool(this.deps.db, school.schoolId, async (s) => {
          await this.lockSpend(s)
          await this.record(s, school, outcomes, batchId, true, now, ids)
          if (holdId) await releaseHold(s, holdId)
          const spent = await paidSpendThisMonth(s, now)
          if (capWarningDue(school.capPaise, spent)) {
            await warnCapReached(s, { capPaise: school.capPaise, spentPaise: spent, now })
          }
        })
        break
      } catch (error) {
        if (attempt < SETTLE_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, SETTLE_BACKOFF_MS * attempt))
          continue
        }
        this.deps.log.error(
          {
            err: { name: (error as Error)?.name, message: (error as Error)?.message },
            schoolId: school.schoolId,
            delivered: result.delivered,
            billedPaise: result.billedPaise,
          },
          'message_log rows of a sent dispatch could not be written (its spend hold stays until it expires)',
        )
        break
      }
    }
    return result
  }

  /** The school's spend lock, for this transaction: held only for a few short statements, never across a send. */
  private async lockSpend({ tx, schoolId }: SchoolScope): Promise<void> {
    await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${SPEND_LOCK_TIMEOUT}'`))
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`messaging-spend:${schoolId}`}, 0))`)
  }

  /**
   * What these messages would do if dispatched now, without sending or writing anything (Prompt 22: the console's live
   * recipient count and cost). It runs the dispatch's own plan (the school's channels, its test mode, staging, and the
   * cap against the month's spend so far, holds included), so `billedPaise` is exactly what a dispatch of the same
   * messages would bill while the providers' quotes hold. `perMessagePaise`: what one message on each paid channel
   * bills the school now, or null when the school has that channel off.
   */
  async estimate(
    messages: readonly OutboundMessage[],
    schoolId: string,
    /** A message to price each paid channel with when the batch has none on it (an audience with nobody yet). */
    sample?: OutboundMessage,
  ): Promise<{
    billedPaise: number
    /** The billed estimate by the channel the messages would go on (paise). */
    billedByChannel: Record<MessageChannel, number>
    /** Messages that would go, by the channel they would really go on. */
    sending: Record<MessageChannel, number>
    /** Messages that would not go (suppressed or failed), by status. */
    held: Partial<Record<MessageStatus, number>>
    perMessagePaise: { sms: number | null; whatsapp: number | null }
  }> {
    if ([...messages, ...(sample ? [sample] : [])].some((m) => isSystemMessage(m.purpose))) {
      throw new OutboundRefusedError('only school messages are estimated')
    }
    const school = await this.policyOf(schoolId)
    const keys = [...new Set(messages.flatMap((m) => (m.template ? [m.template.key] : [])))]
    const templates = await loadTemplates(this.deps.db, keys)
    const resolve = (m: OutboundMessage) =>
      m.template ? resolveTemplate(templates, m.template.key, m.language, m.template.vars) : undefined
    const now = this.deps.now()
    const { spent, noConsent } = await withSchool(this.deps.db, schoolId, async (s) => ({
      spent: await paidSpendThisMonth(s, now),
      noConsent: await paidChannelsWithoutConsent(s, paidPhones(messages)),
    }))
    const plan = this.plan(messages, [school], school, spent, resolve, noConsent, true)
    const sending = Object.fromEntries(['sms', 'whatsapp', 'email', 'push'].map((c) => [c, 0])) as Record<
      MessageChannel,
      number
    >
    const held: Partial<Record<MessageStatus, number>> = {}
    const billedByChannel = { ...sending }
    let billed = 0
    for (const p of plan) {
      if (p.status === 'send') {
        sending[p.message.channel]++
        billedByChannel[p.message.channel] += p.estimatePaise ?? 0
        billed += p.estimatePaise ?? 0
      } else {
        held[p.status] = (held[p.status] ?? 0) + 1
      }
    }
    // One message's price on a channel: the first message of the batch that would go on it (its quote can depend on
    // its length), else a one-line sample, as long as the school has the channel.
    const priceOn = (channel: 'sms' | 'whatsapp'): number | null => {
      if (!school.channels.includes(channel)) return null
      const going = plan.find(
        (p) => p.status === 'send' && p.message.channel === channel && p.estimatePaise !== undefined,
      )
      if (going) return going.estimatePaise ?? 0
      const like = messages.find((m) => m.channel === channel) ?? sample ?? messages[0]
      if (!like) return null
      const message: OutboundMessage = { ...like, channel, to: like.recipient.phone ?? like.to }
      const quote = paiseOr(this.transportFor(channel).quotePaise?.(toTransmission(message, resolve(message))) ?? 0, -1)
      return quote < 0 ? null : billedPaise(quote, school.markupPct)
    }
    return {
      billedPaise: billed,
      billedByChannel,
      sending,
      held,
      perMessagePaise: { sms: priceOn('sms'), whatsapp: priceOn('whatsapp') },
    }
  }

  /** The channel, the guards and the cap for each message (see the header). Sends nothing, writes nothing. */
  private plan(
    messages: readonly OutboundMessage[],
    policies: readonly SchoolPolicy[],
    school: SchoolPolicy | null,
    spentBefore: number,
    resolve: (m: OutboundMessage) => ResolvedTemplate | undefined,
    /** "<channel>:<phone>" for each guardian phone without consent to that paid channel (paidChannelsWithoutConsent). */
    noConsent: ReadonlySet<string>,
    /** An estimate: nothing is sent, so suppressions aren't logged. */
    quiet = false,
  ): Planned[] {
    const planned: Planned[] = []
    // The month's committed spend, plus this dispatch's estimates as it goes, so a big batch can't overshoot the cap.
    let spent = spentBefore
    // One message per routed address: two people whose paid channel falls back to the same email get it once.
    const routedTo = new Set<string>()
    const suppress = (message: OutboundMessage, status: MessageStatus, why: string, template?: ResolvedTemplate) => {
      if (!quiet)
        this.deps.log.info(
          { channel: message.channel, recipient: maskForLog(message.to), purpose: message.purpose },
          `outbound message suppressed: ${why}`,
        )
      planned.push({ message, status, template, quotePaise: 0 })
    }
    for (const original of messages) {
      const template = resolve(original)
      // 1. The channel: a school message uses only channels the school has (system messages keep theirs). A wired SMS
      // or WhatsApp adapter can't send without a registered template: such a message goes by email if it can.
      let routed: { channel: MessageChannel; to: string } | null = school
        ? routeMessage(original, school.channels)
        : { channel: original.channel, to: original.to }
      if (routed && this.wired(routed.channel) && !hasRegisteredTemplate(routed.channel, template)) {
        if (isSystemMessage(original.purpose)) {
          // A code or invite keeps its channel: refused for good (failed), so the sender's fallback (WhatsApp → SMS)
          // takes over instead of the code vanishing as "channel off".
          // A code with no template on a wired channel is the platform's setup, not the person: an error to fix.
          this.deps.log.error(
            { channel: routed.channel, purpose: original.purpose },
            'outbound message failed: the wired provider has no registered template for it',
          )
          planned.push({ message: { ...original, ...routed }, status: 'failed', template, quotePaise: 0 })
          continue
        }
        routed = original.recipient.email ? { channel: 'email', to: original.recipient.email } : null
      }
      if (!routed) {
        suppress(original, 'suppressed_channel_off', 'no channel the school has (or no registered template) takes it')
        continue
      }
      // A push is one item to one device: two items (two children absent) to the same device are two pushes.
      const key = `${routed.channel}:${routed.to.toLowerCase()}${routed.channel === 'push' ? `:${original.tag ?? ''}` : ''}`
      if (school && !isSystemMessage(original.purpose) && routedTo.has(key)) continue
      routedTo.add(key)
      const message: OutboundMessage = { ...original, channel: routed.channel, to: routed.to }
      // 2a. Consent: a paid school message to a guardian who has not agreed to the channel never goes.
      if (
        school &&
        !isSystemMessage(message.purpose) &&
        isPaidChannel(message.channel) &&
        noConsent.has(`${message.channel}:${message.to}`)
      ) {
        suppress(message, 'suppressed_consent', 'the guardian has not agreed to messages on this channel', template)
        continue
      }
      const transport = this.transportFor(message.channel, message.fcm)
      const guarded = guardedRecipient(message)
      // 2. The UAT whitelist, on the address actually used. Unscoped (a root-address reset, checked above): delivered.
      // Otherwise any school that would deliver it.
      const uatAllows =
        policies.length === 0 ||
        policies.some((p) => outboundDecision(p.testMode, p.whitelist, message.channel, guarded) === 'deliver')
      if (!uatAllows) {
        suppress(message, 'suppressed_uat', 'the school is in test mode and the recipient is not whitelisted', template)
        continue
      }
      // 3. Staging: a real SMS, WhatsApp or email only to the deployment's allowlist.
      if (
        this.deps.outboundAllowlist !== undefined &&
        transport.live === true &&
        message.channel !== 'push' &&
        !recipientWhitelisted(this.deps.outboundAllowlist, message.channel, guarded)
      ) {
        suppress(message, 'suppressed_staging', 'staging delivers only to OUTBOUND_ALLOWLIST', template)
        continue
      }
      // 4. The monthly cap, for a paid school message (codes and invites are the platform's cost).
      const transmission = toTransmission(message, template)
      const rawQuote = transport.quotePaise?.(transmission) ?? 0
      const quote = paiseOr(rawQuote, -1)
      const billable = school !== null && !isSystemMessage(message.purpose) && isPaidChannel(message.channel)
      if (quote < 0 && billable) {
        // A quote over ₹10 (or not a whole paise amount) is a provider or configuration bug: never send on it.
        if (!quiet)
          this.deps.log.error(
            { channel: message.channel },
            'outbound message failed: the provider quoted an implausible price',
          )
        planned.push({ message, status: 'failed', template, quotePaise: 0 })
        continue
      }
      const item: Planned = {
        message,
        status: 'send',
        template,
        transport,
        transmission,
        quotePaise: Math.max(quote, 0),
      }
      if (school && billable) {
        const estimate = billedPaise(quote, school.markupPct)
        if (!capAllowsSend(school.capPaise, spent, estimate)) {
          suppress(
            message,
            'suppressed_cap',
            'the monthly messaging cap is reached (push and in-app still go)',
            template,
          )
          continue
        }
        spent += estimate
        item.estimatePaise = estimate
      }
      planned.push(item)
    }
    return planned
  }

  /** Hands every planned message to its transport (pushes a few at a time), in order, and prices what went. */
  private async handOver(
    plan: readonly Planned[],
    policies: readonly SchoolPolicy[],
    markupPct?: number,
  ): Promise<{ result: SendResult; outcomes: Outcome[] }> {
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
    const count = (status: MessageStatus) => {
      result.byStatus[status]++
      if (status === 'delivered') result.delivered++
      else if (status === 'failed') result.failed++
      else result.suppressed++
    }
    const pushes = new Set<Promise<void>>()
    for (const item of plan) {
      const { message, template } = item
      if (item.status !== 'send' || !item.transport || !item.transmission) {
        const status: MessageStatus = item.status === 'send' ? 'failed' : item.status
        count(status)
        outcomes.push({ message, status, template })
        continue
      }
      const { transport, transmission } = item
      if (message.channel === 'push') {
        // Pushes go out PUSH_CONCURRENCY at a time (free, never capped). The outcome keeps the message's place.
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
      const sent = await this.transmitOne(transport, transmission, message, result)
      const outcome: Outcome = { message, status: sent.status, template, receipt: sent.receipt }
      if (sent.status === 'delivered') {
        const reported = sent.receipt?.costPaise
        const cost = paiseOr(reported, item.quotePaise)
        if (reported !== undefined && reported !== cost) {
          this.deps.log.warn(
            { channel: message.channel, provider: sent.receipt?.provider, max: MAX_MESSAGE_COST_PAISE },
            'messaging provider reported an implausible cost: its quote is recorded instead',
          )
        }
        outcome.receipt = { provider: 'unknown', ...sent.receipt, costPaise: cost }
        if (item.estimatePaise !== undefined && markupPct !== undefined) {
          // Never more than the cap approved: the school's cap holds even when a provider charges over its quote.
          const billed = Math.min(billedPaise(cost, markupPct), item.estimatePaise)
          if (cost !== item.quotePaise) {
            this.deps.log.warn(
              { channel: message.channel, provider: sent.receipt?.provider, quote: item.quotePaise, cost },
              'messaging provider cost differs from its quote: the school is billed at most the approved estimate',
            )
          }
          outcome.markupPct = markupPct
          outcome.billedPaise = billed
          result.billedPaise += billed
        }
      }
      count(outcome.status)
      outcomes.push(outcome)
    }
    await Promise.all(pushes)
    return { result, outcomes }
  }

  /** Hands one message to its transport, with a timeout. Never throws: a failure is logged and reported in `result`. */
  private async transmitOne(
    transport: Transport,
    transmission: Transmission,
    message: OutboundMessage,
    result: SendResult,
  ): Promise<{ status: MessageStatus; receipt?: TransmitReceipt }> {
    try {
      const receipt = (await withTimeout(transport.transmit(transmission))) ?? undefined
      return { status: 'delivered', receipt }
    } catch (error) {
      const gone = error instanceof DeliveryGoneError
      if (gone) result.gone.push(message.to)
      else
        result.failures.push({
          to: message.to,
          tag: message.tag,
          transient: !(error instanceof DeliveryRefusedError),
          ...(error instanceof DeliveryRefusedError && error.reason === 'recipient' ? { recipientRefused: true } : {}),
        })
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
   * Writes the outcomes to the school's message_log, at the dispatch's instant. `primary`: this school's rows carry the
   * provider's cost (a code logged at several schools is paid for once). Billing applies only to the one school a paid
   * message names. A provider's malformed name or id is left out (outcome.ts cleanReceipt), never failing the insert.
   */
  private async record(
    { tx, schoolId }: SchoolScope,
    policy: SchoolPolicy,
    outcomes: readonly Outcome[],
    batchId: string | null,
    primary: boolean,
    at: Date,
    /** Fixed row ids (a retried write); new ones otherwise. */
    ids?: readonly string[],
  ): Promise<void> {
    if (!outcomes.length) return
    const key = this.deps.recipientKey
    for (let i = 0; i < outcomes.length; i += LOG_CHUNK) {
      const rows = outcomes.slice(i, i + LOG_CHUNK).map(({ message, status, template, receipt, ...bill }, j) => {
        const delivered = status === 'delivered'
        const cost = delivered && primary ? paiseOr(receipt?.costPaise, 0) : 0
        const { provider, id } = delivered ? cleanReceipt(receipt) : { provider: null, id: null }
        return sql`(${ids?.[i + j] ?? uuidv7(at.getTime())}::uuid, ${schoolId}::uuid, ${at.toISOString()}::timestamptz,
                 ${message.channel}, ${message.purpose},
                 ${message.channel === 'push' ? maskPushAddress(message.to) : maskAddress(message.to)},
                 ${status}, ${policy.testMode}, ${batchId}::uuid, ${template?.id ?? null}::uuid,
                 ${recipientHash(key, message.to)}, ${provider}, ${id}, ${cost},
                 ${bill.markupPct ?? null}::smallint, ${bill.billedPaise ?? 0})`
      })
      await tx.execute(sql`
        INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, test_mode,
                                 batch_id, template_id, recipient_hash, provider, provider_message_id,
                                 provider_cost_paise, markup_pct, billed_paise)
        VALUES ${sql.join(rows, sql`, `)}
        ON CONFLICT (id) DO NOTHING`)
    }
  }
}
