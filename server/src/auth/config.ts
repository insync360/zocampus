// Sign-in configuration (Prompt 5), read with the rest of the config by loadConfig but kept in its own keys and file.
//
//   AUTH_SECRET            ≥ 32 bytes. Keys for code and phone HMACs and TOTP-secret encryption are derived from it.
//                          Required in production, where the development default is refused.
//   AUTH_SECRET_PREVIOUS   comma-separated older secrets, kept during a rotation so TOTP secrets still decrypt.
//   SCHOOL_BASE_DOMAIN     e.g. schoolos.in: <school>.schoolos.in picks the school. Unset locally (use ?school= or the
//                          X-School header, which only development and tests accept). Required in production.
//   SCHOOL_RESOLUTION      subdomain (default): the address picks the school. default: every request is for
//                          DEFAULT_SCHOOL, for a deployment on one host with no school addresses yet (staging on its
//                          *.cloudfront.net host until it has a domain). In production, subdomain needs
//                          SCHOOL_BASE_DOMAIN and default needs DEFAULT_SCHOOL.
//   DEFAULT_SCHOOL         the subdomain of the school SCHOOL_RESOLUTION=default serves.
//   APP_BASE_URL           https://... where the app is, for invite links when there are no school addresses.
//   TRUST_FORWARDED_HOST   true: read the viewer's host from X-Forwarded-Host. Terraform sets it together with the
//                          CloudFront function that always overwrites that header (CloudFront doesn't pass Host on).
//                          Required for SCHOOL_RESOLUTION=subdomain in production.
//   APP_ENV                staging | production (Parameter Store): SCHOOL_RESOLUTION=default and AUTH_LOG_CODES are
//                          refused in production.
//   APP_API_HOST           the native app's API host (api.zocampus.in; api.staging.zocampus.in), with a port only
//                          locally. Only there: Authorization: Bearer with an app session, the school from X-School,
//                          and no cookies at all. Unset: no request is an app request (the app routes answer 404).
//   AUTH_LOG_CODES         true: the log sender writes codes and invite links to the log (development and tests
//                          always; staging sets it, "code from the log"). Production must not: until the WhatsApp/SMS
//                          adapters (Prompt 21), anyone who can read the logs could sign in as any parent.
import { z } from 'zod'

export const DEV_AUTH_SECRET = 'dev-only-auth-secret-not-for-production-use'

export interface AuthConfig {
  secret: string
  previousSecrets: string[]
  /** Lowercase, no leading dot. */
  schoolBaseDomain: string | undefined
  /** How a request finds its school: its address (subdomain), or always the one default school. */
  schoolResolution: 'subdomain' | 'default'
  defaultSchool: string | undefined
  /** Where the app is, for invite links without school addresses. */
  appBaseUrl: string | undefined
  /** Read the viewer's host from X-Forwarded-Host (only ever set by our CloudFront function). */
  trustForwardedHost: boolean
  /** Production: `__Host-` cookies with Secure. Locally plain names (http://localhost). */
  secureCookies: boolean
  /** Development and tests: ?school= and X-School pick the school, and /api/dev/outbox exists. */
  devSchoolOverride: boolean
  /** Whether the log sender may write codes and invite links to the log. */
  logCodes: boolean
  /** The native app's API host (lowercase, a port only locally), or undefined when there is none. */
  apiHost: string | undefined
}

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const authEnvSchema = z.object({
  AUTH_SECRET: optional(z.string()),
  AUTH_SECRET_PREVIOUS: optional(z.string()),
  AUTH_LOG_CODES: optional(z.enum(['true', 'false'])),
  TRUST_FORWARDED_HOST: optional(z.enum(['true', 'false'])),
  APP_ENV: optional(z.string()),
  SCHOOL_RESOLUTION: optional(z.enum(['subdomain', 'default'])),
  DEFAULT_SCHOOL: optional(z.string().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, 'must be a school subdomain')),
  APP_BASE_URL: optional(
    z.string().refine((v) => /^https?:\/\/[^/\s]+$/.test(v), 'must be an origin like https://app.example (no path)'),
  ),
  APP_API_HOST: optional(
    z
      .string()
      .transform((v) => v.trim().toLowerCase())
      .refine(
        (v) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/.test(v),
        'must be a hostname like api.zocampus.in (no scheme or path)',
      ),
  ),
  SCHOOL_BASE_DOMAIN: optional(
    z
      .string()
      .transform((v) => v.trim().toLowerCase().replace(/^\./, ''))
      .refine((v) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v), 'must be a domain'),
  ),
})

export type AuthEnv = z.output<typeof authEnvSchema>

/** Problems with the auth variables for this environment, as [variable, message]. */
export function authConfigProblems(env: AuthEnv, nodeEnv: string): [string, string][] {
  const problems: [string, string][] = []
  if (env.AUTH_SECRET !== undefined && Buffer.byteLength(env.AUTH_SECRET) < 32) {
    problems.push(['AUTH_SECRET', 'must be at least 32 bytes'])
  }
  if (nodeEnv === 'production') {
    if (env.AUTH_SECRET === undefined) problems.push(['AUTH_SECRET', 'is required in production'])
    else if (env.AUTH_SECRET === DEV_AUTH_SECRET) problems.push(['AUTH_SECRET', 'must not be the development key'])
    // Which deployment this is decides what is allowed, so it must be stated, and spelled right (fail closed).
    if (env.APP_ENV !== 'staging' && env.APP_ENV !== 'production') {
      problems.push(['APP_ENV', 'must be staging or production when NODE_ENV=production'])
    }
    const realProduction = env.APP_ENV !== 'staging'
    if (env.SCHOOL_RESOLUTION === 'default') {
      if (realProduction) problems.push(['SCHOOL_RESOLUTION', 'default is for staging only (one host, one school)'])
      if (env.DEFAULT_SCHOOL === undefined) {
        problems.push(['DEFAULT_SCHOOL', 'is required with SCHOOL_RESOLUTION=default'])
      }
    } else {
      if (env.SCHOOL_BASE_DOMAIN === undefined) {
        problems.push(['SCHOOL_BASE_DOMAIN', 'is required in production (schools sign in at <school>.<domain>)'])
      }
      if (env.TRUST_FORWARDED_HOST !== 'true') {
        problems.push([
          'TRUST_FORWARDED_HOST',
          'is required with SCHOOL_RESOLUTION=subdomain in production (the edge passes the viewer host)',
        ])
      }
    }
    if (realProduction && env.AUTH_LOG_CODES === 'true') {
      problems.push(['AUTH_LOG_CODES', 'must not be true in production (anyone reading logs could sign in)'])
    }
    if (env.APP_BASE_URL !== undefined && !env.APP_BASE_URL.startsWith('https://')) {
      problems.push(['APP_BASE_URL', 'must be https in production'])
    }
  }
  for (const old of (env.AUTH_SECRET_PREVIOUS ?? '').split(',').filter(Boolean)) {
    if (Buffer.byteLength(old.trim()) < 32) problems.push(['AUTH_SECRET_PREVIOUS', 'each must be at least 32 bytes'])
  }
  return problems
}

export function toAuthConfig(env: AuthEnv, nodeEnv: 'development' | 'test' | 'production'): AuthConfig {
  return {
    secret: env.AUTH_SECRET ?? DEV_AUTH_SECRET,
    previousSecrets: (env.AUTH_SECRET_PREVIOUS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    schoolBaseDomain: env.SCHOOL_BASE_DOMAIN,
    schoolResolution: env.SCHOOL_RESOLUTION ?? 'subdomain',
    defaultSchool: env.DEFAULT_SCHOOL,
    appBaseUrl: env.APP_BASE_URL,
    trustForwardedHost: env.TRUST_FORWARDED_HOST === 'true',
    secureCookies: nodeEnv === 'production',
    devSchoolOverride: nodeEnv !== 'production',
    logCodes: nodeEnv !== 'production' || (env.AUTH_LOG_CODES === 'true' && env.APP_ENV === 'staging'),
    apiHost: env.APP_API_HOST,
  }
}
