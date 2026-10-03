// AUTH_SECRET rotation safety: every stored authenticator secret is sealed under a key id ('v1:<key id>:...'). If a
// deploy drops a key (AUTH_SECRET changed without the old value in AUTH_SECRET_PREVIOUS), the people enrolled under it
// could never sign in again. The server checks at startup and refuses to keep running, naming the missing key ids.
//
// It runs after the server listens (the health contract: /api/health never waits on the database, which on staging
// starts after the app servers), retrying until the database answers.
import { sql } from 'drizzle-orm'
import { withPlatform } from '../db/school-scope'
import type { AppDeps } from '../http/types'
import type { Logger } from '../lib/logger'

/** Key ids that stored TOTP secrets were sealed under but that this process hasn't loaded. */
export async function missingTotpKeys(deps: Pick<AppDeps, 'db' | 'platformDb' | 'auth'>): Promise<string[]> {
  const query = (table: string) =>
    sql`SELECT DISTINCT split_part(totp_secret, ':', 2) AS key_id FROM ${sql.identifier(table)} WHERE totp_secret IS NOT NULL`
  const school = await deps.db.execute<{ key_id: string }>(query('user_credentials'))
  const platform = deps.platformDb
    ? await withPlatform(deps.platformDb, (tx) => tx.execute<{ key_id: string }>(query('platform_users')))
    : { rows: [] }
  const ids = new Set([...school.rows, ...platform.rows].map((r) => r.key_id))
  return [...ids].filter((id) => !deps.auth.secrets.hasKey(id)).sort()
}

/**
 * Checks in the background until the database answers; on a missing key logs it (fatal) and exits, so the deploy's
 * smoke test fails instead of the server running with authenticators nobody can use.
 */
export function checkTotpKeysInBackground({
  deps,
  log,
  exit,
  retryMs = 5_000,
}: {
  deps: Pick<AppDeps, 'db' | 'platformDb' | 'auth'>
  log: Logger
  exit: (code: number) => void
  retryMs?: number
}): { stop(): void; done: Promise<void> } {
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  const done = new Promise<void>((resolve) => {
    const attempt = async () => {
      if (stopped) return resolve()
      try {
        const missing = await missingTotpKeys(deps)
        if (missing.length) {
          log.fatal(
            { missingKeyIds: missing },
            `Authenticator secrets are sealed under key id(s) ${missing.join(', ')}, which this server hasn't loaded: ` +
              'put the old AUTH_SECRET in AUTH_SECRET_PREVIOUS. Exiting.',
          )
          exit(1)
        }
        resolve()
      } catch (error) {
        log.warn({ err: error }, 'TOTP key check: database not reachable yet; retrying')
        timer = setTimeout(() => void attempt(), retryMs)
      }
    }
    void attempt()
  })
  return {
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
    },
    done,
  }
}
