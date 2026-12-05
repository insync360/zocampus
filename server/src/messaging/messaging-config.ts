// Messaging provider configuration (Prompt 21), read with the rest of the config by loadConfig but kept in its own keys
// and file. Names only here and in .env.example: the values live in Parameter Store (SecureString for every secret).
//
// A channel's adapter is WIRED (sends for real) only when all of these hold; otherwise the channel uses the logging
// stub (messaging/transports.ts LogTransport: the server log, and the dev outbox outside production):
//   - NODE_ENV=production (staging or production). Development and tests can never wire one: no real message is ever
//     sent from a laptop or a test run (refused below, so a stray .env line fails loudly instead of sending);
//   - the provider is named and configured (its credentials are set);
//   - the owner approved it: <CHANNEL>_PROVIDER_APPROVED=true, set by hand once the vendor is chosen and signed up.
//
//   SMS (a DLT-registered Indian SMS provider; none is chosen yet, so no provider name is accepted):
//     SMS_PROVIDER             the provider's adapter name (messaging/providers.ts SMS_PROVIDERS; empty today)
//     SMS_PROVIDER_APPROVED    true once the owner approved it
//     SMS_API_KEY              SecureString: the provider's API key
//     SMS_SENDER_ID            the DLT-registered 6-character header (e.g. ZOCMPS)
//     SMS_DLT_ENTITY_ID        the principal entity id from the DLT portal
//     SMS_CALLBACK_SECRET      SecureString: the secret delivery callbacks are signed with
//   WhatsApp (Meta's Cloud API, called directly: provider `meta`, messaging/meta-whatsapp.ts; sign-in and reset
//   codes only, Dec 2026):
//     WHATSAPP_PROVIDER        meta
//     WHATSAPP_PROVIDER_APPROVED true once the owner approved the switch-on
//     WHATSAPP_ACCESS_TOKEN    SecureString: the system user's token (Meta) or the BSP's API key
//     WHATSAPP_PHONE_NUMBER_ID the sending number's id
//     WHATSAPP_CALLBACK_SECRET SecureString: Meta's app secret (X-Hub-Signature-256) or the BSP's webhook secret
//     WHATSAPP_VERIFY_TOKEN    SecureString: Meta's webhook subscription check (hub.verify_token)
//   Email (Amazon SES, through SigV4-signed HTTPS with the instance role; no SDK, no keys):
//     EMAIL_PROVIDER           ses | log (default log)
//     EMAIL_PROVIDER_APPROVED  true once the SES domain identity is verified and production access granted
//     SES_FROM_ADDRESS         e.g. "ZoCampus <no-reply@zocampus.in>" (an address on the verified domain)
//     SES_REGION               default AWS_REGION (ap-south-1)
//     SES_CONFIGURATION_SET    optional: the configuration set that publishes delivery events
//   Staging:
//     OUTBOUND_ALLOWLIST       comma-separated E.164 phones and email addresses. On staging (APP_ENV=staging) a wired
//                              SMS, WhatsApp or email adapter delivers only to these; everyone else is logged as
//                              suppressed_staging. Empty on staging: nothing real goes out. Refused in production.
import { z } from 'zod'

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

const PROVIDER_NAME = /^[a-z0-9-]{2,30}$/
const flag = optional(z.enum(['true', 'false']))
const secret = optional(z.string().min(1))

export const messagingEnvSchema = z.object({
  SMS_PROVIDER: optional(z.string().regex(PROVIDER_NAME, 'must be a provider adapter name')),
  SMS_PROVIDER_APPROVED: flag,
  SMS_API_KEY: secret,
  SMS_SENDER_ID: optional(z.string().regex(/^[A-Z0-9]{6}$/, 'must be the 6-character DLT header')),
  SMS_DLT_ENTITY_ID: optional(z.string().regex(/^[0-9]{10,30}$/, 'must be the DLT entity id (digits)')),
  SMS_CALLBACK_SECRET: secret,
  WHATSAPP_PROVIDER: optional(z.string().regex(PROVIDER_NAME, 'must be a provider adapter name')),
  WHATSAPP_PROVIDER_APPROVED: flag,
  WHATSAPP_ACCESS_TOKEN: secret,
  WHATSAPP_PHONE_NUMBER_ID: optional(z.string().regex(/^[0-9]{5,30}$/, 'must be the phone number id (digits)')),
  WHATSAPP_CALLBACK_SECRET: secret,
  WHATSAPP_VERIFY_TOKEN: secret,
  EMAIL_PROVIDER: optional(z.enum(['ses', 'log'])),
  EMAIL_PROVIDER_APPROVED: flag,
  SES_FROM_ADDRESS: optional(
    z.string().refine((v) => /^([^<>@\r\n]+ <[^<>@\s]+@[^<>@\s]+>|[^<>@\s]+@[^<>@\s]+)$/.test(v), 'must be an address'),
  ),
  SES_REGION: optional(z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'must be an AWS region such as ap-south-1')),
  SES_CONFIGURATION_SET: optional(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be a configuration set name')),
  OUTBOUND_ALLOWLIST: optional(z.string()),
})

export type MessagingEnv = z.output<typeof messagingEnvSchema>

/** A provider adapter's settings, handed to its factory (messaging/providers.ts). Secrets never reach a log. */
export interface SmsProviderSettings {
  name: string
  apiKey: string
  senderId: string
  dltEntityId: string
  callbackSecret: string
}

export interface WhatsAppProviderSettings {
  name: string
  accessToken: string
  phoneNumberId: string
  callbackSecret: string
  verifyToken: string | undefined
}

export interface SesSettings {
  from: string
  region: string
  configurationSet: string | undefined
}

export interface MessagingConfig {
  /** Set only when the channel is wired (see the header); otherwise the channel logs. */
  sms: SmsProviderSettings | undefined
  whatsapp: WhatsAppProviderSettings | undefined
  email: SesSettings | undefined
  /** Staging only: the addresses a wired adapter may reach. undefined: no allowlist applies (production, local). */
  outboundAllowlist: { phones: string[]; emails: string[] } | undefined
}

const E164 = /^\+[1-9][0-9]{7,14}$/
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function parseAllowlist(raw: string | undefined): { phones: string[]; emails: string[]; bad: string[] } {
  const items = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return {
    phones: items.filter((i) => E164.test(i)),
    emails: items.filter((i) => EMAIL.test(i)).map((i) => i.toLowerCase()),
    bad: items.filter((i) => !E164.test(i) && !EMAIL.test(i)),
  }
}

type Env = MessagingEnv & { APP_ENV?: string; AWS_REGION?: string }

/**
 * The SMS and WhatsApp adapters this build has, by provider name. SMS: none (no provider is chosen). WhatsApp: Meta's
 * Cloud API (messaging/meta-whatsapp.ts, Dec 2026). Adding one is a code change (an adapter, wired in
 * messaging/index.ts) plus its Parameter Store values.
 */
export const BUILT_SMS_PROVIDERS: readonly string[] = []
export const BUILT_WHATSAPP_PROVIDERS: readonly string[] = ['meta']

export function messagingConfigProblems(env: Env, nodeEnv: string): [string, string][] {
  const problems: [string, string][] = []
  const production = nodeEnv === 'production'
  const approved = [
    ['SMS_PROVIDER_APPROVED', env.SMS_PROVIDER_APPROVED],
    ['WHATSAPP_PROVIDER_APPROVED', env.WHATSAPP_PROVIDER_APPROVED],
    ['EMAIL_PROVIDER_APPROVED', env.EMAIL_PROVIDER_APPROVED],
  ] as const
  for (const [name, value] of approved) {
    if (value === 'true' && !production) {
      problems.push([name, 'must not be true outside production: development and tests never send a real message'])
    }
  }
  if (env.EMAIL_PROVIDER === 'ses' && !production) {
    problems.push(['EMAIL_PROVIDER', 'ses is for staging and production only (development and tests log email)'])
  }
  if (production && env.SMS_PROVIDER_APPROVED === 'true') {
    if (!env.SMS_PROVIDER) problems.push(['SMS_PROVIDER', 'is required with SMS_PROVIDER_APPROVED=true'])
    else if (!BUILT_SMS_PROVIDERS.includes(env.SMS_PROVIDER)) {
      problems.push(['SMS_PROVIDER', `no adapter is built for "${env.SMS_PROVIDER}" yet`])
    }
    for (const name of ['SMS_API_KEY', 'SMS_SENDER_ID', 'SMS_DLT_ENTITY_ID', 'SMS_CALLBACK_SECRET'] as const) {
      if (env[name] === undefined) problems.push([name, 'is required with SMS_PROVIDER_APPROVED=true'])
    }
  }
  if (production && env.WHATSAPP_PROVIDER_APPROVED === 'true') {
    if (!env.WHATSAPP_PROVIDER) problems.push(['WHATSAPP_PROVIDER', 'is required with WHATSAPP_PROVIDER_APPROVED=true'])
    else if (!BUILT_WHATSAPP_PROVIDERS.includes(env.WHATSAPP_PROVIDER)) {
      problems.push(['WHATSAPP_PROVIDER', `no adapter is built for "${env.WHATSAPP_PROVIDER}" yet`])
    }
    for (const name of ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_CALLBACK_SECRET'] as const) {
      if (env[name] === undefined) problems.push([name, 'is required with WHATSAPP_PROVIDER_APPROVED=true'])
    }
  }
  if (production && env.EMAIL_PROVIDER_APPROVED === 'true' && env.EMAIL_PROVIDER === 'ses') {
    if (env.SES_FROM_ADDRESS === undefined) problems.push(['SES_FROM_ADDRESS', 'is required with EMAIL_PROVIDER=ses'])
    if (env.SES_REGION === undefined && env.AWS_REGION === undefined) {
      problems.push(['SES_REGION', 'SES_REGION or AWS_REGION is required with EMAIL_PROVIDER=ses'])
    }
  }
  const allowlist = parseAllowlist(env.OUTBOUND_ALLOWLIST)
  if (allowlist.bad.length) {
    problems.push(['OUTBOUND_ALLOWLIST', `${allowlist.bad.length} entr(ies) are neither an E.164 phone nor an email`])
  }
  if (production && env.APP_ENV === 'production' && env.OUTBOUND_ALLOWLIST !== undefined) {
    problems.push(['OUTBOUND_ALLOWLIST', 'is for staging only (production would silently drop real messages)'])
  }
  return problems
}

export function toMessagingConfig(env: Env, nodeEnv: 'development' | 'test' | 'production'): MessagingConfig {
  const production = nodeEnv === 'production'
  const sms =
    production &&
    env.SMS_PROVIDER_APPROVED === 'true' &&
    env.SMS_PROVIDER &&
    BUILT_SMS_PROVIDERS.includes(env.SMS_PROVIDER) &&
    env.SMS_API_KEY &&
    env.SMS_SENDER_ID &&
    env.SMS_DLT_ENTITY_ID &&
    env.SMS_CALLBACK_SECRET
      ? {
          name: env.SMS_PROVIDER,
          apiKey: env.SMS_API_KEY,
          senderId: env.SMS_SENDER_ID,
          dltEntityId: env.SMS_DLT_ENTITY_ID,
          callbackSecret: env.SMS_CALLBACK_SECRET,
        }
      : undefined
  const whatsapp =
    production &&
    env.WHATSAPP_PROVIDER_APPROVED === 'true' &&
    env.WHATSAPP_PROVIDER &&
    BUILT_WHATSAPP_PROVIDERS.includes(env.WHATSAPP_PROVIDER) &&
    env.WHATSAPP_ACCESS_TOKEN &&
    env.WHATSAPP_PHONE_NUMBER_ID &&
    env.WHATSAPP_CALLBACK_SECRET
      ? {
          name: env.WHATSAPP_PROVIDER,
          accessToken: env.WHATSAPP_ACCESS_TOKEN,
          phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
          callbackSecret: env.WHATSAPP_CALLBACK_SECRET,
          verifyToken: env.WHATSAPP_VERIFY_TOKEN,
        }
      : undefined
  const sesRegion = env.SES_REGION ?? env.AWS_REGION
  const email =
    production &&
    env.EMAIL_PROVIDER === 'ses' &&
    env.EMAIL_PROVIDER_APPROVED === 'true' &&
    env.SES_FROM_ADDRESS &&
    sesRegion
      ? { from: env.SES_FROM_ADDRESS, region: sesRegion, configurationSet: env.SES_CONFIGURATION_SET }
      : undefined
  const { phones, emails } = parseAllowlist(env.OUTBOUND_ALLOWLIST)
  // Staging always has an allowlist (empty when unset: nothing real goes out); elsewhere none applies.
  const outboundAllowlist = production && env.APP_ENV === 'staging' ? { phones, emails } : undefined
  return { sms, whatsapp, email, outboundAllowlist }
}
