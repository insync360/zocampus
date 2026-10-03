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

/** What a message is for (message_log.purpose; migration 0011 mirrors the list). */
export const MESSAGE_PURPOSES = ['sign_in_code', 'reset_code', 'invite', 'test_message'] as const
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number]

/** What happened to a message (message_log.status). */
export const MESSAGE_STATUSES = ['delivered', 'suppressed_uat', 'failed'] as const
export type MessageStatus = (typeof MESSAGE_STATUSES)[number]

export const MESSAGE_STATUS_LABEL: Record<MessageStatus, string> = {
  delivered: 'Delivered',
  suppressed_uat: 'Suppressed (UAT)',
  failed: 'Failed',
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
  suppressed: number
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
