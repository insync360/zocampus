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
// user's response.
import { createHash } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import { AppError } from '../lib/errors'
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
  release(claim: ClaimRef): Promise<void>
  /** Deletes expired keys (the idempotency-cleanup job). Returns how many went. */
  deleteExpired(now: Date): Promise<number>
}

export function requestHash(method: string, pathAndQuery: string, body: string): string {
  return createHash('sha256').update(`${method}\n${pathAndQuery}\n${body}`).digest('hex')
}

export function idempotent(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const method = c.req.method
    if (!WRITE_METHODS.has(method)) return next()

    const header = c.req.header('idempotency-key')
    if (!header) {
      throw new AppError('idempotency_key_required', 'This request needs an Idempotency-Key header (a UUID).')
    }
    if (!isUuid(header)) throw new AppError('idempotency_key_invalid', 'The Idempotency-Key header must be a UUID.')
    const key = header.toLowerCase()

    const { clock, config, stores } = c.var.deps
    // Before sign-in the scope is the client IP, hashed so the table holds no raw addresses.
    const scope = c.var.userId
      ? `user:${c.var.userId}`
      : `ip:${createHash('sha256').update(clientIp(c, config.trustedProxyHops)).digest('hex').slice(0, 32)}`
    const url = new URL(c.req.url)
    const path = url.pathname + url.search
    const hash = requestHash(method, path, await c.req.text())
    const now = clock.now()
    const claim: ClaimRef = { scope, key, claimId: uuidv7(now.getTime()) }

    const result = await stores.idempotency.claim({
      ...claim,
      requestHash: hash,
      method,
      path: url.pathname,
      now,
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
      staleBefore: new Date(now.getTime() - IN_PROGRESS_TIMEOUT_MS),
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
      const { status, body, contentType } = existing.response
      const headers: Record<string, string> = { 'idempotent-replayed': 'true' }
      if (contentType) headers['content-type'] = contentType
      c.res = new Response(status === 204 || status === 304 ? null : body, { status, headers })
      return
    }

    let succeeded = false
    try {
      await next()
      succeeded = !c.error && c.res.status < 400
    } finally {
      if (succeeded) {
        try {
          await stores.idempotency.complete(claim, {
            status: c.res.status,
            body: await c.res.clone().text(),
            contentType: c.res.headers.get('content-type'),
          })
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
    const row = this.rows.get(`${claim.scope}|${claim.key}`)
    if (row?.status === 'in_progress' && row.claimId === claim.claimId) {
      Object.assign(row, { status: 'completed', response })
    }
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
