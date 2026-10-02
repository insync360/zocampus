// Fixed-window rate limiting, counted in Postgres (rate_limit_counters) so both app servers share the counts. No
// Redis: one upsert per limited request is cheap at our scale.
//
// Routes opt in, with their own limits:
//   router.post('/otp', rateLimit({ name: 'otp', limit: 5, windowSeconds: 900, by: 'ip' }), handler)
// A rule `by: 'user'` applies only once someone is signed in (Prompt 5 sets userId).
import type { MiddlewareHandler } from 'hono'
import { AppError } from '../lib/errors'
import { keyedHash } from '../lib/keyed-hash'
import { clientIp } from './client-ip'
import type { AppEnv } from './types'

export interface RateLimitRule {
  /** Names the counter, so different routes count separately. */
  name: string
  limit: number
  windowSeconds: number
  by: 'ip' | 'user'
}

export interface RateLimitStore {
  /** Adds one to the counter for `key` in the window starting at `windowStart` and returns the new count. */
  hit(key: string, windowStart: Date, expiresAt: Date): Promise<number>
  /** Deletes counters whose window has ended. Returns how many went. */
  deleteExpired(now: Date): Promise<number>
}

export interface Window {
  start: Date
  end: Date
}

/** The window containing `nowMs`. Windows are aligned to the Unix epoch, so every server agrees on them. */
export function fixedWindow(nowMs: number, windowSeconds: number): Window {
  const size = windowSeconds * 1000
  const start = Math.floor(nowMs / size) * size
  return { start: new Date(start), end: new Date(start + size) }
}

/** The counter key: an HMAC, so the table never holds raw IP addresses or user ids, nor reversible hashes of them. */
export function rateLimitKey(secret: string, rule: RateLimitRule, subject: string): string {
  return keyedHash(secret, `${rule.name}:${rule.by}:${subject}`)
}

export function rateLimit(...rules: RateLimitRule[]): MiddlewareHandler<AppEnv> {
  for (const rule of rules) {
    if (!(rule.limit > 0) || !(rule.windowSeconds > 0)) throw new Error(`Invalid rate limit rule ${rule.name}`)
  }
  return async (c, next) => {
    const { clock, config, stores } = c.var.deps
    const nowMs = clock.now().getTime()
    for (const rule of rules) {
      const subject = rule.by === 'user' ? c.var.userId : clientIp(c, config.trustedProxyHops)
      if (!subject) continue
      const window = fixedWindow(nowMs, rule.windowSeconds)
      let count: number
      try {
        count = await stores.rateLimit.hit(rateLimitKey(config.ipHashSecret, rule, subject), window.start, window.end)
      } catch (error) {
        // Fail open: a counter we can't reach shouldn't take the API down with it. The request still needs the
        // database for its real work, so a database outage fails it there instead.
        c.var.log.warn({ err: error, rule: rule.name }, 'rate limit check failed; allowing the request')
        continue
      }
      if (count > rule.limit) {
        const retryAfter = Math.max(1, Math.ceil((window.end.getTime() - nowMs) / 1000))
        throw new AppError('rate_limited', 'Too many requests. Please wait a moment and try again.', {
          headers: { 'retry-after': String(retryAfter) },
        })
      }
    }
    await next()
  }
}

/** For tests and local experiments: the same contract in memory. */
export class MemoryRateLimitStore implements RateLimitStore {
  readonly counters = new Map<string, { count: number; expiresAt: Date }>()

  async hit(key: string, windowStart: Date, expiresAt: Date): Promise<number> {
    const id = `${key}@${windowStart.toISOString()}`
    const counter = this.counters.get(id) ?? { count: 0, expiresAt }
    counter.count += 1
    this.counters.set(id, counter)
    return counter.count
  }

  async deleteExpired(now: Date): Promise<number> {
    let deleted = 0
    for (const [id, counter] of this.counters) {
      if (counter.expiresAt <= now) {
        this.counters.delete(id)
        deleted += 1
      }
    }
    return deleted
  }
}
