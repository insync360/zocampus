// Small pieces of the gateway's work on one message (./gateway.ts), kept apart so the gateway stays readable: what a
// transport is handed, which address the guards check, a per-send timeout, and what of a provider's receipt may be
// written to message_log.
import type { MessageChannel, MessagePurpose, Recipient } from '@shared/uat'
import type { ResolvedTemplate } from './templates'
import type { FcmTarget, PushTarget, TransmitReceipt, Transmission } from './transports'

/** The message fields a transport sees (never the whitelist, the scope, or the person's other addresses). */
export interface SendableMessage {
  channel: MessageChannel
  to: string
  purpose: MessagePurpose
  code?: string
  link?: string
  text?: string
  title?: string
  tag?: string
  push?: PushTarget
  fcm?: FcmTarget
  schoolName?: string
}

export function toTransmission(message: SendableMessage, template: ResolvedTemplate | undefined): Transmission {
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
    fcm: message.fcm,
    schoolName: message.schoolName,
    ...(template ? { template } : {}),
  }
}

/**
 * Who the UAT and staging guards check: for SMS, WhatsApp and email the address the message actually goes to (`to`),
 * so a caller whose `recipient` disagrees with `to` can never slip a real send past a whitelist; for push (whose `to`
 * is a subscription id) the person behind the device.
 */
export function guardedRecipient(message: { channel: MessageChannel; to: string; recipient: Recipient }): Recipient {
  switch (message.channel) {
    case 'sms':
    case 'whatsapp':
      return { phone: message.to }
    case 'email':
      return { email: message.to }
    case 'push':
      return message.recipient
  }
}

/** Whether a wired SMS or WhatsApp adapter can send this at all: India's DLT id, or Meta's approved template. */
export function hasRegisteredTemplate(channel: MessageChannel, template: ResolvedTemplate | undefined): boolean {
  if (channel === 'sms') return Boolean(template?.dltTemplateId)
  if (channel === 'whatsapp') return Boolean(template?.whatsappTemplateName && template.whatsappLanguage)
  return true
}

/** How long one hand-over to a provider may take before it counts as a (transient) failure. */
export const TRANSMIT_TIMEOUT_MS = 20_000

export class TransmitTimeoutError extends Error {
  override name = 'TransmitTimeoutError'
}

/** Resolves or rejects as `work` does, or rejects with TransmitTimeoutError after `ms`. */
export function withTimeout<T>(work: Promise<T>, ms = TRANSMIT_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TransmitTimeoutError(`no answer in ${ms} ms`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/**
 * The most one message may cost (₹10). A provider reporting more (a bug, rupees read as paise, a runaway segment count)
 * is not believed: the quote is recorded instead, and the mismatch is logged.
 */
export const MAX_MESSAGE_COST_PAISE = 1_000

/** A whole paise amount within [0, max], or the fallback. */
export function paiseOr(value: unknown, fallback: number, max = MAX_MESSAGE_COST_PAISE): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : fallback
}

const PROVIDER_NAME = /^[a-z0-9-]{2,30}$/

/**
 * What of a transport's receipt message_log may hold (migration 0016's CHECKs): a provider name of the right shape
 * (else none, and no id), and an id that is non-blank and at most 200 characters (else none). A bad receipt never
 * stops the row, and its billing, being written.
 */
export function cleanReceipt(receipt: TransmitReceipt | undefined): { provider: string | null; id: string | null } {
  const provider =
    typeof receipt?.provider === 'string' && PROVIDER_NAME.test(receipt.provider) ? receipt.provider : null
  const raw = receipt?.providerMessageId
  const id = provider && typeof raw === 'string' && raw.trim() !== '' && raw.length <= 200 ? raw : null
  return { provider, id }
}
