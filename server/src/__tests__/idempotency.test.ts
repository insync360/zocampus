import { createHash } from 'node:crypto'
// Idempotency logic against the in-memory store. The Postgres store gets the same scenarios in
// integration/api.test.ts.
import { afterEach, describe, expect, it } from 'vitest'
import { IDEMPOTENCY_TTL_MS, IN_PROGRESS_TIMEOUT_MS, idempotent, requestHash } from '../http/idempotency'
import { buildTestApp } from './helpers'

let cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanup.map((close) => close()))
  cleanup = []
})

const KEY = '0192f3a4-5b6c-7d8e-9f01-23456789abcd'
// app.request() has no socket, so the client IP is "unknown"; scopes hold its hash.
const UNKNOWN_IP_SCOPE = `ip:${createHash('sha256').update('unknown').digest('hex').slice(0, 32)}`

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

function idempotentApp() {
  const writes: unknown[] = []
  const gate = { current: undefined as ReturnType<typeof deferred> | undefined, entered: deferred() }
  let failNext: number | undefined
  const built = buildTestApp(
    {},
    {
      mount: ({ v1 }) => {
        v1.post('/payments', idempotent(), async (c) => {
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
        v1.delete('/payments/:id', idempotent(), (c) => c.body(null, 204))
        v1.get('/payments', idempotent(), (c) => c.json({ list: [] }))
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
    const { app, writes } = idempotentApp()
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
      scope: UNKNOWN_IP_SCOPE,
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
      scope: UNKNOWN_IP_SCOPE,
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
    const ref = (claimId: string) => ({ scope: UNKNOWN_IP_SCOPE, key: KEY, claimId })
    await stores.idempotency.release(ref('slow'))
    await stores.idempotency.complete(ref('slow'), { status: 201, body: 'slow', contentType: null })
    const third = await stores.idempotency.claim(claim('third', later))
    expect(third).toMatchObject({ claimed: false, existing: { status: 'in_progress' } })

    await stores.idempotency.complete(ref('retry'), { status: 201, body: 'retry', contentType: null })
    const after = await stores.idempotency.claim(claim('fourth', later))
    expect(after).toMatchObject({ claimed: false, existing: { status: 'completed', response: { body: 'retry' } } })
  })
})
