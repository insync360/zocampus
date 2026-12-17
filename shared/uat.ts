// UAT, test mode and the outbound guard (Prompt 11; PRD PLAT-3, COM-5). Pure rules shared by the API and the app.
//
// Test mode: a school in UAT or Handover, and every training sandbox (PLAT-7), is "in test mode". Then:
//   - the outbound message gateway (server/src/messaging) delivers only to the school's UAT whitelist and records
//     everything else as "suppressed (UAT)" in message_log;
//   - the payment gateway is forced into test mode (effectivePaymentMode; migration 0011 mirrors it in the generated
//     column schools.payment_mode_effective, so the database can't disagree);
//   - every user of the school sees a "Test mode" banner (GET /api/v1/school → testMode).
// Handover is included on purpose: real messages and real payments start only once the school is Live (spec §5,
// "Live: real messages and real payments"), and Handover → UAT is an allowed back-step precisely because nothing
// irreversible has happened yet.
import type { LifecycleState } from './lifecycle'
import type { DeliveryStatus } from './messaging'

export const TEST_MODES = ['uat', 'handover', 'training'] as const
export type TestMode = (typeof TEST_MODES)[number]

/** Why a school is in test mode, or null when it sends and charges for real. */
export function testModeOf(state: LifecycleState, isTraining: boolean): TestMode | null {
  if (isTraining) return 'training'
  if (state === 'uat') return 'uat'
  if (state === 'handover') return 'handover'
  return null
}

export const TEST_MODE_LABEL: Record<TestMode, string> = {
  uat: 'UAT',
  handover: 'Handover',
  training: 'Training sandbox',
}

// ── Messages ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Every outbound channel; each one goes through the gateway. */
export const MESSAGE_CHANNELS = ['sms', 'whatsapp', 'email', 'push'] as const
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number]

/**
 * What a message is for (message_log.purpose; migrations 0011, 0012 and 0014 mirror the list). substitution: Timetable
 * → Substitutions, "Notify teachers" (Prompt 12). absent_alert: a parent's push that their child was marked absent
 * (Prompt 15, ATT-8). circular: a school circular's WhatsApp or SMS and its push (Prompt 22, COM-1; migration 0018).
 * message: the push for a new message in a parent ↔ teacher thread (Prompt 23, COM-6; migration 0020).
 */
export const MESSAGE_PURPOSES = [
  'sign_in_code',
  'reset_code',
  'invite',
  'test_message',
  'substitution',
  'absent_alert',
  'circular',
  // Prompt 24: a new homework's push to the class's parents, and a nudge to a teacher.
  'homework',
  'syllabus_nudge',
  'message',
  // Prompt 26: the push telling a parent their child's results are out (migration 0026).
  'results',
  // Prompt 20: a fee reminder to a family with something overdue (the bell's push, and WhatsApp or SMS when asked).
  'fee_reminder',
  // Prompt 19: an online fee payment received, failed or held, pushed to the family.
  'fee_payment',
  // Prompt 28: a staff leave request or claim, and its decision, pushed to the staff concerned.
  'staff_leave',
  'staff_claim',
  // Prompt 29: a month's payslip is ready, pushed to the person it is for.
  'payslip',
  // Prompt 32: the platform's own email to a school about its invoice (the invoice, or a reminder; migration 0030).
  'platform_invoice',
  // Prompt 33: support access asked for or opened (to the school's admins), and a ticket answered (to its raiser).
  'support_access',
  'support_ticket',
  // Phase 4: leads assigned to a field person ("New families to visit"), pushed to their app.
  'admissions_assigned',
  // Launch fix: a child's leave request decided by the class teacher, pushed to the family (migration 0047).
  'student_leave',
  // Hostel: a boarder marked absent at the night roll call, pushed to the family (migration 0053).
  'hostel_absent',
] as const
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number]

/**
 * What happened to a message (message_log.status). suppressed_staging (Prompt 21): on staging (APP_ENV=staging), a
 * real SMS, WhatsApp or email adapter delivers only to the deployment's OUTBOUND_ALLOWLIST; anyone else is suppressed,
 * whatever the school's state (the demo school is live on staging, and staging must never reach a real person).
 */
export const MESSAGE_STATUSES = [
  'delivered',
  'suppressed_uat',
  'suppressed_channel_off',
  'suppressed_cap',
  'suppressed_staging',
  // Prompt 35 (CMP-1): a paid school message to a guardian who has not agreed to the channel (migration 0034).
  'suppressed_consent',
  'failed',
] as const
export type MessageStatus = (typeof MESSAGE_STATUSES)[number]

export const MESSAGE_STATUS_LABEL: Record<MessageStatus, string> = {
  delivered: 'Delivered',
  suppressed_uat: 'Suppressed (UAT)',
  suppressed_channel_off: 'Suppressed (channel off)',
  suppressed_cap: 'Suppressed (monthly cap)',
  suppressed_staging: 'Suppressed (staging)',
  suppressed_consent: 'Suppressed (no consent)',
  failed: 'Failed',
}

// ── Channels and the cap ────────────────────────────────────────────────────────────────────────────────────────────
//
// System and sign-in messages (codes, resets, invites) are the platform's cost, never billed to the school: they always
// go on the channel they need. Everything a school sends (the test message now; circulars, fee reminders and alerts
// later) may use only the channels the school has: push and in-app always, email when the person has an address, and
// SMS or WhatsApp only when the school switched that paid channel on. A paid channel that is off falls back to email
// when the person has one, else the message is logged as suppressed_channel_off. A paid send also stops at the school's
// monthly cap (suppressed_cap). The UAT whitelist applies on top of all of this.

/** Messages that are the platform's cost and always go out on the channel they need. */
export const SYSTEM_PURPOSES: readonly MessagePurpose[] = ['sign_in_code', 'reset_code', 'invite', 'platform_invoice']

/** The channels billed to the school (with the markup). */
export const PAID_CHANNELS: readonly MessageChannel[] = ['sms', 'whatsapp']

export function isSystemMessage(purpose: MessagePurpose): boolean {
  return SYSTEM_PURPOSES.includes(purpose)
}

export function isPaidChannel(channel: MessageChannel): boolean {
  return PAID_CHANNELS.includes(channel)
}

/**
 * The channel and address a message actually goes on, or null when the school can't send it (a paid channel that is
 * off, and no email to fall back to). System messages keep their channel.
 */
export function routeMessage(
  message: { purpose: MessagePurpose; channel: MessageChannel; to: string; recipient: Recipient },
  enabledChannels: readonly MessageChannel[],
): { channel: MessageChannel; to: string } | null {
  if (isSystemMessage(message.purpose)) return { channel: message.channel, to: message.to }
  if (!isPaidChannel(message.channel) || enabledChannels.includes(message.channel)) {
    return { channel: message.channel, to: message.to }
  }
  const email = message.recipient.email
  return email ? { channel: 'email', to: email } : null
}

/**
 * Whether the school's monthly cap (paise) still has room: a cap of 0 means no paid messaging (Settings: "SMS and
 * WhatsApp stop at this cost in a month"). spent is the month's billed amount from message_log (Prompt 21); the
 * gateway also checks each message's own billed estimate (shared/messaging.ts capAllowsSend).
 */
export function capAllows(capPaise: number, spentThisMonthPaise: number): boolean {
  return capPaise > 0 && spentThisMonthPaise < capPaise
}

export interface Whitelist {
  /** E.164 mobile numbers. */
  phones: string[]
  /** Lowercase email addresses. */
  emails: string[]
}

/** Who a message is for: the address the channel uses, plus (for push) the person's phone and email. */
export interface Recipient {
  phone?: string | null
  email?: string | null
}

/** Whether a recipient is on the school's whitelist for this channel. */
export function recipientWhitelisted(whitelist: Whitelist, channel: MessageChannel, recipient: Recipient): boolean {
  const phone = recipient.phone ?? null
  const email = recipient.email?.toLowerCase() ?? null
  const phoneOk = phone !== null && whitelist.phones.includes(phone)
  const emailOk = email !== null && whitelist.emails.map((e) => e.toLowerCase()).includes(email)
  switch (channel) {
    case 'sms':
    case 'whatsapp':
      return phoneOk
    case 'email':
      return emailOk
    case 'push':
      return phoneOk || emailOk
  }
}

/** The guard: outside test mode everything goes; in test mode only the whitelist. */
export function outboundDecision(
  mode: TestMode | null,
  whitelist: Whitelist,
  channel: MessageChannel,
  recipient: Recipient,
): 'deliver' | 'suppress' {
  if (mode === null) return 'deliver'
  return recipientWhitelisted(whitelist, channel, recipient) ? 'deliver' : 'suppress'
}

/** One message_log row as the platform console shows it (recipients masked: last 4 digits, first letter of an email). */
export interface MessageLogEntry {
  id: string
  at: string
  channel: MessageChannel
  purpose: MessagePurpose
  recipient: string
  status: MessageStatus
  /** The school's test mode when it was sent (null: not in test mode). */
  testMode: TestMode | null
  batchId: string | null
  /** Prompt 21: the template used, the provider that took it, and what the provider reported since. */
  templateKey: string | null
  provider: string | null
  deliveryStatus: DeliveryStatus | null
  /** The provider's cost and what the school is billed (cost plus markup; 0 for codes, invites and free channels). */
  providerCostPaise: number
  billedPaise: number
}

export interface MessageLogPage {
  entries: MessageLogEntry[]
  /** Counts over the filter (all pages). */
  counts: Record<MessageStatus, number>
  nextCursor: string | null
}

/** POST /api/platform/schools/:id/test-message: what the gateway did with each recipient. */
export interface TestMessageResult {
  batchId: string
  recipients: number
  delivered: number
  /** All suppressions, then by reason. */
  suppressed: number
  suppressedUat: number
  suppressedChannelOff: number
  suppressedCap: number
  failed: number
  testMode: TestMode | null
}

// ── Payments ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PAYMENT_MODES = ['test', 'live'] as const
export type PaymentMode = (typeof PAYMENT_MODES)[number]

/**
 * The mode the payment gateway actually runs in (Prompt 18 reads it, never the configured value): live only for a real
 * school that is live (or suspended, read-only anyway), went live through the handover sign-off, and is configured live. UAT, handover and every earlier state force
 * test mode, and a training sandbox is always in test mode.
 */
export function effectivePaymentMode(
  state: LifecycleState,
  isTraining: boolean,
  configured: PaymentMode,
  /** The admin signed the handover (or it is the demo school, seeded live). */
  wentLiveThroughHandover: boolean,
): PaymentMode {
  if (isTraining || !wentLiveThroughHandover) return 'test'
  if (state !== 'live' && state !== 'suspended') return 'test'
  return configured
}
