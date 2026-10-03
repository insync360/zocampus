// The platform-owner command's logic (`node dist/platform-owner.js --email <address> [--name <name>] [--reissue]`;
// the entry is ./platform-owner-cli.ts). On AWS, scripts/ops/create-platform-owner.sh runs it through the SSM tunnel,
// as platform_app with an IAM token in a file; locally it uses PLATFORM_DATABASE_URL from .env.
//
// Output contract: the enrolment link, and only the link, on stdout (one line), for the operator's terminal. The log
// (JSON lines on stderr) says "enrolment link issued" with a masked email, never the token or the link. Exit codes:
// 0 issued, 1 failure, 2 bad usage or a refusal (an owner with a password exists, an open link, ...).
import { randomUUID } from 'node:crypto'
import type { DestinationStream } from 'pino'
import { enrolmentLink, issueOwnerEnrolment, OwnerEnrolmentRefused } from '../auth/platform-owner'
import { maskEmail, normalizeEmail } from '../auth/phone'
import { dbConnection, describeDb, isAuthFailureInChain, type DbSettings } from '../db/connection'
import { createPool, MIGRATE_CONNECT_TIMEOUT_MS } from '../db/pool'
import { remoteRoleSettings } from '../db/seed/seed-settings'
import { createPlatformDatabase, type PlatformDatabase } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { createLogger } from '../lib/logger'

export const USAGE = 'Usage: platform-owner --email <address> [--name <name>] [--reissue]'

export class UsageError extends Error {
  override name = 'UsageError'
}

export interface OwnerArgs {
  email: string
  name?: string
  reissue: boolean
}

export function parseOwnerArgs(argv: string[]): OwnerArgs {
  let email: string | undefined
  let name: string | undefined
  let reissue = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const value = () => {
      const next = argv[++i]
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value. ${USAGE}`)
      return next
    }
    if (arg === '--email') email = value()
    else if (arg === '--name') name = value()
    else if (arg === '--reissue') reissue = true
    else throw new UsageError(`Unknown argument ${JSON.stringify(arg)}. ${USAGE}`)
  }
  if (!email) throw new UsageError(`--email is required. ${USAGE}`)
  if (!normalizeEmail(email)) throw new UsageError('--email must be an email address, like you@zocampus.in.')
  return { email, name, reissue }
}

export interface OwnerSettings {
  platform: DbSettings
  /** Through the ops tunnel (OPS_DB_AUTH=password). */
  remote: boolean
  /** Where the app is: the link's origin. */
  origin: string
}

const ORIGIN = /^https?:\/\/[^/\s]+$/

/**
 *   (default)                PLATFORM_DATABASE_URL (local); the link's origin is APP_BASE_URL, else the first of
 *                            APP_ORIGINS, else http://localhost:5173.
 *   OPS_DB_AUTH=password     an AWS database through the tunnel: OPS_PLATFORM_DB_USER (platform_app) with
 *                            OPS_PLATFORM_DB_PASSWORD_FILE (an IAM token the script minted and re-mints), and the
 *                            DB_HOST, DB_PORT, DB_NAME, DB_SSL_CA, DB_TUNNEL_HOST, DB_TUNNEL_PORT the seed uses.
 *                            APP_BASE_URL (https) is required, and APP_ENV must be staging or production.
 */
export function ownerSettings(env: Record<string, string | undefined>): OwnerSettings {
  const value = (name: string) => env[name] || undefined
  const auth = value('OPS_DB_AUTH')
  const problems: string[] = []
  let platform: DbSettings | undefined
  if (!auth) {
    const url = value('PLATFORM_DATABASE_URL')
    if (!url) problems.push('PLATFORM_DATABASE_URL must be set (copy .env.example to .env)')
    else platform = { kind: 'url', url }
  } else if (auth !== 'password') {
    problems.push('OPS_DB_AUTH must be "password" (or unset, for PLATFORM_DATABASE_URL)')
  } else {
    platform = remoteRoleSettings(env, 'OPS_PLATFORM_DB_USER', 'OPS_PLATFORM_DB_PASSWORD_FILE', 'OPS_DB_AUTH', problems)
  }
  const remote = auth === 'password'
  const production = value('NODE_ENV') === 'production'
  if ((remote || production) && value('APP_ENV') !== 'staging' && value('APP_ENV') !== 'production') {
    problems.push('APP_ENV must be staging or production for a real environment')
  }
  const base = value('APP_BASE_URL')
  const fallback = remote || production ? undefined : value('APP_ORIGINS')?.split(',')[0]?.trim() || undefined
  const origin = (base ?? fallback ?? (remote || production ? undefined : 'http://localhost:5173'))?.replace(/\/+$/, '')
  if (!origin) problems.push('APP_BASE_URL is required (where the app is, for the link)')
  else if (!ORIGIN.test(origin)) problems.push('APP_BASE_URL must be an origin like https://app.example (no path)')
  else if ((remote || production) && !origin.startsWith('https://')) problems.push('APP_BASE_URL must be https')
  if (problems.length || !platform || !origin) {
    throw new UsageError(`Invalid settings:\n${[...new Set(problems)].map((p) => `  - ${p}`).join('\n')}`)
  }
  return { platform, remote, origin }
}

export interface RunOptions {
  argv: string[]
  env: Record<string, string | undefined>
  /** Receives the link, and nothing else. */
  stdout: { write(text: string): unknown }
  /** The log's destination (stderr in the CLI). */
  logDestination?: DestinationStream
  clock?: Clock
  /** Tests pass their own database; otherwise one pool from the settings, closed at the end. */
  platformDb?: PlatformDatabase
}

export async function runPlatformOwner(options: RunOptions): Promise<number> {
  const { env } = options
  const log = createLogger({ level: 'info', release: env.RELEASE_SHA || 'dev', destination: options.logDestination })
  let args: OwnerArgs
  let settings: OwnerSettings
  try {
    args = parseOwnerArgs(options.argv)
    settings = ownerSettings(env)
  } catch (error) {
    if (error instanceof UsageError) {
      log.error(error.message)
      return 2
    }
    throw error
  }
  const email = normalizeEmail(args.email)!
  let pool: ReturnType<typeof createPool> | undefined
  let db = options.platformDb
  if (!db) {
    pool = createPool({
      connection: dbConnection(settings.platform),
      log,
      max: 1,
      applicationName: 'school-os-platform-owner',
      ...(settings.remote ? { connectionTimeoutMs: MIGRATE_CONNECT_TIMEOUT_MS } : {}),
    })
    db = createPlatformDatabase(pool)
    if (settings.remote) log.info({ platform: describeDb(settings.platform) }, 'connecting through the tunnel')
  }
  try {
    const issued = await issueOwnerEnrolment(db, {
      email,
      name: args.name,
      reissue: args.reissue,
      // The database's clock unless a test fixes the time.
      now: options.clock?.now(),
      requestId: `ops:${randomUUID()}`,
    })
    log.info(
      {
        recipient: maskEmail(email),
        platformUserId: issued.platformUserId,
        created: issued.created,
        revoked: issued.revoked,
        expiresAt: issued.expiresAt.toISOString(),
      },
      'enrolment link issued',
    )
    options.stdout.write(`${enrolmentLink(settings.origin, issued.token)}\n`)
    return 0
  } catch (error) {
    if (error instanceof OwnerEnrolmentRefused) {
      log.warn({ recipient: maskEmail(email), reason: error.reason }, `refused: ${error.message}`)
      return 2
    }
    log.error({ err: error }, 'issuing the enrolment link failed')
    if (settings.remote && isAuthFailureInChain(error)) {
      log.error(
        'the database rejected the sign-in (28P01/28000): your credentials need rds-db:connect as platform_app, ' +
          'and the token must be minted for DB_HOST and DB_PORT exactly.',
      )
    }
    return 1
  } finally {
    await pool?.end()
  }
}
