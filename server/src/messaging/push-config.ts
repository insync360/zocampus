// Web push configuration (Prompt 15), read with the rest of the config by loadConfig but kept in its own keys and file.
//
//   VAPID_PUBLIC_KEY   the server's VAPID public key (base64url, 65 bytes). Browsers subscribe with it (GET
//                      /api/v1/push/config), so it is not a secret; it lives next to the private key in Parameter Store.
//   VAPID_PRIVATE_KEY  the matching private key (base64url, 32 bytes). A SecureString in Parameter Store; locally a key
//                      generated for the machine (`npx web-push generate-vapid-keys`), in .env only.
//   VAPID_SUBJECT      a mailto: or https: contact the push services can reach (required with the keys).
//   PUSH_DELIVERY      webpush | log. webpush sends through the browsers' push services (web-push, in the gateway's
//                      transports only); log writes the push to the server log and the dev outbox instead. Default:
//                      webpush in production (staging counts) when the keys are set, log everywhere else. Tests can
//                      never use webpush: no test reaches a real push service or device.
import { z } from 'zod'

export interface VapidKeys {
  publicKey: string
  privateKey: string
  subject: string
}

export interface PushConfig {
  delivery: 'webpush' | 'log'
  /** Unset: browsers can't subscribe (GET /api/v1/push/config answers publicKey: null) and nothing is pushed. */
  vapid: VapidKeys | undefined
}

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const pushEnvSchema = z.object({
  VAPID_PUBLIC_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{86,88}$/, 'must be a base64url P-256 public key')),
  VAPID_PRIVATE_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{42,44}$/, 'must be a base64url P-256 private key')),
  VAPID_SUBJECT: optional(
    z.string().refine((v) => /^(mailto:[^@\s]+@[^@\s]+|https:\/\/[^\s]+)$/.test(v), 'must be a mailto: or https: URL'),
  ),
  PUSH_DELIVERY: optional(z.enum(['webpush', 'log'])),
})

export type PushEnv = z.output<typeof pushEnvSchema>

export function pushConfigProblems(env: PushEnv, nodeEnv: string): [string, string][] {
  const problems: [string, string][] = []
  const keys = [env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY, env.VAPID_SUBJECT]
  if (keys.some((k) => k !== undefined) && keys.some((k) => k === undefined)) {
    problems.push(['VAPID_PUBLIC_KEY', 'VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT go together'])
  }
  if (env.PUSH_DELIVERY === 'webpush') {
    if (nodeEnv === 'test') problems.push(['PUSH_DELIVERY', 'must not be webpush in tests (no real push is sent)'])
    if (env.VAPID_PRIVATE_KEY === undefined) problems.push(['PUSH_DELIVERY', 'webpush needs the VAPID keys'])
  }
  return problems
}

export function toPushConfig(env: PushEnv, nodeEnv: 'development' | 'test' | 'production'): PushConfig {
  const vapid =
    env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT
      ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT }
      : undefined
  const delivery =
    nodeEnv === 'test' ? 'log' : (env.PUSH_DELIVERY ?? (nodeEnv === 'production' && vapid ? 'webpush' : 'log'))
  return { delivery, vapid }
}
