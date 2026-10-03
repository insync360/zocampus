// AUTH_SECRET rotation safety: every enrolled authenticator secret is sealed under a key id ('v1:<key id>:...'). If a
// deploy drops a key (AUTH_SECRET changed without the old value in AUTH_SECRET_PREVIOUS), the people enrolled under it
// can't sign in. The server checks after it starts listening (the database may not be up yet) and, while a key is
// missing, reports itself unhealthy (GET /api/health 503, so the deploy's smoke test fails and the load balancer
// stops sending traffic) and refuses authenticator sign-ins, logging the missing key ids at error. It does not exit:
// a process that exits is restarted by systemd every few seconds and flaps. It keeps re-checking, so it recovers
// once the secrets are re-sealed (another server with both keys) without a restart.
//
// Only enrolled secrets count: a pending one (set up but never confirmed) that can't be decrypted just means that
// person restarts enrolment.
import { sql } from 'drizzle-orm'
import { withPlatform } from '../db/school-scope'
import type { AppDeps } from '../http/types'
import type { Logger } from '../lib/logger'

/** Key ids that enrolled TOTP secrets were sealed under but that this process hasn't loaded. */
export async function missingTotpKeys(deps: Pick<AppDeps, 'db' | 'platformDb' | 'auth'>): Promise<string[]> {
  const school = await deps.db.execute<{ key_id: string }>(
    sql`SELECT DISTINCT split_part(totp_secret, ':', 2) AS key_id FROM user_credentials
         WHERE totp_secret IS NOT NULL AND totp_enabled_at IS NOT NULL`,
  )
  // The platform team's enrolled authenticators (migration 0009: an account mid-enrolment has none confirmed yet).
  const platform = deps.platformDb
    ? await withPlatform(deps.platformDb, (tx) =>
        tx.execute<{ key_id: string }>(
          sql`SELECT DISTINCT split_part(totp_secret, ':', 2) AS key_id FROM platform_users
               WHERE totp_secret IS NOT NULL AND totp_enabled_at IS NOT NULL`,
        ),
      )
    : { rows: [] }
  const ids = new Set([...school.rows, ...platform.rows].map((r) => r.key_id))
  return [...ids].filter((id) => !deps.auth.secrets.hasKey(id)).sort()
}

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  '57P01',
  '57P03',
])

/** A database that isn't reachable (yet): expected while staging's database starts, so only a warning. */
export function isConnectionError(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string' && (CONNECTION_CODES.has(code) || code.startsWith('08'))) return true
    const message = String((current as { message?: unknown }).message ?? '')
    if (/timeout|Connection terminated|connect ECONN/i.test(message)) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

export interface TotpKeyCheck {
  stop(): void
  /** Resolves after the first check that reached the database (whatever it found). */
  firstResult: Promise<string[]>
}

export function checkTotpKeysInBackground({
  deps,
  log,
  retryMs = 5_000,
  recheckMs = 60_000,
  errorAfter = 5,
}: {
  deps: Pick<AppDeps, 'db' | 'platformDb' | 'auth'>
  log: Logger
  retryMs?: number
  recheckMs?: number
  /** Failures other than "can't connect" (permissions, a missing table) are logged at error from this attempt on. */
  errorAfter?: number
}): TotpKeyCheck {
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  let failures = 0
  let resolveFirst: (missing: string[]) => void = () => {}
  const firstResult = new Promise<string[]>((resolve) => (resolveFirst = resolve))
  const schedule = (ms: number) => {
    if (!stopped) timer = setTimeout(() => void attempt(), ms)
  }
  const attempt = async () => {
    if (stopped) return
    let missing: string[]
    try {
      missing = await missingTotpKeys(deps)
    } catch (error) {
      failures += 1
      const level = isConnectionError(error) || failures < errorAfter ? 'warn' : 'error'
      log[level]({ err: error, attempt: failures }, 'TOTP key check failed; retrying')
      schedule(retryMs)
      return
    }
    failures = 0
    const before = deps.auth.keyState.missingTotpKeyIds
    deps.auth.keyState.missingTotpKeyIds = missing
    resolveFirst(missing)
    if (missing.length) {
      log.error(
        { missingKeyIds: missing },
        `Authenticator secrets are sealed under key id(s) ${missing.join(', ')}, which this server hasn't loaded: ` +
          'put the old AUTH_SECRET in AUTH_SECRET_PREVIOUS. Unhealthy until then; authenticator sign-in is off.',
      )
      schedule(recheckMs)
    } else if (before.length) {
      log.info('TOTP key check: every enrolled secret can be read again; healthy')
    }
  }
  void attempt()
  return {
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
    },
    firstResult,
  }
}

/** The authenticator step refuses while a key is missing (the code couldn't be checked for everyone). */
export function totpUnavailable(deps: Pick<AppDeps, 'auth'>): boolean {
  return deps.auth.keyState.missingTotpKeyIds.length > 0
}
