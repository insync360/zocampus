// Postgres implementations of the idempotency and rate-limit stores (the contracts live next to their middleware in
// src/http). Times always come from the caller's clock, never from the database's now(), so tests control them.
import { and, eq, lte, or, sql } from 'drizzle-orm'
import {
  IdempotencyClaimLostError,
  isAnonymousScope,
  type ClaimInput,
  type ClaimRef,
  type ClaimResult,
  type IdempotencyStore,
  type StoredResponse,
} from '../http/idempotency'
import type { RateLimitStore } from '../http/rate-limit'
import type { Database, Transaction } from './pool'
import { idempotencyKeys, rateLimitCounters } from './schema'

/** The row is still this request's claim (not completed, not taken over by a retry). */
function mine({ scope, key, claimId }: ClaimRef) {
  const t = idempotencyKeys
  return and(eq(t.scope, scope), eq(t.key, key), eq(t.claimId, claimId), eq(t.status, 'in_progress'))
}

function completeWith(db: Database | Transaction, claim: ClaimRef, response: StoredResponse) {
  return db
    .update(idempotencyKeys)
    .set({
      status: 'completed',
      responseStatus: response.status,
      // Never stored before sign-in (see src/http/idempotency.ts); a 0003 CHECK enforces it too.
      responseBody: isAnonymousScope(claim.scope) ? null : response.body,
      responseContentType: response.contentType,
    })
    .where(mine(claim))
}

export class PgIdempotencyStore implements IdempotencyStore {
  constructor(private readonly db: Database) {}

  async claim(input: ClaimInput): Promise<ClaimResult> {
    const t = idempotencyKeys
    // One statement, so two concurrent requests with the same key can't both claim it: the second waits on the
    // first's row lock, then sees the conflict and gets nothing back.
    const claimed = await this.db
      .insert(t)
      .values({
        scope: input.scope,
        key: input.key,
        schoolId: input.schoolId ?? null,
        method: input.method,
        path: input.path,
        requestHash: input.requestHash,
        status: 'in_progress',
        claimId: input.claimId,
        createdAt: input.now,
        expiresAt: input.expiresAt,
      })
      .onConflictDoUpdate({
        target: [t.scope, t.key],
        set: {
          schoolId: sql`excluded.school_id`,
          method: sql`excluded.method`,
          path: sql`excluded.path`,
          requestHash: sql`excluded.request_hash`,
          status: 'in_progress',
          claimId: sql`excluded.claim_id`,
          responseStatus: null,
          responseBody: null,
          responseContentType: null,
          createdAt: sql`excluded.created_at`,
          expiresAt: sql`excluded.expires_at`,
        },
        setWhere: or(
          lte(t.expiresAt, input.now),
          and(eq(t.status, 'in_progress'), lte(t.createdAt, input.staleBefore), eq(t.requestHash, input.requestHash)),
        ),
      })
      .returning({ key: t.key })
    if (claimed.length) return { claimed: true }

    const [row] = await this.db
      .select()
      .from(t)
      .where(and(eq(t.scope, input.scope), eq(t.key, input.key)))
    if (!row) return { claimed: false, existing: null }
    return {
      claimed: false,
      existing: {
        requestHash: row.requestHash,
        status: row.status,
        response:
          row.status === 'completed' && row.responseStatus !== null
            ? { status: row.responseStatus, body: row.responseBody ?? '', contentType: row.responseContentType }
            : null,
      },
    }
  }

  async complete(claim: ClaimRef, response: StoredResponse): Promise<void> {
    await completeWith(this.db, claim, response)
  }

  async completeIn(tx: Transaction, claim: ClaimRef, response: StoredResponse): Promise<void> {
    const result = await completeWith(tx, claim, response)
    // 0 rows: a retry took the claim over (this request outlived the takeover timeout) and may be writing too. Throw,
    // so this request's transaction rolls back instead of committing a second write.
    if (!result.rowCount) throw new IdempotencyClaimLostError()
  }

  async release(claim: ClaimRef): Promise<void> {
    await this.db.delete(idempotencyKeys).where(mine(claim))
  }

  async deleteExpired(now: Date): Promise<number> {
    const result = await this.db.delete(idempotencyKeys).where(lte(idempotencyKeys.expiresAt, now))
    return result.rowCount ?? 0
  }
}

export class PgRateLimitStore implements RateLimitStore {
  constructor(private readonly db: Database) {}

  async hit(key: string, windowStart: Date, expiresAt: Date): Promise<number> {
    const t = rateLimitCounters
    const [row] = await this.db
      .insert(t)
      .values({ key, windowStart, count: 1, expiresAt })
      .onConflictDoUpdate({ target: [t.key, t.windowStart], set: { count: sql`${t.count} + 1` } })
      .returning({ count: t.count })
    return row!.count
  }

  async release(key: string, windowStart: Date): Promise<void> {
    const t = rateLimitCounters
    await this.db
      .update(t)
      .set({ count: sql`greatest(${t.count} - 1, 0)` })
      .where(and(eq(t.key, key), eq(t.windowStart, windowStart)))
  }

  async deleteExpired(now: Date): Promise<number> {
    const result = await this.db.delete(rateLimitCounters).where(lte(rateLimitCounters.expiresAt, now))
    return result.rowCount ?? 0
  }
}
