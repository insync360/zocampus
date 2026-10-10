// The per-school cache of dashboard figures (Prompt 27): kept for 60 seconds by the injected clock and never across
// the day changing, dropped by the school's own writes, one computation at a time, and a computation that was running
// when the school wrote is never kept.
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { createSchoolFactsCache, invalidateOnWrite, writesFigures } from '../dashboards/cache'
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
    a.get('/api/v1/attendance/overview', (c) => c.text('ok'))
    a.post('/api/v1/attendance/registers', (c) => c.text('ok', 201))
    a.post('/api/v1/fees/counter/collect', (c) => c.text('refused', 409))
    a.post('/api/v1/students', (c) => c.text('broken', 500))
    a.post('/api/v1/threads/1/messages', (c) => c.text('ok', 201))
    a.post('/api/v1/reports/exports', (c) => c.text('file'))
    return a
  }

  it('drops the school’s facts after a successful write to a module they are made of, and only then', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    const a = counter()
    const b = counter()
    const warm = async () => {
      await cache.get('a', clock, a.compute)
      await cache.get('b', clock, b.compute)
    }
    const server = app(cache)
    const post = (path: string, school?: string) =>
      server.request(path, { method: 'POST', headers: school ? { 'x-test-school': school } : {} })
    await warm()
    await server.request('/api/v1/attendance/overview', { headers: { 'x-test-school': 'a' } })
    await warm()
    expect([a.calls, b.calls]).toEqual([1, 1])
    // A register is submitted at school A: A's facts go, B's stay.
    await post('/api/v1/attendance/registers', 'a')
    await warm()
    expect([a.calls, b.calls]).toEqual([2, 1])
    // No session (a sign-in, a public route): nothing to drop.
    await post('/api/v1/attendance/registers')
    // A refused write and a failed one changed nothing: the kept facts stay.
    await post('/api/v1/fees/counter/collect', 'a')
    await post('/api/v1/students', 'a')
    // A message and an export change no figure.
    await post('/api/v1/threads/1/messages', 'a')
    await post('/api/v1/reports/exports', 'a')
    await warm()
    expect([a.calls, b.calls]).toEqual([2, 1])
  })

  it('knows which writes feed the figures', () => {
    expect(writesFigures('POST', '/api/v1/attendance/registers')).toBe(true)
    expect(writesFigures('PUT', '/api/v1/attendance/headcounts')).toBe(true)
    expect(writesFigures('POST', '/api/v1/fees/counter/collect')).toBe(true)
    expect(writesFigures('PATCH', '/api/v1/students/abc')).toBe(true)
    expect(writesFigures('POST', '/api/v1/syllabus/plans/1/chapters/2/progress')).toBe(true)
    expect(writesFigures('GET', '/api/v1/attendance/overview')).toBe(false)
    expect(writesFigures('POST', '/api/v1/homework/1/seen')).toBe(false)
    expect(writesFigures('POST', '/api/v1/notifications/read')).toBe(false)
    expect(writesFigures('POST', '/api/v1/feesx')).toBe(false)
    // Under those modules, but changing no figure.
    expect(writesFigures('POST', '/api/v1/fees/exports')).toBe(false)
    expect(writesFigures('POST', '/api/v1/fees/reminders/estimate')).toBe(false)
    expect(writesFigures('POST', '/api/v1/fees/reminders')).toBe(false)
    expect(writesFigures('POST', '/api/v1/syllabus/plans/1/nudge')).toBe(false)
    expect(writesFigures('POST', '/api/v1/students/abc/notes')).toBe(false)
  })

  it('a computation running while a write is in flight is not kept, even if the write then fails', async () => {
    const cache = createSchoolFactsCache()
    const clock = fixedClock('2026-10-05T05:30:00.000Z')
    let release!: () => void
    const slow = cache.get(
      'a',
      clock,
      () =>
        new Promise<SchoolFacts>((resolve) => {
          release = () => resolve(facts(1))
        }),
    )
    cache.writeStarted('a')
    release()
    await slow
    const c = counter()
    await cache.get('a', clock, c.compute)
    expect(c.calls).toBe(1)
  })
})
