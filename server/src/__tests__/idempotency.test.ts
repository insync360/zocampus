// Idempotency logic against the in-memory store. The Postgres store gets the same scenarios in
// integration/api.test.ts.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import {
  completeIdempotentIn,
  IdempotencyClaimLostError,
  IDEMPOTENCY_TTL_MS,
  IN_PROGRESS_TIMEOUT_MS,
  idempotent,
  requestHash,
} from '../http/idempotency'
import { DEV_IP_HASH_SECRET } from '../config'
import { keyedHash } from '../lib/keyed-hash'
import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../http/types'
import { buildTestApp } from './helpers'

let cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanup.map((close) => close()))
  cleanup = []
})

const KEY = '0192f3a4-5b6c-7d8e-9f01-23456789abcd'
// app.request() has no socket, so the client IP is "unknown"; scopes hold its hash.
const UNKNOWN_IP_SCOPE = `ip:${keyedHash(DEV_IP_HASH_SECRET, 'unknown').slice(0, 32)}`
/** idempotentApp() signs every request in as this user unless it is anonymous. */
const USER_SCOPE = 'user:u-test'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

/** A test app. Signed in as u-test by default (stands in for Prompt 5's sign-in); `anonymous` skips sign-in. */
function idempotentApp({ anonymous = false } = {}) {
  const writes: unknown[] = []
  const gate = { current: undefined as ReturnType<typeof deferred> | undefined, entered: deferred() }
  let failNext: number | undefined
  const built = buildTestApp(
    {},
    {
      mount: ({ v1 }) => {
        if (!anonymous) {
          v1.use('*', async (c, next) => {
            c.set('userId', 'u-test')
            await next()
          })
        }
        v1.post('/payments', idempotent({ requireUser: false }), async (c) => {
          const body = await c.req.json()
          gate.entered.resolve()
          if (gate.current) await gate.current.promise
          if (failNext) {
            const status = failNext
            failNext = undefined
            if (status === 500) throw new Error('database went away')
            return c.json({ error: { code: 'conflict', message: 'nope' } }, 409)
          }
          writes.push(body)
          return c.json({ id: `pay-${writes.length}`, amount: body.amount }, 201)
        })
        v1.delete('/payments/:id', idempotent({ requireUser: false }), (c) => c.body(null, 204))
        v1.get('/payments', idempotent({ requireUser: false }), (c) => c.json({ list: [] }))
      },
    },
  )
  cleanup.push(built.close)
  const post = (body: unknown, key: string | null = KEY, path = '/api/v1/payments') =>
    built.app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
      body: JSON.stringify(body),
    })
  return { ...built, writes, gate, post, failWith: (status: number) => (failNext = status) }
}

describe('requestHash', () => {
  it('changes with the method, path, query or body', () => {
    const base = requestHash('POST', '/a', '{}')
    expect(requestHash('POST', '/a', '{}')).toBe(base)
    expect(requestHash('PUT', '/a', '{}')).not.toBe(base)
    expect(requestHash('POST', '/a?x=1', '{}')).not.toBe(base)
    expect(requestHash('POST', '/a', '{"a":1}')).not.toBe(base)
  })

  it("includes a school session's active role, so a request run in one role never replays in another", () => {
    expect(requestHash('POST', '/a', '{}', 'teacher')).not.toBe(requestHash('POST', '/a', '{}', 'admin'))
    expect(requestHash('POST', '/a', '{}', 'teacher')).not.toBe(requestHash('POST', '/a', '{}'))
  })
})

describe('idempotent()', () => {
  it('requires a UUID Idempotency-Key on writes', async () => {
    const { post } = idempotentApp()
    const missing = await post({ amount: 100 }, null)
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ error: { code: 'idempotency_key_required' } })
    const invalid = await post({ amount: 100 }, 'not-a-uuid')
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ error: { code: 'idempotency_key_invalid' } })
  })

  it('does nothing for reads', async () => {
    const { app } = idempotentApp()
    expect((await app.request('/api/v1/payments')).status).toBe(200)
  })

  it('replays the first response for the same key and body, and writes once', async () => {
    const { post, writes } = idempotentApp()
    const first = await post({ amount: 100 })
    expect(first.status).toBe(201)
    expect(first.headers.get('idempotent-replayed')).toBeNull()
    const firstBody = await first.json()

    const replay = await post({ amount: 100 })
    expect(replay.status).toBe(201)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(replay.headers.get('content-type')).toContain('application/json')
    expect(await replay.json()).toEqual(firstBody)
    expect(writes).toHaveLength(1)
  })

  it('treats the key case-insensitively', async () => {
    const { post, writes } = idempotentApp()
    await post({ amount: 100 })
    const replay = await post({ amount: 100 }, KEY.toUpperCase())
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(writes).toHaveLength(1)
  })

  it('replays an empty 204', async () => {
    const { app } = idempotentApp()
    const del = () => app.request('/api/v1/payments/p1', { method: 'DELETE', headers: { 'idempotency-key': KEY } })
    expect((await del()).status).toBe(204)
    const again = await del()
    expect(again.status).toBe(204)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
  })

  it('rejects the same key with a different body: 422 idempotency_key_reused', async () => {
    const { post, writes } = idempotentApp()
    await post({ amount: 100 })
    const res = await post({ amount: 999 })
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ error: { code: 'idempotency_key_reused' } })
    expect(writes).toHaveLength(1)
  })

  it('rejects the same key on a different endpoint: 422', async () => {
    const { post } = idempotentApp()
    await post({ amount: 100 })
    const res = await post({ amount: 100 }, KEY, '/api/v1/payments?retry=1')
    expect(res.status).toBe(422)
  })

  it('answers a concurrent duplicate with 409 idempotency_in_progress, then replays once the first finishes', async () => {
    const { post, gate, writes } = idempotentApp()
    gate.current = deferred()
    const first = post({ amount: 100 })
    await gate.entered.promise

    const duplicate = await post({ amount: 100 })
    expect(duplicate.status).toBe(409)
    expect(duplicate.headers.get('retry-after')).toBe('1')
    expect(await duplicate.json()).toMatchObject({ error: { code: 'idempotency_in_progress' } })

    gate.current.resolve()
    expect((await first).status).toBe(201)
    gate.current = undefined
    expect((await post({ amount: 100 })).headers.get('idempotent-replayed')).toBe('true')
    expect(writes).toHaveLength(1)
  })

  it('releases the key after a failure, so the client can retry with it', async () => {
    const { post, writes, failWith } = idempotentApp()
    failWith(500)
    expect((await post({ amount: 100 })).status).toBe(500)
    failWith(409)
    expect((await post({ amount: 100 })).status).toBe(409)
    const retry = await post({ amount: 100 })
    expect(retry.status).toBe(201)
    expect(retry.headers.get('idempotent-replayed')).toBeNull()
    expect(writes).toHaveLength(1)
  })

  it('scopes keys per client: the same key from another client is a separate request', async () => {
    const { app, writes } = idempotentApp({ anonymous: true })
    const from = (ip: string) =>
      app.request(
        '/api/v1/payments',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
          body: '{"amount":1}',
        },
        { incoming: { socket: { remoteAddress: ip } } } as never,
      )
    expect((await from('203.0.113.9')).headers.get('idempotent-replayed')).toBeNull()
    expect((await from('198.51.100.1')).headers.get('idempotent-replayed')).toBeNull()
    expect(writes).toHaveLength(2)
  })

  it('forgets keys after 24 hours, and the cleanup deletes them', async () => {
    const { post, writes, clock, stores } = idempotentApp()
    await post({ amount: 100 })
    clock.advance(IDEMPOTENCY_TTL_MS - 1)
    expect((await post({ amount: 100 })).headers.get('idempotent-replayed')).toBe('true')
    expect(await stores.idempotency.deleteExpired(clock.now())).toBe(0)
    clock.advance(1)
    expect(await stores.idempotency.deleteExpired(clock.now())).toBe(1)
    expect((await post({ amount: 100 })).headers.get('idempotent-replayed')).toBeNull()
    expect(writes).toHaveLength(2)
  })

  it('lets a retry take over a claim abandoned by a crashed request', async () => {
    const { post, stores, clock, writes } = idempotentApp()
    // Simulate a server that claimed the key and died before answering.
    const now = clock.now()
    await stores.idempotency.claim({
      scope: USER_SCOPE,
      key: KEY,
      claimId: 'crashed-claim',
      requestHash: requestHash('POST', '/api/v1/payments', JSON.stringify({ amount: 100 })),
      method: 'POST',
      path: '/api/v1/payments',
      now,
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
      staleBefore: new Date(now.getTime() - IN_PROGRESS_TIMEOUT_MS),
    })
    expect((await post({ amount: 100 })).status).toBe(409)
    clock.advance(IN_PROGRESS_TIMEOUT_MS)
    expect((await post({ amount: 100 })).status).toBe(201)
    expect(writes).toHaveLength(1)
  })

  it('never lets a request complete or release a claim a retry took over', async () => {
    const { stores, clock } = idempotentApp()
    const now = clock.now()
    const claim = (claimId: string, at: Date) => ({
      scope: USER_SCOPE,
      key: KEY,
      claimId,
      requestHash: 'h',
      method: 'POST',
      path: '/api/v1/payments',
      now: at,
      expiresAt: new Date(at.getTime() + IDEMPOTENCY_TTL_MS),
      staleBefore: new Date(at.getTime() - IN_PROGRESS_TIMEOUT_MS),
    })
    expect(await stores.idempotency.claim(claim('slow', now))).toEqual({ claimed: true })
    const later = new Date(now.getTime() + IN_PROGRESS_TIMEOUT_MS)
    expect(await stores.idempotency.claim(claim('retry', later))).toEqual({ claimed: true })

    // The slow original finishes late: it must not delete or overwrite the retry's claim.
    const ref = (claimId: string) => ({ scope: USER_SCOPE, key: KEY, claimId })
    await stores.idempotency.release(ref('slow'))
    await stores.idempotency.complete(ref('slow'), { status: 201, body: 'slow', contentType: null })
    await expect(
      stores.idempotency.completeIn({} as never, ref('slow'), { status: 201, body: 'slow', contentType: null }),
    ).rejects.toThrow(IdempotencyClaimLostError)
    const third = await stores.idempotency.claim(claim('third', later))
    expect(third).toMatchObject({ claimed: false, existing: { status: 'in_progress' } })

    await stores.idempotency.complete(ref('retry'), { status: 201, body: 'retry', contentType: null })
    const after = await stores.idempotency.claim(claim('fourth', later))
    expect(after).toMatchObject({ claimed: false, existing: { status: 'completed', response: { body: 'retry' } } })
  })
})

describe('idempotent() before sign-in (an ip: scope)', () => {
  it('runs the write once but never stores or replays the response body', async () => {
    const { post, writes, stores } = idempotentApp({ anonymous: true })
    expect((await post({ amount: 100 })).status).toBe(201)
    const row = stores.idempotency.rows.get(`${UNKNOWN_IP_SCOPE}|${KEY}`)
    expect(row).toMatchObject({ status: 'completed', response: { status: 201, body: '' } })

    const again = await post({ amount: 100 })
    expect(again.status).toBe(409)
    expect(again.headers.get('idempotent-replayed')).toBeNull()
    expect(await again.json()).toMatchObject({ error: { code: 'idempotency_already_processed' } })
    expect(writes).toHaveLength(1)
  })

  it('still rejects a reused key with a different body (422)', async () => {
    const { post } = idempotentApp({ anonymous: true })
    await post({ amount: 100 })
    expect((await post({ amount: 5 })).status).toBe(422)
  })
})

const signIn: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('userId', 'u-test')
  await next()
}

describe('idempotent() options', () => {
  it('requires a signed-in user by default, failing loudly (500, logged) when sign-in did not run first', async () => {
    const built = buildTestApp({}, { mount: ({ v1 }) => v1.post('/things', idempotent(), (c) => c.json({ ok: true })) })
    cleanup.push(built.close)
    const res = await built.app.request('/api/v1/things', { method: 'POST', headers: { 'idempotency-key': KEY } })
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ error: { code: 'internal_error' } })
    const line = built.logs.find((l) => l.msg === 'unhandled error')
    expect((line!.err as { message: string }).message).toMatch(/sign-in middleware/)
  })

  it('scopes keys to the signed-in user', async () => {
    let calls = 0
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) =>
          v1.post(
            '/things',
            async (c, next) => {
              c.set('userId', c.req.header('x-user') ?? '')
              await next()
            },
            idempotent(),
            (c) => c.json({ call: ++calls }, 201),
          ),
      },
    )
    cleanup.push(built.close)
    const as = (user: string) =>
      built.app.request('/api/v1/things', { method: 'POST', headers: { 'idempotency-key': KEY, 'x-user': user } })
    expect(await (await as('u1')).json()).toEqual({ call: 1 })
    expect(await (await as('u1')).json()).toEqual({ call: 1 }) // replayed
    expect(await (await as('u2')).json()).toEqual({ call: 2 }) // another user's key space
    expect([...built.stores.idempotency.rows.keys()].sort()).toEqual([`user:u1|${KEY}`, `user:u2|${KEY}`])
  })

  it('lets a route set its own takeover timeout', async () => {
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) =>
          v1.post('/imports', idempotent({ requireUser: false, inProgressTimeoutMs: 10 * 60_000 }), (c) =>
            c.json({ ok: true }, 201),
          ),
      },
    )
    cleanup.push(built.close)
    const now = built.clock.now()
    await built.stores.idempotency.claim({
      scope: UNKNOWN_IP_SCOPE,
      key: KEY,
      claimId: 'crashed',
      requestHash: requestHash('POST', '/api/v1/imports', ''),
      method: 'POST',
      path: '/api/v1/imports',
      now,
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
      staleBefore: now,
    })
    const post = () => built.app.request('/api/v1/imports', { method: 'POST', headers: { 'idempotency-key': KEY } })
    built.clock.advance(IN_PROGRESS_TIMEOUT_MS) // past the default, not past this route's 10 minutes
    expect((await post()).status).toBe(409)
    built.clock.advance(10 * 60_000 - IN_PROGRESS_TIMEOUT_MS)
    expect((await post()).status).toBe(201)
  })

  it('completeIn(tx) stores the response through the store inside the handler, and the middleware leaves it', async () => {
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) =>
          v1.post('/payments', signIn, idempotent(), async (c) => {
            const body = { id: 'pay-1' }
            // In real code this runs inside withTransaction(db, async (tx) => { ...write...; await completeIn(...) }).
            await completeIdempotentIn(c, {} as never, 201, body)
            return c.json(body, 201)
          }),
      },
    )
    cleanup.push(built.close)
    const post = () => built.app.request('/api/v1/payments', { method: 'POST', headers: { 'idempotency-key': KEY } })
    expect((await post()).status).toBe(201)
    const row = built.stores.idempotency.rows.get(`${USER_SCOPE}|${KEY}`)
    expect(row).toMatchObject({ status: 'completed', response: { status: 201, body: '{"id":"pay-1"}' } })
    expect((await post()).headers.get('idempotent-replayed')).toBe('true')
  })

  it('answers a request whose claim a retry took over with 409 idempotency_in_progress, not a 500', async () => {
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) =>
          v1.post('/payments', idempotent({ requireUser: false }), async (c) => {
            // While this request ran, a retry took its claim over.
            built.stores.idempotency.rows.get(`${UNKNOWN_IP_SCOPE}|${KEY}`)!.claimId = 'the-retry'
            await completeIdempotentIn(c, {} as never, 201, { id: 'pay-1' })
            return c.json({ id: 'pay-1' }, 201)
          }),
      },
    )
    cleanup.push(built.close)
    const res = await built.app.request('/api/v1/payments', { method: 'POST', headers: { 'idempotency-key': KEY } })
    expect(res.status).toBe(409)
    expect(res.headers.get('retry-after')).toBe('1')
    expect(await res.json()).toMatchObject({ error: { code: 'idempotency_in_progress' } })
    expect(built.captured).toHaveLength(0) // not sent to Sentry
    expect(built.logs.some((l) => l.msg === 'unhandled error')).toBe(false)
  })

  it('completeIn(tx) outside an idempotent route is a programming error', async () => {
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) =>
          v1.post('/x', async (c) => {
            await completeIdempotentIn(c, {} as never, 201, {})
            return c.json({})
          }),
      },
    )
    cleanup.push(built.close)
    expect((await built.app.request('/api/v1/x', { method: 'POST' })).status).toBe(500)
  })
})

// Regression (Prompt 17): a committed write answered 500 under load. undici registers a Response whose body was
// cloned with a FinalizationRegistry that cancels the body's stream when that Response is garbage-collected; Hono sets a
// header on a finished response by wrapping its body in a new Response, so the cloned one became garbage while its
// stream lived on in the new one, and a later header (CORS, security headers) threw "Response body object should not
// be disturbed or locked". Here a garbage collection is forced between the outer middlewares' header writes.
describe('idempotent() and the response it stores', () => {
  const gc = (() => {
    setFlagsFromString('--expose_gc')
    return runInNewContext('gc') as () => void
  })()

  function gcApp() {
    const built = buildTestApp(
      {},
      {
        mount: ({ v1 }) => {
          v1.use('*', async (c, next) => {
            c.set('userId', 'u-test')
            await next()
            // A header after the response is finished (as sign-in's cookie refresh or CORS does), then a collection.
            c.header('x-after', '1')
            gc()
            await new Promise((r) => setTimeout(r, 20))
            gc()
            await new Promise((r) => setTimeout(r, 20))
          })
          v1.post('/collect', idempotent({ requireUser: false }), async (c) => c.json({ receiptNo: 'AY26-0336' }, 201))
        },
      },
    )
    cleanup.push(built.close)
    return built
  }

  it('keeps every committed answer a 2xx: concurrent writes never turn into 500s after the response is stored', async () => {
    const { app, stores } = gcApp()
    const keys = Array.from({ length: 12 }, (_, i) => `0192f3a4-5b6c-7d8e-9f01-${String(i).padStart(12, '0')}`)
    const answers = await Promise.all(
      keys.map((key) =>
        app.request('/api/v1/collect', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': key },
          body: '{}',
        }),
      ),
    )
    expect(answers.map((r) => r.status)).toEqual(keys.map(() => 201))
    for (const r of answers) {
      expect(await r.json()).toEqual({ receiptNo: 'AY26-0336' })
      expect(r.headers.get('x-after')).toBe('1')
      expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    }
    // What was stored is what was sent.
    const stored = [...stores.idempotency.rows.values()]
    expect(stored.map((s) => s.response?.body)).toEqual(keys.map(() => '{"receiptNo":"AY26-0336"}'))
  })
})
