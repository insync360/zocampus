// Account lockout (AUTH-6): 5 failed attempts in a row (within 15 minutes) lock the subject for 15 minutes. A subject
// is an HMAC of what was attacked: a phone ("phone:+91..."), a sign-in name ("login:..."), an authenticator
// ("totp:<user id>"), a platform account. Success clears the count. Everything is in Postgres (auth_lockouts), so a
// database the API can't reach fails the sign-in itself: lockouts fail closed by construction.
import { eq, sql } from 'drizzle-orm'
import type { Database } from '../db/pool'
import { authLockouts } from '../db/auth-schema'
import { AppError } from '../lib/errors'

export const MAX_FAILURES = 5
export const FAILURE_WINDOW_MS = 15 * 60_000
export const LOCK_MS = 15 * 60_000

export function lockedError(until: Date, now: Date): AppError {
  const seconds = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000))
  return new AppError('account_locked', 'Too many failed attempts. Try again in 15 minutes.', {
    headers: { 'retry-after': String(seconds) },
  })
}

/** Throws account_locked while the subject is locked. */
export async function assertNotLocked(db: Database, subjectHash: string, now: Date): Promise<void> {
  const [row] = await db.select().from(authLockouts).where(eq(authLockouts.subjectHash, subjectHash))
  if (row?.lockedUntil && row.lockedUntil > now) throw lockedError(row.lockedUntil, now)
}

/** Records one failure. Returns true when this failure locked the subject. */
export async function recordFailure(db: Database, subjectHash: string, now: Date): Promise<boolean> {
  const windowStart = new Date(now.getTime() - FAILURE_WINDOW_MS)
  const t = authLockouts
  const [row] = await db
    .insert(t)
    .values({ subjectHash, failures: 1, lastFailureAt: now, lockedUntil: null })
    .onConflictDoUpdate({
      target: t.subjectHash,
      set: {
        // A failure long after the last one (or after a lock ended) starts a new run.
        failures: sql`CASE WHEN ${t.lastFailureAt} <= ${windowStart} OR ${t.lockedUntil} IS NOT NULL
                      THEN 1 ELSE ${t.failures} + 1 END`,
        lastFailureAt: now,
        lockedUntil: null,
      },
    })
    .returning({ failures: t.failures })
  if ((row?.failures ?? 0) < MAX_FAILURES) return false
  await db
    .update(t)
    .set({ lockedUntil: new Date(now.getTime() + LOCK_MS), failures: 0 })
    .where(eq(t.subjectHash, subjectHash))
  return true
}

export async function clearFailures(db: Database, subjectHash: string): Promise<void> {
  await db.delete(authLockouts).where(eq(authLockouts.subjectHash, subjectHash))
}
