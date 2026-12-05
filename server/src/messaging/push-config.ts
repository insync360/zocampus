// Web push configuration (Prompt 15), read with the rest of the config by loadConfig but kept in its own keys and file.
//
//   VAPID_PUBLIC_KEY   the server's VAPID public key (base64url, 65 bytes). Browsers subscribe with it (GET
//                      /api/v1/push/config), so it is not a secret; it lives next to the private key in Parameter Store.
//   VAPID_PRIVATE_KEY  the matching private key (base64url, 32 bytes). A SecureString in Parameter Store; locally a key
//                      generated for the machine (`npx web-push generate-vapid-keys`), in .env only.
//   VAPID_SUBJECT      a mailto: or https: contact the push services can reach (required with the keys).
//   FCM_PROJECT_ID     the Firebase project the native app's pushes go through (HTTP v1; native app Phase 0). Staging
//                      and production each have their own project, so a staging build's token only reaches staging.
//   FCM_SERVICE_ACCOUNT_JSON  that project's service-account key (JSON with at least client_email and private_key), stored
//                      base64-encoded so it is one line in the server's env file; plain JSON is accepted too.
//                      A SecureString in Parameter Store; never in the repo.
//   PUSH_DELIVERY      webpush | fcm | log. webpush sends through the browsers' push services (web-push, in the
//                      gateway's transports only); fcm does that and also sends the app's devices through Firebase
//                      (needs FCM_PROJECT_ID and FCM_SERVICE_ACCOUNT_JSON); log writes the push to the server log and
//                      the dev outbox instead. Default: webpush in production (staging counts) when the keys are
//                      set, log everywhere else. Tests can never use webpush or fcm: no test reaches a real push
//                      service or device.
import { z } from 'zod'

export interface VapidKeys {
  publicKey: string
  privateKey: string
  subject: string
}

/** Which deployment this server is: the Firebase project its app builds register with (push_devices.variant). */
export type AppVariant = 'staging' | 'production'

/** A Google service-account key: the two fields the OAuth token for FCM is signed with. */
export interface FcmServiceAccount {
  client_email: string
  private_key: string
}

export interface PushConfig {
  delivery: 'webpush' | 'fcm' | 'log'
  /**
   * APP_ENV when it says staging or production (required in production, auth/config.ts); otherwise staging: a
   * development machine or a test is never production, so no production-variant app registers against it.
   */
  variant: AppVariant
  /** Unset: browsers can't subscribe (GET /api/v1/push/config answers publicKey: null) and nothing is pushed. */
  vapid: VapidKeys | undefined
  /** Set with delivery=fcm: where and as whom app pushes go to Firebase. */
  fcm: { projectId: string; serviceAccount: FcmServiceAccount } | undefined
}

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const pushEnvSchema = z.object({
  VAPID_PUBLIC_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{86,88}$/, 'must be a base64url P-256 public key')),
  VAPID_PRIVATE_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{42,44}$/, 'must be a base64url P-256 private key')),
  VAPID_SUBJECT: optional(
    z.string().refine((v) => /^(mailto:[^@\s]+@[^@\s]+|https:\/\/[^\s]+)$/.test(v), 'must be a mailto: or https: URL'),
  ),
  FCM_PROJECT_ID: optional(z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'must be a Firebase project id')),
  FCM_SERVICE_ACCOUNT_JSON: optional(z.string()),
  PUSH_DELIVERY: optional(z.enum(['webpush', 'fcm', 'log'])),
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
  if (env.PUSH_DELIVERY === 'fcm') {
    if (nodeEnv === 'test') problems.push(['PUSH_DELIVERY', 'must not be fcm in tests (no real push is sent)'])
    if (env.FCM_PROJECT_ID === undefined) problems.push(['FCM_PROJECT_ID', 'is required with PUSH_DELIVERY=fcm'])
    if (env.FCM_SERVICE_ACCOUNT_JSON === undefined) {
      problems.push(['FCM_SERVICE_ACCOUNT_JSON', 'is required with PUSH_DELIVERY=fcm'])
    }
  }
  if (env.FCM_SERVICE_ACCOUNT_JSON !== undefined && parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON) === undefined) {
    problems.push([
      'FCM_SERVICE_ACCOUNT_JSON',
      'must be the service-account key JSON, with a client_email and a private_key',
    ])
  }
  return problems
}

/** The key's two fields, or undefined when it isn't JSON carrying both (never echoes the key). */
/**
 * The key as Firebase downloads it (JSON, possibly pretty-printed) or base64 of that JSON. Parameter Store values reach
 * the server through a one-line-per-variable env file (infra/modules/compute user_data), so the deployed value is the
 * base64 form: one line, no quotes or backslashes for the env file to reinterpret.
 */
export function parseServiceAccount(value: string): FcmServiceAccount | undefined {
  const trimmed = value.trim()
  const json = trimmed.startsWith('{') ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8')
  try {
    const key = JSON.parse(json) as { client_email?: unknown; private_key?: unknown }
    return typeof key.client_email === 'string' &&
      key.client_email &&
      typeof key.private_key === 'string' &&
      key.private_key
      ? { client_email: key.client_email, private_key: key.private_key }
      : undefined
  } catch {
    return undefined
  }
}

export function toPushConfig(
  env: PushEnv & { APP_ENV?: string | undefined },
  nodeEnv: 'development' | 'test' | 'production',
): PushConfig {
  const vapid =
    env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT
      ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT }
      : undefined
  const delivery =
    nodeEnv === 'test' ? 'log' : (env.PUSH_DELIVERY ?? (nodeEnv === 'production' && vapid ? 'webpush' : 'log'))
  const serviceAccount = env.FCM_SERVICE_ACCOUNT_JSON ? parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON) : undefined
  const fcm = env.FCM_PROJECT_ID && serviceAccount ? { projectId: env.FCM_PROJECT_ID, serviceAccount } : undefined
  return { delivery, vapid, fcm, variant: env.APP_ENV === 'production' ? 'production' : 'staging' }
}
