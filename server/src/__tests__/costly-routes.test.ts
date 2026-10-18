// The expensive routes' limits (Prompt 36): every entry of COSTLY_ROUTES is a real route of the app, and a person
// past their kind's limit gets 429 while someone else, and another kind, are unaffected.
import { Hono } from 'hono'
import { afterAll, describe, expect, it } from 'vitest'
import { COSTLY_ROUTES, costlyRequests } from '../http/costly'
import { routeRegistrations } from '../http/route-gates'
import { MemoryRateLimitStore } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { buildTestApp } from './helpers'

const built = buildTestApp()
afterAll(() => built.close())

describe('the costly-route table', () => {
  it('names only routes the app has', () => {
    const real = new Set(routeRegistrations(built.app.routes).map((r) => `${r.method} ${r.path}`))
    expect(COSTLY_ROUTES.map((r) => `${r.method} ${r.path}`).filter((name) => !real.has(name))).toEqual([])
  })

  it('covers every export, estimate and import route', () => {
    const covered = new Set(COSTLY_ROUTES.map((r) => `${r.method} ${r.path}`))
    const expensive = routeRegistrations(built.app.routes)
      .map((r) => `${r.method} ${r.path}`)
      .filter((name) => /^POST \/api\/v1\/.*(exports|estimate)|^POST \/api\/v1\/imports\//.test(name))
    expect(expensive.filter((name) => !covered.has(name))).toEqual([])
  })
})

describe('costlyRequests', () => {
  function app(store = new MemoryRateLimitStore()) {
    const a = new Hono<AppEnv>()
    let user: string | undefined
    a.use('*', async (c, next) => {
      c.set('deps', { ...built.deps, stores: { ...built.deps.stores, rateLimit: store } })
      c.set('log', built.deps.log)
      if (user) c.set('userId', user)
      await next()
    })
    a.use('*', costlyRequests())
    a.post('/api/v1/fees/exports', (c) => c.json({ ok: true }))
    a.post('/api/v1/reports/exports', (c) => c.json({ ok: true }))
    a.post('/api/v1/circulars/estimate', (c) => c.json({ ok: true }))
    a.get('/api/v1/me', (c) => c.json({ ok: true }))
    a.onError((e, c) => c.json({ error: (e as { code?: string }).code }, (e as { status?: 429 }).status ?? 500))
    return { a, as: (id: string | undefined) => (user = id) }
  }

  it('the 61st export in ten minutes is refused, for every export route together, and only for that person', async () => {
    const { a, as } = app()
    as('u1')
    for (let i = 0; i < 30; i++) expect((await a.request('/api/v1/fees/exports', { method: 'POST' })).status).toBe(200)
    for (let i = 0; i < 30; i++)
      expect((await a.request('/api/v1/reports/exports', { method: 'POST' })).status).toBe(200)
    const refused = await a.request('/api/v1/fees/exports', { method: 'POST' })
    expect(refused.status).toBe(429)
    expect(await refused.json()).toEqual({ error: 'rate_limited' })
    // Another kind, another route and another person still go through.
    expect((await a.request('/api/v1/circulars/estimate', { method: 'POST' })).status).toBe(200)
    expect((await a.request('/api/v1/me')).status).toBe(200)
    as('u2')
    expect((await a.request('/api/v1/fees/exports', { method: 'POST' })).status).toBe(200)
  })

  it('a HEAD counts as the GET it runs (Hono answers HEAD with the GET route)', async () => {
    const store = new MemoryRateLimitStore()
    const a = new Hono<AppEnv>()
    a.use('*', async (c, next) => {
      c.set('deps', { ...built.deps, stores: { ...built.deps.stores, rateLimit: store } })
      c.set('log', built.deps.log)
      c.set('userId', 'u-head')
      await next()
    })
    a.use('*', costlyRequests())
    a.get('/api/v1/dashboard/school', (c) => c.json({ ok: true }))
    a.onError((e, c) => c.json({ error: (e as { code?: string }).code }, (e as { status?: 429 }).status ?? 500))
    for (let i = 0; i < 120; i++)
      expect((await a.request('/api/v1/dashboard/school', { method: 'HEAD' })).status).toBe(200)
    expect((await a.request('/api/v1/dashboard/school', { method: 'HEAD' })).status).toBe(429)
    expect((await a.request('/api/v1/dashboard/school')).status).toBe(429)
  })

  it('a support view counts against the platform team member', async () => {
    const store = new MemoryRateLimitStore()
    const a = new Hono<AppEnv>()
    a.use('*', async (c, next) => {
      c.set('deps', { ...built.deps, stores: { ...built.deps.stores, rateLimit: store } })
      c.set('log', built.deps.log)
      c.set('support', { platformUserId: 'p-1' } as never)
      await next()
    })
    a.use('*', costlyRequests())
    a.get('/api/v1/students', (c) => c.json({ ok: true }))
    await a.request('/api/v1/students')
    expect(store.counters.size).toBe(1)
  })

  it('someone not signed in is not counted (the route itself refuses them)', async () => {
    const store = new MemoryRateLimitStore()
    const { a, as } = app(store)
    as(undefined)
    for (let i = 0; i < 30; i++) await a.request('/api/v1/fees/exports', { method: 'POST' })
    expect(store.counters.size).toBe(0)
  })
})
