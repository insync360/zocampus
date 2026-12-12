// Fixed-window rate limiting, counted in Postgres (rate_limit_counters) so both app servers share the counts. No
// Redis: one upsert per limited request is cheap at our scale.
//
// Routes opt in, with their own limits:
//   router.post('/otp', rateLimit({ name: 'otp', limit: 5, windowSeconds: 900, by: 'ip' }), handler)
// A rule `by: 'user'` applies only once someone is signed in (Prompt 5 sets userId); `by: 'platform_user'` only to a
// platform console session (platformUserId), which never has a userId.
import type { Context, MiddlewareHandler } from 'hono'
import { AppError } from '../lib/errors'
import { keyedHash } from '../lib/keyed-hash'
import { clientIp } from './client-ip'
import type { AppEnv } from './types'

export interface RateLimitRule {
  /** Names the counter, so different routes count separately. */
  name: string
  limit: number
  windowSeconds: number
  by: 'ip' | 'user' | 'platform_user'
}

export interface RateLimitStore {
  /** Adds one to the counter for `key` in the window starting at `windowStart` and returns the new count. */
  hit(key: string, windowStart: Date, expiresAt: Date): Promise<number>
  /** Takes one back from the counter for `key` in that window (a hit that turned out not to count), never below 0. */
  release(key: string, windowStart: Date): Promise<void>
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
export function rateLimitKey(secret: string, rule: RateLimitRule | LimitRule, subject: string): string {
  return keyedHash(secret, `${rule.name}:${rule.by}:${subject}`)
}

export function rateLimit(...rules: RateLimitRule[]): MiddlewareHandler<AppEnv> {
  for (const rule of rules) {
    if (!(rule.limit > 0) || !(rule.windowSeconds > 0)) throw new Error(`Invalid rate limit rule ${rule.name}`)
  }
  return async (c, next) => {
    for (const rule of rules) {
      const subject =
        rule.by === 'user'
          ? c.var.userId
          : rule.by === 'platform_user'
            ? c.var.platformUserId
            : clientIp(c, c.var.deps.config.trustedProxyHops)
      if (!subject) continue
      // Fail open: a counter we can't reach shouldn't take the API down with it. The request still needs the
      // database for its real work, so a database outage fails it there instead. (Sign-in fails closed: limitOrFail.)
      await countHit(c, rule, subject, { failClosed: false })
    }
    await next()
  }
}

export interface LimitRule {
  name: string
  limit: number
  windowSeconds: number
  /** What the subject is, for the key (a phone's HMAC, a sign-in name's, an IP, the app's device id). */
  by: 'ip' | 'user' | 'platform_user' | 'subject' | 'device'
}

/**
 * Counts one hit for `subject` under `rule` and throws 429 rate_limited past the limit. With failClosed (sign-in
 * codes and passwords), a counter store that can't be reached refuses the request with 503 instead of letting it
 * through, so an outage can't be used to guess codes without limit.
 */
export async function countHit(
  c: Context<AppEnv>,
  rule: LimitRule,
  subject: string,
  options: { failClosed: boolean },
): Promise<void> {
  await reserveHit(c, rule, subject, options)
}

/**
 * countHit that can be handed back: counts the hit first (so parallel requests can't all slip under the limit), and
 * returns `release`, which takes it back out of the same window. Sign-in releases on success, so only failures
 * count. A release that fails only leaves the count one too high, so it is logged and never fails the request.
 */
export async function reserveHit(
  c: Context<AppEnv>,
  rule: LimitRule,
  subject: string,
  { failClosed }: { failClosed: boolean },
): Promise<() => Promise<void>> {
  const { clock, config, stores } = c.var.deps
  const nowMs = clock.now().getTime()
  const window = fixedWindow(nowMs, rule.windowSeconds)
  const key = rateLimitKey(config.ipHashSecret, rule, subject)
  const release = async () => {
    try {
      await stores.rateLimit.release(key, window.start)
    } catch (error) {
      c.var.log.warn({ err: error, rule: rule.name }, 'releasing a rate limit hit failed')
    }
  }
  let count: number
  try {
    count = await stores.rateLimit.hit(key, window.start, window.end)
  } catch (error) {
    if (failClosed) {
      c.var.log.error({ err: error, rule: rule.name }, 'rate limit check failed; refusing the request (fail closed)')
      throw new AppError('service_unavailable', 'Sign-in is unavailable right now. Please try again shortly.', {
        headers: { 'retry-after': '5' },
      })
    }
    c.var.log.warn({ err: error, rule: rule.name }, 'rate limit check failed; allowing the request')
    return async () => {}
  }
  if (count > rule.limit) {
    const retryAfter = Math.max(1, Math.ceil((window.end.getTime() - nowMs) / 1000))
    throw new AppError('rate_limited', 'Too many requests. Please wait a moment and try again.', {
      headers: { 'retry-after': String(retryAfter) },
    })
  }
  return release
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

  async release(key: string, windowStart: Date): Promise<void> {
    const counter = this.counters.get(`${key}@${windowStart.toISOString()}`)
    if (counter && counter.count > 0) counter.count -= 1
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
