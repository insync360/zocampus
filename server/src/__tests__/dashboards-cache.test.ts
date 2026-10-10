// The per-school cache of dashboard figures (Prompt 27): kept for 60 seconds by the injected clock and never across
// the day changing, dropped by the school's own writes, one computation at a time, and a computation that was running
// when the school wrote is never kept.
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { createSchoolFactsCache, invalidateOnWrite } from '../dashboards/cache'
import type { SchoolFacts } from '../dashboards/facts'
import type { AppEnv } from '../http/types'
import { fixedClock } from '../lib/clock'

const facts = (n: number) => ({ today: `facts-${n}` }) as unknown as SchoolFacts

function counter() {
  let n = 0
  return {
    compute: async () => facts(++n),
    get calls() {
      return n
    },
  }
}

describe('the school facts cache', () => {
  it('keeps a school’s facts for 60 seconds, then works them out again', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    const c = counter()
    expect((await cache.get('a', clock, c.compute)).today).toBe('facts-1')
    clock.advance(59_999)
    expect((await cache.get('a', clock, c.compute)).today).toBe('facts-1')
    expect(c.calls).toBe(1)
    clock.advance(1)
    expect((await cache.get('a', clock, c.compute)).today).toBe('facts-2')
    expect(c.calls).toBe(2)
  })

  it('is per school', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    const a = counter()
    const b = counter()
    await cache.get('a', clock, a.compute)
    await cache.get('b', clock, b.compute)
    cache.invalidate('a')
    await cache.get('a', clock, a.compute)
    await cache.get('b', clock, b.compute)
    expect([a.calls, b.calls]).toEqual([2, 1])
    expect(cache.size()).toBe(2)
  })

  it('never serves yesterday’s facts: the entry ends when the IST day does', async () => {
    const cache = createSchoolFactsCache()
    // 23:59:50 IST on 5 October.
    const clock = fixedClock('2026-10-05T18:29:50.000Z')
    const c = counter()
    await cache.get('a', clock, c.compute)
    clock.advance(20_000)
    expect((await cache.get('a', clock, c.compute)).today).toBe('facts-2')
  })

  it('shares one computation between requests that arrive while it runs', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    let release!: () => void
    let calls = 0
    const compute = () =>
      new Promise<SchoolFacts>((resolve) => {
        calls += 1
        release = () => resolve(facts(calls))
      })
    const first = cache.get('a', clock, compute)
    const second = cache.get('a', clock, compute)
    release()
    expect([(await first).today, (await second).today]).toEqual(['facts-1', 'facts-1'])
    expect(calls).toBe(1)
  })

  it('does not keep facts that were being worked out when the school wrote', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    let release!: () => void
    let calls = 0
    const slow = () =>
      new Promise<SchoolFacts>((resolve) => {
        calls += 1
        const n = calls
        release = () => resolve(facts(n))
      })
    const stale = cache.get('a', clock, slow)
    // A write commits while the read is still running.
    cache.invalidate('a')
    // A request after the write starts its own computation rather than waiting for the stale one.
    const fresh = cache.get('a', clock, slow)
    const releaseFresh = release
    expect(calls).toBe(2)
    releaseFresh()
    expect((await fresh).today).toBe('facts-2')
    // The stale one answers its own caller but is never stored.
    cache.invalidate('b')
    const c = counter()
    expect((await cache.get('a', clock, c.compute)).today).toBe('facts-2')
    expect(c.calls).toBe(0)
    void stale.catch(() => undefined)
  })

  it('a failed computation is not kept, and the next request tries again', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    await expect(cache.get('a', clock, () => Promise.reject(new Error('database down')))).rejects.toThrow(
      'database down',
    )
    const c = counter()
    expect((await cache.get('a', clock, c.compute)).today).toBe('facts-1')
  })
})

describe('invalidateOnWrite', () => {
  function app(cache: ReturnType<typeof createSchoolFactsCache>) {
    const a = new Hono<AppEnv>()
    a.use('*', async (c, next) => {
      const school = c.req.header('x-test-school')
      if (school) c.set('session', { schoolId: school } as AppEnv['Variables']['session'])
      await next()
    })
    a.use('*', invalidateOnWrite(cache))
    a.get('/read', (c) => c.text('ok'))
    a.post('/write', (c) => c.text('ok'))
    a.post('/fails', (c) => c.text('no', 500))
    return a
  }

  it('drops the signed-in school’s facts after a write, and nothing on a read or for another school', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    const a = counter()
    const b = counter()
    const warm = async () => {
      await cache.get('a', clock, a.compute)
      await cache.get('b', clock, b.compute)
    }
    const server = app(cache)
    await warm()
    await server.request('/read', { headers: { 'x-test-school': 'a' } })
    await warm()
    expect([a.calls, b.calls]).toEqual([1, 1])
    await server.request('/write', { method: 'POST', headers: { 'x-test-school': 'a' } })
    await warm()
    expect([a.calls, b.calls]).toEqual([2, 1])
    // No session (a sign-in, a public route): nothing to drop.
    await server.request('/write', { method: 'POST' })
    await warm()
    expect([a.calls, b.calls]).toEqual([2, 1])
    // A write that failed may still have changed nothing; dropping is always safe.
    await server.request('/fails', { method: 'POST', headers: { 'x-test-school': 'b' } })
    await warm()
    expect([a.calls, b.calls]).toEqual([2, 2])
  })
})
