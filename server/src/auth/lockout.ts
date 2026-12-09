// Account lockout (AUTH-6): 5 failed attempts in a row (within 15 minutes) lock the subject for 15 minutes; 10 for
// staff passwords (PASSWORD_MAX_FAILURES; owner decision 9 Dec 2026: sign-in is limited per person, and the network
// address is only a backstop, limits.ts). A subject is an HMAC of what was attacked: a phone ("phone:+91..."), a
// sign-in name ("login:..."), an authenticator ("totp:<user id>"), a platform account. Everything is in Postgres (auth_lockouts), so a database the API can't reach
// fails the sign-in itself: lockouts fail closed by construction.
//
// Every check *reserves* its attempt first, counting it as a failure under a row lock, and success clears the count.
// So requests sent in parallel can't each pass a "not locked" check before any of them records its failure: the
// sixth of them finds the lock, however they interleave.
import { eq, inArray } from 'drizzle-orm'
import type { Database } from '../db/pool'
import { authLockouts } from '../db/auth-schema'
import { AppError } from '../lib/errors'
import type { SubjectKey } from './crypto'

export const MAX_FAILURES = 5
/** Staff passwords: failed attempts per sign-in name and per account before the lock (the platform keeps 5). */
export const PASSWORD_MAX_FAILURES = 10
export const FAILURE_WINDOW_MS = 15 * 60_000
export const LOCK_MS = 15 * 60_000

export function lockedError(until: Date, now: Date): AppError {
  const seconds = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000))
  return new AppError('account_locked', 'Too many failed attempts. Try again in 15 minutes.', {
    headers: { 'retry-after': String(seconds) },
  })
}

/** Throws account_locked while the subject is locked under any loaded key (read only: asking for a new code). */
export async function assertNotLocked(db: Database, subject: SubjectKey, now: Date): Promise<void> {
  const rows = await db.select().from(authLockouts).where(inArray(authLockouts.subjectHash, subject.hashes))
  for (const row of rows) if (row.lockedUntil && row.lockedUntil > now) throw lockedError(row.lockedUntil, now)
}

/**
 * Reserves one attempt: throws account_locked if the subject is locked (under the current key or one kept from
 * before a rotation); otherwise counts the attempt as a failure on the current key's row (cleared by clearFailures
 * on success) and returns whether this attempt is the one that locks the subject.
 */
export async function reserveAttempt(
  db: Database,
  subject: SubjectKey,
  now: Date,
  { maxFailures = MAX_FAILURES }: { maxFailures?: number } = {},
): Promise<{ locks: boolean }> {
  const windowStart = new Date(now.getTime() - FAILURE_WINDOW_MS)
  return db.transaction(async (tx) => {
    const t = authLockouts
    await tx
      .insert(t)
      .values({ subjectHash: subject.hash, failures: 0, lastFailureAt: now, lockedUntil: null })
      .onConflictDoNothing()
    const rows = await tx.select().from(t).where(inArray(t.subjectHash, subject.hashes)).for('update')
    for (const other of rows)
      if (other.lockedUntil && other.lockedUntil > now) throw lockedError(other.lockedUntil, now)
    const row = rows.find((r) => r.subjectHash === subject.hash)!
    // A failure long after the last one, or after a lock ended, starts a new run.
    const fresh = row.lockedUntil !== null || row.lastFailureAt <= windowStart
    const failures = (fresh ? 0 : row.failures) + 1
    const locks = failures >= maxFailures
    await tx
      .update(t)
      .set({
        failures: locks ? 0 : failures,
        lastFailureAt: now,
        lockedUntil: locks ? new Date(now.getTime() + LOCK_MS) : null,
      })
      .where(eq(t.subjectHash, subject.hash))
    return { locks }
  })
}

export async function clearFailures(db: Database, subject: SubjectKey): Promise<void> {
  await db.delete(authLockouts).where(inArray(authLockouts.subjectHash, subject.hashes))
}
