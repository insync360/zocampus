// Typed configuration, read from the environment once at startup and validated with zod. A bad or missing value
// stops the server with a message that names every problem (never the values: DATABASE_URL may hold a password).
//
// Locally the variables come from .env (Node's --env-file-if-exists in the dev and start scripts). On the servers
// they come from /etc/school-os/env, written from Parameter Store at boot.
import { z } from 'zod'
import { authConfigProblems, authEnvSchema, toAuthConfig, type AuthConfig } from './auth/config'

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const

/** An origin as the browser sends it: scheme, host and optional port, nothing else. */
function isOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value
  } catch {
    return false
  }
}

// Empty strings count as unset, so `SENTRY_DSN=` in an env file means "no Sentry" rather than "invalid URL".
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

const schema = z
  .object({
    NODE_ENV: optional(z.enum(['development', 'test', 'production'])).transform((v) => v ?? 'development'),
    PORT: optional(z.coerce.number().int().min(1).max(65535)).transform((v) => v ?? 3000),
    DATABASE_URL: z
      .string({ error: 'is required' })
      .min(1, 'is required')
      .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// connection string'),
    // platform_app, for /api/platform/* only. Optional until the platform console (Prompt 7) needs it.
    PLATFORM_DATABASE_URL: optional(
      z.string().refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// connection string'),
    ),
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
        (origins) => origins.every(isOrigin),
        'must be a comma-separated list of origins like https://app.example',
      ),
    // How many proxies in front of the server append to X-Forwarded-For (CloudFront and the load balancer: 2).
    // 0 trusts no header and uses the socket's address. Required in production (checked below).
    TRUSTED_PROXY_HOPS: optional(z.coerce.number().int().min(0).max(5)),
    // Key for the HMAC that turns client IPs into rate-limit and idempotency keys. Required in production.
    IP_HASH_SECRET: optional(z.string()),
  })
  // Sign-in (Prompt 5): AUTH_SECRET, AUTH_SECRET_PREVIOUS, SCHOOL_BASE_DOMAIN, in their own module.
  .extend(authEnvSchema.shape)
  .superRefine((v, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
    for (const [path, message] of authConfigProblems(v, v.NODE_ENV)) problem(path, message)
    if (v.NODE_ENV !== 'production') return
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
  databaseUrl: string
  /** platform_app: cross-school reads for /api/platform/*. */
  platformDatabaseUrl: string | undefined
  logLevel: LogLevel
  releaseSha: string
  sentryDsn: string | undefined
  appOrigins: string[]
  trustedProxyHops: number
  ipHashSecret: string
  /** Sign-in (src/auth/config.ts). */
  auth: AuthConfig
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
    databaseUrl: v.DATABASE_URL,
    platformDatabaseUrl: v.PLATFORM_DATABASE_URL,
    logLevel: v.LOG_LEVEL,
    releaseSha: v.RELEASE_SHA,
    sentryDsn: v.SENTRY_DSN,
    appOrigins: v.APP_ORIGINS,
    trustedProxyHops: v.TRUSTED_PROXY_HOPS ?? 0,
    ipHashSecret: v.IP_HASH_SECRET ?? DEV_IP_HASH_SECRET,
    auth: toAuthConfig(v, v.NODE_ENV),
  }
}
