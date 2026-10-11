// Idempotency keys for writes. A route opts in with `idempotent()`; the client sends an Idempotency-Key header (a
// UUID) and reuses it when it retries, so a retried write (a flaky school network, an offline queue resending) runs
// once.
//
// - First request with a key: claimed ("in_progress"), the handler runs, a successful (2xx/3xx) response is stored
//   for 24 hours ("completed").
// - Same key and same request again: the stored response is returned (Idempotent-Replayed: true); nothing runs.
// - Same key, different request (method, path, query or body): 422 idempotency_key_reused.
// - Same key while the first is still running: 409 idempotency_in_progress.
// - A failed attempt (4xx/5xx or an exception) releases the key, so the client can retry with it after fixing the
//   problem or signing in again.
//
// Keys are scoped to the signed-in user, or to the client IP before sign-in, so one user can never replay another
// user's response. Before sign-in (an `ip:` scope) the response body is never stored, since a shared or re-assigned
// address could otherwise hand one person's response to another: the key still dedupes (the write runs once), and a
// replay gets 409 idempotency_already_processed instead of the response.
import { createHash } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import type { Transaction } from '../db/pool'
import { AppError } from '../lib/errors'
import { keyedHash } from '../lib/keyed-hash'
import { isUuid, uuidv7 } from '../lib/uuid'
import { clientIp } from './client-ip'
import type { AppEnv } from './types'

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000
/**
 * A claim older than this with no response is treated as abandoned (the server died mid-request) and a retry may take
 * it over. It must stay well above the longest a write can take: the pool's statement timeout is 30 s.
 */
export const IN_PROGRESS_TIMEOUT_MS = 2 * 60 * 1000

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** A key scoped to a client IP (before sign-in): its response body is never stored or replayed. */
export function isAnonymousScope(scope: string): boolean {
  return scope.startsWith('ip:')
}

export interface StoredResponse {
  status: number
  body: string
  contentType: string | null
}

export interface IdempotencyRecord {
  requestHash: string
  status: 'in_progress' | 'completed'
  response: StoredResponse | null
}

/** Identifies one request's claim: complete() and release() only act while that claim is still the current one. */
export interface ClaimRef {
  scope: string
  key: string
  /** Fresh per request, so a request whose claim was taken over can't overwrite or delete its successor's. */
  claimId: string
}

export interface ClaimInput extends ClaimRef {
  /** The signed-in school, recorded with the key (its scope already names it). */
  schoolId?: string
  requestHash: string
  method: string
  path: string
  now: Date
  expiresAt: Date
  /** An in-progress claim created at or before this may be taken over. */
  staleBefore: Date
}

export type ClaimResult = { claimed: true } | { claimed: false; existing: IdempotencyRecord | null }

export interface IdempotencyStore {
  /**
   * Atomically claims (scope, key) for this request. Succeeds when the key is new, expired, or an abandoned claim
   * for the same request; otherwise returns what is there.
   */
  claim(input: ClaimInput): Promise<ClaimResult>
  complete(claim: ClaimRef, response: StoredResponse): Promise<void>
  /** complete(), inside the caller's transaction: the response is stored if and only if the write commits. */
  completeIn(tx: Transaction, claim: ClaimRef, response: StoredResponse): Promise<void>
  release(claim: ClaimRef): Promise<void>
  /** Deletes expired keys (the idempotency-cleanup job). Returns how many went. */
  deleteExpired(now: Date): Promise<number>
}

/** completeIdempotentIn() found its claim taken over by a retry: the caller's transaction must roll back. */
// An AppError, so the client gets the same 409 idempotency_in_progress a concurrent duplicate gets (the retry that
// took over is the one still running), and it is neither logged as unexpected nor sent to Sentry.
export class IdempotencyClaimLostError extends AppError {
  override name = 'IdempotencyClaimLostError'
  constructor() {
    super('idempotency_in_progress', 'A request with this Idempotency-Key is still being processed.', {
      headers: { 'retry-after': '1' },
    })
  }
}

/**
 * What makes two requests "the same" for a key. `role`: a school session's active role, so a request first run in one
 * role is never replayed in another (someone who is both admin and teacher shares one key scope, and a replay counts
 * as the original run's scope check, below).
 */
export function requestHash(method: string, pathAndQuery: string, body: string, role?: string): string {
  const roleLine = role ? `\nrole:${role}` : ''
  return createHash('sha256').update(`${method}\n${pathAndQuery}\n${body}${roleLine}`).digest('hex')
}

export interface IdempotentOptions {
  /**
   * Scope keys to the signed-in user, and fail (500, logged: a wiring bug) when there is none. On by default, for
   * every /api/v1 and /api/platform route: the sign-in middleware must run before idempotent(). Turn it off only for
   * routes used before sign-in, which are then scoped to the client IP.
   */
  requireUser?: boolean
  /** How long a claim with no response counts as still running before a retry may take it over. */
  inProgressTimeoutMs?: number
  /**
   * false: the key still makes the write run once, but its response body is never kept (idempotency_keys is readable
   * by every connection of the app, so a body that must not be seen outside its realm is not put there: a platform
   * ticket's internal notes, Prompt 33). A replay then gets 409 idempotency_already_processed and the client reads
   * the record again.
   */
  storeBody?: boolean
}

export function idempotent({
  requireUser = true,
  inProgressTimeoutMs = IN_PROGRESS_TIMEOUT_MS,
  storeBody = true,
}: IdempotentOptions = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const method = c.req.method
    if (!WRITE_METHODS.has(method)) return next()
    if (requireUser && !c.var.userId && !c.var.platformUserId) {
      throw new Error('idempotent() found no signed-in user: the sign-in middleware must run before it on this route')
    }

    const header = c.req.header('idempotency-key')
    if (!header) {
      throw new AppError('idempotency_key_required', 'This request needs an Idempotency-Key header (a UUID).')
    }
    if (!isUuid(header)) throw new AppError('idempotency_key_invalid', 'The Idempotency-Key header must be a UUID.')
    const key = header.toLowerCase()

    const { clock, config, stores } = c.var.deps
    // Signed in: the person in this school ('user:<id>@<school>'), so someone in two schools has two key spaces; the
    // platform team: 'platform:<id>'. Before sign-in the scope is the client IP, as an HMAC so the table holds no raw
    // or reversible addresses.
    const scope = c.var.userId
      ? c.var.schoolId
        ? `user:${c.var.userId}@${c.var.schoolId}`
        : `user:${c.var.userId}`
      : c.var.platformUserId
        ? `platform:${c.var.platformUserId}`
        : `ip:${keyedHash(config.ipHashSecret, clientIp(c, config.trustedProxyHops)).slice(0, 32)}`
    const url = new URL(c.req.url)
    const path = url.pathname + url.search
    const hash = requestHash(method, path, await c.req.text(), c.var.session?.activeRole)
    const now = clock.now()
    const claim: ClaimRef = { scope, key, claimId: uuidv7(now.getTime()) }

    const result = await stores.idempotency.claim({
      ...claim,
      schoolId: c.var.userId ? c.var.schoolId : undefined,
      requestHash: hash,
      method,
      path: url.pathname,
      now,
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
      staleBefore: new Date(now.getTime() - inProgressTimeoutMs),
    })

    if (!result.claimed) {
      const existing = result.existing
      if (existing && existing.requestHash !== hash) {
        throw new AppError('idempotency_key_reused', 'This Idempotency-Key was already used for a different request.')
      }
      if (!existing || existing.status === 'in_progress' || !existing.response) {
        throw new AppError('idempotency_in_progress', 'A request with this Idempotency-Key is still being processed.', {
          headers: { 'retry-after': '1' },
        })
      }
      if (isAnonymousScope(scope)) {
        throw new AppError(
          'idempotency_already_processed',
          'A request with this Idempotency-Key was already processed. Sign in to see its result.',
        )
      }
      if (!storeBody) {
        throw new AppError(
          'idempotency_already_processed',
          'A request with this Idempotency-Key was already processed. Load the record again to see its result.',
        )
      }
      const { status, body, contentType } = existing.response
      // The stored answer is this same person's (the scope is per person), produced by a run that did its scope
      // check: replaying it shows them nothing new. Without this, the permission gate would refuse every replay for a
      // role limited to its own records (a teacher's queued attendance resent from a phone), since nothing ran.
      if (c.var.scopeRequired) c.set('scopeChecked', c.var.scopeRequired)
      const headers: Record<string, string> = { 'idempotent-replayed': 'true' }
      if (contentType) headers['content-type'] = contentType
      c.res = new Response(status === 204 || status === 304 ? null : body, { status, headers })
      return
    }

    c.set('idempotencyClaim', claim)
    c.set('idempotencyKeepsBody', storeBody)
    // complete() and release() below act only on a claim still in progress, so after completeIdempotentIn() committed
    // they do nothing.
    let succeeded = false
    try {
      await next()
      succeeded = !c.error && c.res.status < 400
    } finally {
      if (succeeded) {
        try {
          const stored = await storedFrom(c)
          await stores.idempotency.complete(claim, storeBody ? stored : { ...stored, body: '' })
        } catch (error) {
          // The write went through but its response wasn't stored: the claim stays in_progress, so retries get 409
          // until it is treated as abandoned (IN_PROGRESS_TIMEOUT_MS), after which a retry would run again.
          c.var.log.error({ err: error }, 'could not store the idempotent response')
        }
      } else {
        await stores.idempotency.release(claim).catch((error: unknown) => {
          c.var.log.error({ err: error }, 'could not release the idempotency key')
        })
      }
    }
  }
}

/**
 * The response as stored for replays, read without cloning, and c.res replaced by a fresh Response with the same body,
 * status and headers. A clone would tee the body: undici registers a cloned Response with a FinalizationRegistry that
 * cancels its stream once that Response is garbage-collected, and Hono sets a header on a finished response by wrapping
 * the same stream in a new Response (CORS, the security headers and cookie refreshes all do), so a collection between
 * two of those writes cancelled the body that was still to be sent: "Response body object should not be disturbed or
 * locked", and a committed write answered 500 (seen at the fee counter under load). The fresh Response owns a body of
 * its own that nothing else references.
 */
async function storedFrom(c: Context<AppEnv>): Promise<StoredResponse> {
  const res = c.res
  const body = await res.text()
  const stored: StoredResponse = { status: res.status, body, contentType: res.headers.get('content-type') }
  // A response without a body (204, 205, 304, c.body(null)) stays without one.
  const next = new Response(res.body === null ? null : body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  })
  // Unset first, so Hono's setter doesn't wrap the read body again (as permission.ts does).
  c.res = undefined
  c.res = next
  return stored
}

/**
 * Stores the idempotent response inside the handler's own transaction, so the write and its stored response commit
 * (or roll back) together and a retry can never run the write twice. If a retry has taken the claim over, it throws
 * IdempotencyClaimLostError and the transaction rolls back. Return exactly this status and body, so replays match:
 *
 *   const payment = await withTransaction(c.var.deps.db, async (tx) => {
 *     const row = await insertPayment(tx, input)
 *     await completeIdempotentIn(c, tx, 201, row)
 *     return row
 *   })
 *   return c.json(payment, 201)
 */
export async function completeIdempotentIn(
  c: Context<AppEnv>,
  tx: Transaction,
  status: number,
  body: unknown,
): Promise<void> {
  const claim = c.var.idempotencyClaim
  if (!claim) throw new Error('completeIdempotentIn() called on a route without idempotent()')
  await c.var.deps.stores.idempotency.completeIn(tx, claim, {
    status,
    // A route that keeps no body (idempotent({ storeBody: false })) keeps none here either.
    body: c.var.idempotencyKeepsBody === false ? '' : JSON.stringify(body),
    contentType: 'application/json',
  })
}

/** For tests: the same contract in memory. */
export class MemoryIdempotencyStore implements IdempotencyStore {
  readonly rows = new Map<string, IdempotencyRecord & { claimId: string; createdAt: Date; expiresAt: Date }>()

  async claim(input: ClaimInput): Promise<ClaimResult> {
    const id = `${input.scope}|${input.key}`
    const row = this.rows.get(id)
    const takeOver =
      !row ||
      row.expiresAt <= input.now ||
      (row.status === 'in_progress' && row.createdAt <= input.staleBefore && row.requestHash === input.requestHash)
    if (takeOver) {
      this.rows.set(id, {
        requestHash: input.requestHash,
        status: 'in_progress',
        response: null,
        claimId: input.claimId,
        createdAt: input.now,
        expiresAt: input.expiresAt,
      })
      return { claimed: true }
    }
    return { claimed: false, existing: { requestHash: row.requestHash, status: row.status, response: row.response } }
  }

  async complete(claim: ClaimRef, response: StoredResponse): Promise<void> {
    if (isAnonymousScope(claim.scope)) response = { ...response, body: '' }
    const row = this.rows.get(`${claim.scope}|${claim.key}`)
    if (row?.status === 'in_progress' && row.claimId === claim.claimId) {
      Object.assign(row, { status: 'completed', response })
    }
  }

  async completeIn(_tx: Transaction, claim: ClaimRef, response: StoredResponse): Promise<void> {
    const row = this.rows.get(`${claim.scope}|${claim.key}`)
    if (row?.status !== 'in_progress' || row.claimId !== claim.claimId) throw new IdempotencyClaimLostError()
    await this.complete(claim, response)
  }

  async release(claim: ClaimRef): Promise<void> {
    const id = `${claim.scope}|${claim.key}`
    const row = this.rows.get(id)
    if (row?.status === 'in_progress' && row.claimId === claim.claimId) this.rows.delete(id)
  }

  async deleteExpired(now: Date): Promise<number> {
    let deleted = 0
    for (const [id, row] of this.rows) {
      if (row.expiresAt <= now) {
        this.rows.delete(id)
        deleted += 1
      }
    }
    return deleted
  }
}
