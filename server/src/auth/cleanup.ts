// The hourly auth-cleanup job: deletes sign-in rows nobody can use any more, a day after they stopped working (so a
// support question about a sign-in from this morning can still be answered). Platform sessions are platform_app's:
// deleted through withPlatform when that database is configured.
import { and, isNull, lt, or, sql } from 'drizzle-orm'
import { authLockouts, otpChallenges, platformSessions, sessions } from '../db/auth-schema'
import type { Database } from '../db/pool'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'

const GRACE_MS = 24 * 3600 * 1000

export async function deleteExpiredAuth(
  db: Database,
  now: Date,
  platformDb?: PlatformDatabase,
): Promise<Record<string, number>> {
  const before = new Date(now.getTime() - GRACE_MS)
  const s = await db.delete(sessions).where(or(lt(sessions.expiresAt, before), lt(sessions.revokedAt, before)))
  const o = await db
    .delete(otpChallenges)
    .where(
      and(
        lt(otpChallenges.expiresAt, before),
        or(isNull(otpChallenges.ticketExpiresAt), lt(otpChallenges.ticketExpiresAt, before)),
      ),
    )
  const l = await db
    .delete(authLockouts)
    .where(
      and(
        lt(authLockouts.lastFailureAt, before),
        sql`(${authLockouts.lockedUntil} IS NULL OR ${authLockouts.lockedUntil} < ${now})`,
      ),
    )
  const p = platformDb
    ? await withPlatform(platformDb, (tx) =>
        tx
          .delete(platformSessions)
          .where(or(lt(platformSessions.expiresAt, before), lt(platformSessions.revokedAt, before))),
      )
    : undefined
  return {
    sessions: s.rowCount ?? 0,
    otpChallenges: o.rowCount ?? 0,
    lockouts: l.rowCount ?? 0,
    platformSessions: p?.rowCount ?? 0,
  }
}
