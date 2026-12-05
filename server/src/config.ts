// Typed configuration, read from the environment once at startup and validated with zod. A bad or missing value
// stops the server with a message that names every problem (never the values: DATABASE_URL may hold a password).
//
// Locally the variables come from .env (Node's --env-file-if-exists in the dev and start scripts). On the servers
// they come from /etc/school-os/env, written from Parameter Store at boot.
import { z } from 'zod'
import { aiConfigProblems, aiEnvSchema, toAiConfig, type AiConfig } from './ai/ai-config'
import { authConfigProblems, authEnvSchema, toAuthConfig, type AuthConfig } from './auth/config'
import { isExactOrigin, isWildcardOrigin } from './http/origins'
import type { DbSettings } from './db/connection'
import {
  messagingConfigProblems,
  messagingEnvSchema,
  toMessagingConfig,
  type MessagingConfig,
} from './messaging/messaging-config'
import { pushConfigProblems, pushEnvSchema, toPushConfig, type PushConfig } from './messaging/push-config'
import {
  paymentsConfigProblems,
  paymentsEnvSchema,
  toPaymentsConfig,
  type PaymentsConfig,
} from './payments/payments-config'

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const

// A DNS name (RDS endpoints are), not an IP address: the TLS certificate is checked against it.
const HOST_NAME = /^(?=.{1,253}$)(?!\d+(\.\d+){3}$)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/
// Unquoted Postgres identifiers only; anything else is a typo or worse.
const PG_NAME = /^[a-z_][a-z0-9_]{0,62}$/

// Empty strings count as unset, so `SENTRY_DSN=` in an env file means "no Sentry" rather than "invalid URL".
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

const schema = z
  .object({
    NODE_ENV: optional(z.enum(['development', 'test', 'production'])).transform((v) => v ?? 'development'),
    PORT: optional(z.coerce.number().int().min(1).max(65535)).transform((v) => v ?? 3000),
    // How the API signs in to Postgres: "password" (default) uses DATABASE_URL, which carries the password (local,
    // CI, tests); "iam" uses RDS IAM tokens and the DB_* settings below (AWS; no password exists).
    DB_AUTH: optional(z.enum(['password', 'iam'])).transform((v) => v ?? 'password'),
    // app_user. Required with DB_AUTH=password; not allowed with iam (a second, conflicting source).
    DATABASE_URL: optional(
      z.string().refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// connection string'),
    ),
    // platform_app, for /api/platform/* only. Optional until the platform console (Prompt 7) needs it.
    PLATFORM_DATABASE_URL: optional(
      z.string().refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// connection string'),
    ),
    // DB_AUTH=iam: the RDS endpoint (a host name: TLS is verified against it), port, database, the role the API signs
    // in as (app_user), optionally platform_app's role, the CA bundle and the region tokens are signed for.
    DB_HOST: optional(z.string().regex(HOST_NAME, 'must be a host name')),
    DB_PORT: optional(z.coerce.number().int().min(1).max(65535)).transform((v) => v ?? 5432),
    DB_NAME: optional(z.string().regex(PG_NAME, 'must be a plain database name')),
    DB_USER: optional(z.string().regex(PG_NAME, 'must be a plain role name')),
    DB_PLATFORM_USER: optional(z.string().regex(PG_NAME, 'must be a plain role name')),
    DB_SSL_CA: optional(z.string()),
    AWS_REGION: optional(z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'must be an AWS region such as ap-south-1')),
    LOG_LEVEL: optional(z.enum(LOG_LEVELS)).transform((v) => v ?? 'info'),
    RELEASE_SHA: optional(z.string()).transform((v) => v ?? 'dev'),
    SENTRY_DSN: optional(z.url({ protocol: /^https?$/, error: 'must be a Sentry DSN URL' })),
    APP_ORIGINS: optional(z.string())
      .transform((v) =>
        (v ?? '')
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .refine(
        (origins) => origins.every((o) => isExactOrigin(o) || isWildcardOrigin(o)),
        'must be a comma-separated list of origins like https://app.example (or https://*.example.com for its subdomains)',
      ),
    // How many proxies in front of the server append to X-Forwarded-For (CloudFront and the load balancer: 2).
    // 0 trusts no header and uses the socket's address. Required in production (checked below).
    TRUSTED_PROXY_HOPS: optional(z.coerce.number().int().min(0).max(5)),
    // Native app (Phase 0): Android builds with a lower versionCode must update first (GET /api/v1/app/config).
    APP_MIN_VERSION_CODE: optional(z.coerce.number().int().min(1).max(2_100_000_000)).transform((v) => v ?? 1),
    // Key for the HMAC that turns client IPs into rate-limit and idempotency keys. Required in production.
    IP_HASH_SECRET: optional(z.string()),
    // Documents (Prompt 9; src/storage): "s3" (staging, production: the private bucket FILES_BUCKET in AWS_REGION) or
    // "local" (development and tests: files on disk under FILES_DIR, default the system temp directory). Unset: s3
    // when FILES_BUCKET is set, else local outside production, and none in production (uploads and downloads answer
    // 503 until the bucket is configured, rather than the server refusing to start).
    FILE_STORE: optional(z.enum(['local', 's3'])),
    FILES_BUCKET: optional(z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be an S3 bucket name')),
    FILES_DIR: optional(z.string()),
  })
  // Sign-in (Prompt 5): AUTH_SECRET, AUTH_SECRET_PREVIOUS, SCHOOL_BASE_DOMAIN, in their own module.
  .extend(authEnvSchema.shape)
  // Web push (Prompt 15): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, PUSH_DELIVERY, in their own module.
  .extend(pushEnvSchema.shape)
  // Messaging providers (Prompt 21): SMS_*, WHATSAPP_*, EMAIL_PROVIDER, SES_*, OUTBOUND_ALLOWLIST, in their own module.
  .extend(messagingEnvSchema.shape)
  // Payment gateways (Prompt 19): which adapters this process may wire, in its own module.
  .extend(paymentsEnvSchema.shape)
  // The AI writer's provider: AI_PROVIDER, AI_PROVIDER_APPROVED, AI_MODEL, AI_REGION, in its own module.
  .extend(aiEnvSchema.shape)
  .superRefine((v, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
    for (const [path, message] of authConfigProblems(v, v.NODE_ENV)) problem(path, message)
    for (const [path, message] of pushConfigProblems(v, v.NODE_ENV)) problem(path, message)
    for (const [path, message] of messagingConfigProblems(v, v.NODE_ENV)) problem(path, message)
    for (const [path, message] of paymentsConfigProblems(v, v.NODE_ENV)) problem(path, message)
    for (const [path, message] of aiConfigProblems(v, v.NODE_ENV)) problem(path, message)
    if (v.DB_AUTH === 'password') {
      if (v.DATABASE_URL === undefined) problem('DATABASE_URL', 'is required')
      if (v.DB_PLATFORM_USER !== undefined) problem('DB_PLATFORM_USER', 'is only used with DB_AUTH=iam')
    } else {
      for (const name of ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_SSL_CA', 'AWS_REGION'] as const) {
        if (v[name] === undefined) problem(name, 'is required with DB_AUTH=iam')
      }
      // DATABASE_URL / PLATFORM_DATABASE_URL are ignored (with a warning) rather than refused: Parameter Store keeps
      // the old DATABASE_URL for one release cycle, so the previous build can still boot during the switch.
      // The API never signs in as the role that owns the schema (it would bypass every RLS policy it owns).
      for (const name of ['DB_USER', 'DB_PLATFORM_USER'] as const) {
        if (v[name] === 'migrator') problem(name, 'must not be the migration role')
      }
    }
    const fileStore = fileStoreKind(v)
    if (fileStore === 's3') {
      if (v.FILES_BUCKET === undefined) problem('FILES_BUCKET', 'is required with FILE_STORE=s3')
      if (v.AWS_REGION === undefined) problem('AWS_REGION', 'is required with FILE_STORE=s3')
    }
    if (v.NODE_ENV !== 'production') return
    if (fileStore === 'local') problem('FILE_STORE', 'must be s3 in production (local files are for development)')
    if (v.TRUSTED_PROXY_HOPS === undefined) problem('TRUSTED_PROXY_HOPS', 'is required in production (2 on AWS)')
    if (v.IP_HASH_SECRET === undefined) problem('IP_HASH_SECRET', 'is required in production')
    else if (Buffer.byteLength(v.IP_HASH_SECRET) < 32) problem('IP_HASH_SECRET', 'must be at least 32 bytes')
    else if (v.IP_HASH_SECRET === DEV_IP_HASH_SECRET) problem('IP_HASH_SECRET', 'must not be the development key')
    if (v.APP_ORIGINS.some((origin) => !origin.startsWith('https://'))) {
      problem('APP_ORIGINS', 'must be https in production')
    }
  })

/** Used outside production only, so local runs and tests need no setup. Never valid in production. */
export const DEV_IP_HASH_SECRET = 'dev-only-ip-hash-secret-not-for-production'

export type LogLevel = (typeof LOG_LEVELS)[number]

export interface Config {
  nodeEnv: 'development' | 'test' | 'production'
  port: number
  /** app_user: every school request and job, through withSchool. */
  database: DbSettings
  /** platform_app: cross-school reads for /api/platform/*. */
  platformDatabase: DbSettings | undefined
  logLevel: LogLevel
  releaseSha: string
  sentryDsn: string | undefined
  appOrigins: string[]
  /** The lowest native app build (Android versionCode) still allowed to run. */
  appMinVersionCode: number
  trustedProxyHops: number
  ipHashSecret: string
  /** Sign-in (src/auth/config.ts). */
  auth: AuthConfig
  /** Web push (src/messaging/push-config.ts). */
  push: PushConfig
  /** SMS, WhatsApp and email providers, and staging's allowlist (src/messaging/messaging-config.ts). */
  messaging: MessagingConfig
  /** Which payment gateway adapters may be wired (src/payments/payments-config.ts). */
  payments: PaymentsConfig
  /** The AI provider, when one is wired (src/ai/ai-config.ts). */
  ai: AiConfig
  /** Where documents are stored (src/storage). */
  files: { kind: 's3'; bucket: string; region: string } | { kind: 'local'; dir: string | undefined } | { kind: 'none' }
  /** Problems that don't stop the server, logged at startup (e.g. DATABASE_URL ignored with DB_AUTH=iam). */
  warnings: string[]
}

export class ConfigError extends Error {
  override name = 'ConfigError'
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = schema.safeParse(env)
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    throw new ConfigError(`Invalid configuration (check the environment or .env):\n${problems.join('\n')}`)
  }
  const v = result.data
  return {
    nodeEnv: v.NODE_ENV,
    port: v.PORT,
    ...databaseSettings(v),
    logLevel: v.LOG_LEVEL,
    releaseSha: v.RELEASE_SHA,
    sentryDsn: v.SENTRY_DSN,
    appOrigins: v.APP_ORIGINS,
    appMinVersionCode: v.APP_MIN_VERSION_CODE,
    trustedProxyHops: v.TRUSTED_PROXY_HOPS ?? 0,
    ipHashSecret: v.IP_HASH_SECRET ?? DEV_IP_HASH_SECRET,
    auth: toAuthConfig(v, v.NODE_ENV),
    push: toPushConfig(v, v.NODE_ENV),
    messaging: toMessagingConfig(v, v.NODE_ENV),
    payments: toPaymentsConfig(v, v.NODE_ENV),
    ai: toAiConfig(v, v.NODE_ENV),
    files: fileSettings(v),
    warnings: configWarnings(v),
  }
}

type FileEnv = { FILE_STORE?: 'local' | 's3'; FILES_BUCKET?: string; NODE_ENV: string }

function fileStoreKind(v: FileEnv): 'local' | 's3' | 'none' {
  if (v.FILE_STORE) return v.FILE_STORE
  // Production uses S3 only when FILE_STORE=s3 says so (the document store is switched on per environment); a bucket
  // name alone (written for every environment) leaves documents off there: 503.
  if (v.NODE_ENV === 'production') return 'none'
  if (v.FILES_BUCKET !== undefined) return 's3'
  return 'local'
}

function fileSettings(v: z.output<typeof schema>): Config['files'] {
  const kind = fileStoreKind(v)
  if (kind === 's3') return { kind, bucket: v.FILES_BUCKET!, region: v.AWS_REGION! }
  if (kind === 'local') return { kind, dir: v.FILES_DIR }
  return { kind }
}

function databaseSettings(v: z.output<typeof schema>): Pick<Config, 'database' | 'platformDatabase'> {
  if (v.DB_AUTH === 'password') {
    return {
      database: { kind: 'url', url: v.DATABASE_URL! },
      platformDatabase: v.PLATFORM_DATABASE_URL ? { kind: 'url', url: v.PLATFORM_DATABASE_URL } : undefined,
    }
  }
  const iam = (user: string): DbSettings => ({
    kind: 'iam',
    host: v.DB_HOST!,
    port: v.DB_PORT,
    database: v.DB_NAME!,
    user,
    caPath: v.DB_SSL_CA!,
    region: v.AWS_REGION!,
  })
  return { database: iam(v.DB_USER!), platformDatabase: v.DB_PLATFORM_USER ? iam(v.DB_PLATFORM_USER) : undefined }
}

function configWarnings(v: z.output<typeof schema>): string[] {
  if (v.DB_AUTH !== 'iam') return []
  return (['DATABASE_URL', 'PLATFORM_DATABASE_URL'] as const)
    .filter((name) => v[name] !== undefined)
    .map((name) => `${name} is ignored with DB_AUTH=iam (the server signs in with IAM tokens; see DB_USER)`)
}
