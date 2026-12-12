import { createHash } from 'node:crypto'
import type { Context } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { clientIp } from '../http/client-ip'
import { fixedWindow, MemoryRateLimitStore, rateLimit, rateLimitKey, type RateLimitStore } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { buildTestApp, testConfig } from './helpers'

let cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanup.map((close) => close()))
  cleanup = []
})

describe('fixedWindow', () => {
  it('aligns windows to the epoch so every server agrees', () => {
    const w = fixedWindow(Date.parse('2026-10-02T04:30:42.500Z'), 60)
    expect(w.start.toISOString()).toBe('2026-10-02T04:30:00.000Z')
    expect(w.end.toISOString()).toBe('2026-10-02T04:31:00.000Z')
    const hour = fixedWindow(Date.parse('2026-10-02T04:30:42.500Z'), 3600)
    expect(hour.start.toISOString()).toBe('2026-10-02T04:00:00.000Z')
  })
})

describe('rateLimitKey', () => {
  it('hashes the subject so raw IPs and ids are never stored', () => {
    const key = rateLimitKey('k'.repeat(32), { name: 'otp', limit: 5, windowSeconds: 60, by: 'ip' }, '203.0.113.9')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toBe(
      rateLimitKey('k'.repeat(32), { name: 'login', limit: 5, windowSeconds: 60, by: 'ip' }, '203.0.113.9'),
    )
    // Keyed: without the secret the IP can't be recovered by hashing every address.
    expect(key).not.toBe(
      rateLimitKey('z'.repeat(32), { name: 'otp', limit: 5, windowSeconds: 60, by: 'ip' }, '203.0.113.9'),
    )
    expect(key).not.toBe(createHash('sha256').update('otp:ip:203.0.113.9').digest('hex'))
  })
})

describe('clientIp', () => {
  function ctx(xff: string | undefined, remote = '10.0.0.7') {
    return {
      env: { incoming: { socket: { remoteAddress: remote } } },
      req: { header: (name: string) => (name === 'x-forwarded-for' ? xff : undefined) },
    } as unknown as Context<AppEnv>
  }

  it('uses the socket address when no proxy is trusted, ignoring X-Forwarded-For', () => {
    expect(clientIp(ctx('1.1.1.1'), 0)).toBe('10.0.0.7')
  })

  it('takes the entry the outermost trusted proxy added, ignoring what the client put before it', () => {
    // client forged "6.6.6.6"; CloudFront appended the viewer 203.0.113.9; the load balancer appended CloudFront's IP.
    expect(clientIp(ctx('6.6.6.6, 203.0.113.9, 130.176.1.1'), 2)).toBe('203.0.113.9')
    expect(clientIp(ctx('203.0.113.9'), 1)).toBe('203.0.113.9')
  })

  it('ignores an entry that is not an IP address', () => {
    expect(clientIp(ctx('x, <script>, 130.176.1.1'), 2)).toBe('10.0.0.7')
    expect(clientIp(ctx('2001:db8::1, 130.176.1.1'), 2)).toBe('2001:db8::1')
  })

  it('falls back to the socket when the header is shorter than the proxy chain', () => {
    expect(clientIp(ctx('203.0.113.9'), 2)).toBe('10.0.0.7')
    expect(clientIp(ctx(undefined), 2)).toBe('10.0.0.7')
  })
})

describe('rateLimit()', () => {
  function limitedApp(overrides: Parameters<typeof buildTestApp>[0] = {}) {
    const built = buildTestApp(overrides, {
      mount: ({ v1 }) => {
        v1.post('/otp', rateLimit({ name: 'otp', limit: 3, windowSeconds: 60, by: 'ip' }), (c) =>
          c.json({ sent: true }),
        )
        v1.get('/limited', rateLimit({ name: 'limited', limit: 1, windowSeconds: 60, by: 'user' }), (c) =>
          c.json({ ok: true }),
        )
      },
    })
    cleanup.push(built.close)
    return built
  }
  const env = (ip: string) => ({ incoming: { socket: { remoteAddress: ip } } }) as never

  it('allows up to the limit, then 429 rate_limited with Retry-After until the window ends', async () => {
    const { app, clock } = limitedApp()
    clock.set('2026-10-02T04:30:15.000Z')
    for (let i = 0; i < 3; i++) {
      expect((await app.request('/api/v1/otp', { method: 'POST' }, env('203.0.113.9'))).status).toBe(200)
    }
    const res = await app.request('/api/v1/otp', { method: 'POST' }, env('203.0.113.9'))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('45')
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited' } })

    // Another client is unaffected, and the next window starts fresh.
    expect((await app.request('/api/v1/otp', { method: 'POST' }, env('198.51.100.1'))).status).toBe(200)
    clock.set('2026-10-02T04:31:00.000Z')
    expect((await app.request('/api/v1/otp', { method: 'POST' }, env('203.0.113.9'))).status).toBe(200)
  })

  it('counts per user only when someone is signed in', async () => {
    const { app } = limitedApp()
    // No userId yet (sign-in arrives in Prompt 5): the per-user rule does not apply.
    expect((await app.request('/api/v1/limited')).status).toBe(200)
    expect((await app.request('/api/v1/limited')).status).toBe(200)
  })

  it('counts per platform user on a platform session, and not at all without one', async () => {
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) => {
          const rule = { name: 'platform-x', limit: 2, windowSeconds: 60, by: 'platform_user' } as const
          v1.post(
            '/as/:who',
            async (c, next) => {
              const who = c.req.param('who')
              if (who !== 'nobody') c.set('platformUserId', who)
              await next()
            },
            rateLimit(rule),
            (c) => c.json({ ok: true }),
          )
        },
      },
    )
    cleanup.push(built.close)
    const post = (who: string) => built.app.request(`/api/v1/as/${who}`, { method: 'POST' })
    expect((await post('owner-1')).status).toBe(200)
    expect((await post('owner-1')).status).toBe(200)
    expect((await post('owner-1')).status).toBe(429)
    // Another platform user has their own count; a request with no platform session isn't counted.
    expect((await post('owner-2')).status).toBe(200)
    for (let i = 0; i < 3; i++) expect((await post('nobody')).status).toBe(200)
  })

  it('fails open when the counter store is down', async () => {
    const broken: RateLimitStore = {
      hit: async () => {
        throw new Error('connection refused')
      },
      release: async () => {},
      deleteExpired: async () => 0,
    }
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) =>
          v1.post('/otp', rateLimit({ name: 'otp', limit: 1, windowSeconds: 60, by: 'ip' }), (c) =>
            c.json({ ok: true }),
          ),
      },
    )
    cleanup.push(built.close)
    built.deps.stores.rateLimit = broken
    expect((await built.app.request('/api/v1/otp', { method: 'POST' })).status).toBe(200)
    expect(built.logs.some((l) => l.msg === 'rate limit check failed; allowing the request')).toBe(true)
  })

  it('uses X-Forwarded-For only behind trusted proxies', async () => {
    const { app } = limitedApp({ config: testConfig({ trustedProxyHops: 2 }) })
    const headers = (viewer: string) => ({ 'x-forwarded-for': `${viewer}, 130.176.1.1` })
    for (let i = 0; i < 3; i++) {
      await app.request('/api/v1/otp', { method: 'POST', headers: headers('203.0.113.9') }, env('10.0.0.7'))
    }
    expect(
      (await app.request('/api/v1/otp', { method: 'POST', headers: headers('203.0.113.9') }, env('10.0.0.7'))).status,
    ).toBe(429)
    // Same load balancer address, different viewer: not limited.
    expect(
      (await app.request('/api/v1/otp', { method: 'POST', headers: headers('198.51.100.1') }, env('10.0.0.7'))).status,
    ).toBe(200)
  })

  it('rejects a nonsense rule at startup', () => {
    expect(() => rateLimit({ name: 'x', limit: 0, windowSeconds: 60, by: 'ip' })).toThrow(/Invalid rate limit rule/)
  })
})

describe('MemoryRateLimitStore.release', () => {
  it('takes one hit back from the same window, never below zero, and leaves other windows alone', async () => {
    const store = new MemoryRateLimitStore()
    const w1 = fixedWindow(0, 900)
    const w2 = fixedWindow(900_000, 900)
    await store.hit('k', w1.start, w1.end)
    await store.hit('k', w1.start, w1.end)
    await store.hit('k', w2.start, w2.end)
    await store.release('k', w1.start)
    expect(await store.hit('k', w1.start, w1.end)).toBe(2)
    await store.release('k', w2.start)
    await store.release('k', w2.start)
    expect(await store.hit('k', w2.start, w2.end)).toBe(1)
  })
})
