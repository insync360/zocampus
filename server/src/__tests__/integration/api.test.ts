// The real app (createApp + createRuntime: Postgres stores, pg-boss, migrations) against the Docker test database.
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createApp, type App } from '../../app'
import { withTransaction } from '../../db/pool'
import { parseMigrations } from '../../db/migrator'
import { completeIdempotentIn, IdempotencyClaimLostError, idempotent } from '../../http/idempotency'
import { rateLimit } from '../../http/rate-limit'
import { validate } from '../../http/validate'
import { IDEMPOTENCY_TTL_MS, IN_PROGRESS_TIMEOUT_MS } from '../../http/idempotency'
import { recurringJobs } from '../../jobs'
import { TEST_NOW } from '../helpers'
import { createTestRuntime, createTestSchema, type TestDatabase, type TestRuntime } from './test-db'

let db: TestDatabase
let runtime: TestRuntime
let app: App
const gate: { hold?: Promise<void>; entered?: () => void } = {}

beforeAll(async () => {
  db = await createTestSchema()
  await db.pool.query('CREATE TABLE test_payments (id serial PRIMARY KEY, amount integer NOT NULL)')
  // The app runs as app_user, which gets nothing by default.
  await db.pool.query('GRANT SELECT, INSERT ON test_payments TO app_user')
  await db.pool.query('GRANT USAGE ON SEQUENCE test_payments_id_seq TO app_user')
  runtime = createTestRuntime(db)
  await runtime.jobs.start()
  app = createApp(runtime.deps, {
    mount: ({ v1 }) => {
      // Stands in for Prompt 5's sign-in middleware.
      v1.use('*', async (c, next) => {
        if (!c.req.header('x-test-anonymous')) c.set('userId', c.req.header('x-test-user') ?? 'user-1')
        await next()
      })
      // A stand-in for a real write: validated, idempotent, one transaction that also stores the response.
      v1.post(
        '/payments',
        rateLimit({ name: 'payments', limit: 50, windowSeconds: 60, by: 'ip' }),
        idempotent(),
        validate('json', z.object({ amount: z.number().int().positive() })),
        async (c) => {
          const { amount } = c.req.valid('json')
          gate.entered?.()
          if (gate.hold) await gate.hold
          const row = await withTransaction(c.var.deps.db, async (tx) => {
            const result = await tx.execute<{ id: number }>(
              sql`INSERT INTO test_payments (amount) VALUES (${amount}) RETURNING id`,
            )
            const inserted = result.rows[0]!
            await completeIdempotentIn(c, tx, 201, { id: inserted.id, amount })
            if (c.req.header('x-fail-after-complete')) throw new Error('failed after completing, before commit')
            return inserted
          })
          return c.json({ id: row.id, amount }, 201)
        },
      )
      // Before sign-in: scoped to the client IP, with the response stored in the write's transaction.
      v1.post('/anon-payments', idempotent({ requireUser: false }), async (c) => {
        const row = await withTransaction(c.var.deps.db, async (tx) => {
          const result = await tx.execute<{ id: number }>(
            sql`INSERT INTO test_payments (amount) VALUES (1) RETURNING id`,
          )
          await completeIdempotentIn(c, tx, 201, { id: result.rows[0]!.id })
          return result.rows[0]!
        })
        return c.json({ id: row.id }, 201)
      })
      v1.post('/anon-pings', idempotent({ requireUser: false }), (c) => c.json({ pong: true }, 201))
      v1.post('/otp', rateLimit({ name: 'otp', limit: 2, windowSeconds: 60, by: 'ip' }), (c) => c.json({ sent: true }))
    },
  })
}, 60_000)

// Tests that move the clock don't leak it into the next test.
afterEach(() => {
  runtime.clock.set(TEST_NOW)
})

afterAll(async () => {
  await runtime?.close()
  await db?.drop()
}, 30_000)

const KEY = '0192f3a4-5b6c-7d8e-9f01-23456789abcd'
const pay = (amount: number, key = KEY) =>
  app.request('/api/v1/payments', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify({ amount }),
  })
const paymentCount = async () => Number((await db.pool.query('SELECT count(*) FROM test_payments')).rows[0].count)

describe('health', () => {
  it('liveness is 200 with the release', async () => {
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'ok', release: 'test-sha' })
  })

  it('ready is 200 when the database answers, migrations are current and jobs run', async () => {
    // Readiness results are cached for 5 s on the (fixed) test clock, so each readiness test uses a fresh app: a
    // stale result from another test can't make it pass.
    const res = await createApp(runtime.deps).request('/api/health/ready')
    expect(await res.json()).toEqual({ status: 'ok', checks: { database: 'ok', migrations: 'ok', jobs: 'ok' } })
    expect(res.status).toBe(200)
  })

  it('ready is 503 naming a pending migration', async () => {
    const pending = createApp({
      ...runtime.deps,
      migrations: [...runtime.deps.migrations, ...parseMigrations([{ filename: '9999_future.sql', sql: 'select 1;' }])],
    })
    const res = await pending.request('/api/health/ready')
    expect(res.status).toBe(503)
    // Only ok/fail is public; the pending migration's name goes to the log.
    expect(await res.json()).toEqual({
      status: 'unavailable',
      checks: { database: 'ok', migrations: 'fail', jobs: 'ok' },
    })
    expect(runtime.logs.find((l) => l.msg === 'readiness: migrations not current')).toMatchObject({
      pending: ['9999_future'],
    })
  })
})

describe('idempotent writes before sign-in (ip: scope) against Postgres', () => {
  const anon = (path: string, key: string) =>
    app.request(path, { method: 'POST', headers: { 'idempotency-key': key, 'x-test-anonymous': '1' } })
  const stored = async (key: string) =>
    (
      await db.pool.query(`SELECT scope, status, response_status, response_body FROM idempotency_keys WHERE key = $1`, [
        key,
      ])
    ).rows

  it.each([
    ['completeIn (in the write transaction)', '/api/v1/anon-payments', '0192f3a4-5b6c-7d8e-9f01-0000000a0001'],
    ['complete (after the handler)', '/api/v1/anon-pings', '0192f3a4-5b6c-7d8e-9f01-0000000a0002'],
  ])('%s stores no body, and a replay is 409 idempotency_already_processed', async (_label, path, key) => {
    const before = await paymentCount()
    expect((await anon(path, key)).status).toBe(201)
    const rows = await stored(key)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'completed', response_status: 201, response_body: null })
    expect(rows[0].scope).toMatch(/^ip:/)

    const replay = await anon(path, key)
    expect(replay.status).toBe(409)
    expect(await replay.json()).toMatchObject({ error: { code: 'idempotency_already_processed' } })
    expect(await paymentCount()).toBe(before + (path.endsWith('payments') ? 1 : 0))
  })
})

describe('idempotent writes against Postgres', () => {
  it('replays the stored response and writes once', async () => {
    const before = await paymentCount()
    const first = await pay(500)
    expect(first.status).toBe(201)
    const body = await first.json()

    const replay = await pay(500)
    expect(replay.status).toBe(201)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(await replay.json()).toEqual(body)
    expect(await paymentCount()).toBe(before + 1)
  })

  it('rejects a reused key with a different body (422) and writes nothing', async () => {
    const before = await paymentCount()
    const res = await pay(999)
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ error: { code: 'idempotency_key_reused' } })
    expect(await paymentCount()).toBe(before)
  })

  it('answers a duplicate that arrives mid-request with 409', async () => {
    const key = '0192f3a4-5b6c-7d8e-9f01-000000000409'
    let release!: () => void
    gate.hold = new Promise((resolve) => (release = resolve))
    const entered = new Promise<void>((resolve) => (gate.entered = resolve))
    const first = pay(700, key)
    await entered

    const duplicate = await pay(700, key)
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toMatchObject({ error: { code: 'idempotency_in_progress' } })

    release()
    gate.hold = undefined
    gate.entered = undefined
    expect((await first).status).toBe(201)
  })

  it('lets exactly one of many simultaneous identical requests write', async () => {
    const key = '0192f3a4-5b6c-7d8e-9f01-000000000005'
    const before = await paymentCount()
    const responses = await Promise.all(Array.from({ length: 8 }, () => pay(800, key)))
    const statuses = responses.map((r) => r.status)
    const fresh = responses.filter((r) => r.status === 201 && !r.headers.get('idempotent-replayed'))
    expect(fresh).toHaveLength(1)
    // Any other answer is shown with its body (a pool or connection error reads as a 500 here).
    const others = responses.filter((r) => r.status !== 201 && r.status !== 409)
    expect(await Promise.all(others.map(async (r) => `${r.status} ${await r.text()}`)), statuses.join()).toEqual([])
    expect(await paymentCount()).toBe(before + 1)
  })

  it('stores keys in idempotency_keys with a 24-hour expiry, and the cleanup job removes expired ones', async () => {
    const key = '0192f3a4-5b6c-7d8e-9f01-0000000000c1'
    expect((await pay(321, key)).status).toBe(201)
    const { rows } = await db.pool.query(
      `SELECT scope, status, response_status, created_at, expires_at FROM idempotency_keys WHERE key = $1`,
      [key],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ scope: 'user:user-1', status: 'completed', response_status: 201 })
    expect(rows[0].expires_at.getTime() - rows[0].created_at.getTime()).toBe(IDEMPOTENCY_TTL_MS)

    const cleanup = recurringJobs(runtime.deps).find((j) => j.name === 'idempotency-cleanup')!
    const live = async () =>
      Number((await db.pool.query('SELECT count(*) FROM idempotency_keys WHERE key = $1', [key])).rows[0].count)
    await cleanup.run()
    expect(await live()).toBe(1)
    runtime.clock.advance(IDEMPOTENCY_TTL_MS)
    const result = (await cleanup.run()) as { deleted: number }
    expect(result.deleted).toBeGreaterThanOrEqual(1)
    expect(await live()).toBe(0)
  })

  it('never lets a request complete or release a claim a retry took over (Postgres store)', async () => {
    const store = runtime.deps.stores.idempotency
    const key = '0192f3a4-5b6c-7d8e-9f01-0000000000c2'
    const scope = 'user:test-takeover'
    const now = runtime.clock.now()
    const claim = (claimId: string, at: Date) => ({
      scope,
      key,
      claimId,
      requestHash: 'h',
      method: 'POST',
      path: '/api/v1/payments',
      now: at,
      expiresAt: new Date(at.getTime() + IDEMPOTENCY_TTL_MS),
      staleBefore: new Date(at.getTime() - IN_PROGRESS_TIMEOUT_MS),
    })
    const ref = (claimId: string) => ({ scope, key, claimId })
    const slowId = '0192f3a4-0000-7000-8000-000000000001'
    const retryId = '0192f3a4-0000-7000-8000-000000000002'
    expect(await store.claim(claim(slowId, now))).toEqual({ claimed: true })
    // Not yet abandoned: no takeover.
    expect(await store.claim(claim(retryId, now))).toMatchObject({ claimed: false })
    const later = new Date(now.getTime() + IN_PROGRESS_TIMEOUT_MS)
    expect(await store.claim(claim(retryId, later))).toEqual({ claimed: true })

    await store.release(ref(slowId))
    await store.complete(ref(slowId), { status: 201, body: 'slow', contentType: null })
    const row = await db.pool.query('SELECT status, claim_id FROM idempotency_keys WHERE scope = $1 AND key = $2', [
      scope,
      key,
    ])
    expect(row.rows).toEqual([{ status: 'in_progress', claim_id: retryId }])

    // In a transaction, the late original can't record its response either: it throws, rolling its write back.
    await expect(
      withTransaction(runtime.deps.db, (tx) =>
        store.completeIn(tx, ref(slowId), { status: 201, body: 'slow', contentType: null }),
      ),
    ).rejects.toThrow(IdempotencyClaimLostError)

    await store.complete(ref(retryId), { status: 201, body: 'retry', contentType: 'application/json' })
    expect(await store.claim(claim('0192f3a4-0000-7000-8000-000000000003', later))).toMatchObject({
      claimed: false,
      existing: { status: 'completed', response: { body: 'retry' } },
    })
  })

  it('stores the response in the same transaction as the write: a rollback undoes both and frees the key', async () => {
    const key = '0192f3a4-5b6c-7d8e-9f01-0000000000c3'
    const before = await paymentCount()
    const failing = await app.request('/api/v1/payments', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key, 'x-fail-after-complete': '1' },
      body: JSON.stringify({ amount: 444 }),
    })
    expect(failing.status).toBe(500)
    expect(await paymentCount()).toBe(before)
    expect((await db.pool.query('SELECT 1 FROM idempotency_keys WHERE key = $1', [key])).rows).toHaveLength(0)

    const retry = await pay(444, key)
    expect(retry.status).toBe(201)
    expect(await paymentCount()).toBe(before + 1)
    const stored = await db.pool.query('SELECT status, response_body FROM idempotency_keys WHERE key = $1', [key])
    expect(stored.rows).toEqual([{ status: 'completed', response_body: JSON.stringify(await retry.json()) }])
  })

  it('validation errors are typed and leave no key behind', async () => {
    const key = '0192f3a4-5b6c-7d8e-9f01-000000000400'
    const res = await pay(-5, key)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'validation_failed', details: [{ path: 'amount' }] } })
    expect((await db.pool.query('SELECT 1 FROM idempotency_keys WHERE key = $1', [key])).rows).toHaveLength(0)
  })
})

describe('rate limiting against Postgres', () => {
  it('429s past the limit with Retry-After, counting in rate_limit_counters', async () => {
    runtime.clock.set('2026-10-02T04:40:20.000Z')
    expect((await app.request('/api/v1/otp', { method: 'POST' })).status).toBe(200)
    expect((await app.request('/api/v1/otp', { method: 'POST' })).status).toBe(200)
    const res = await app.request('/api/v1/otp', { method: 'POST' })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('40')
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited' } })

    const { rows } = await db.pool.query(`SELECT count FROM rate_limit_counters WHERE window_start = $1`, [
      new Date('2026-10-02T04:40:00.000Z'),
    ])
    expect(rows).toEqual([{ count: 3 }])

    const cleanup = recurringJobs(runtime.deps).find((j) => j.name === 'rate-limit-cleanup')!
    runtime.clock.set('2026-10-02T04:41:00.000Z')
    const expired = await db.pool.query(`SELECT 1 FROM rate_limit_counters WHERE expires_at <= $1`, [
      runtime.clock.now(),
    ])
    expect(expired.rowCount).toBeGreaterThanOrEqual(1)
    expect(await cleanup.run()).toEqual({ deleted: expired.rowCount })
    expect((await db.pool.query('SELECT count(*) FROM rate_limit_counters')).rows[0].count).toBe('0')
  })
})

// Prompt 37: every connection busy for longer than the pool waits (2 s) is "try again shortly", not a 500, and the
// write is not lost: the key is free, so the client's retry (the offline attendance queue does this) goes through.
describe('a full connection pool', () => {
  it('answers 503 with Retry-After, logs it as database unavailable, and the retry writes once', async () => {
    const before = await paymentCount()
    const key = '0192f3a4-5b6c-7d8e-9f01-2345678937aa'
    // The app pool holds 10 connections (src/db/pool.ts): occupy them all for longer than two 2 s waits (the route's
    // rate limit gives up after the first and lets the request through; the write's own wait is the second).
    const holders = Array.from({ length: 10 }, () =>
      withTransaction(runtime.deps.db, (tx) => tx.execute(sql`SELECT pg_sleep(5.5)`)),
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    const busy = await pay(700, key)
    expect(busy.status).toBe(503)
    expect(busy.headers.get('retry-after')).toBe('2')
    expect(await busy.json()).toEqual({
      error: { code: 'service_unavailable', message: 'The service is busy right now. Please try again in a moment.' },
    })
    // This request's own log lines (other work of the shared runtime may log meanwhile).
    const mine = runtime.logs.filter((line) => line.requestId === busy.headers.get('x-request-id'))
    expect(mine.some((line) => line.msg === 'database unavailable' && line.level === 'error')).toBe(true)
    expect(mine.some((line) => line.msg === 'unhandled error')).toBe(false)
    await Promise.all(holders)
    expect(await paymentCount()).toBe(before)

    const retry = await pay(700, key)
    expect(retry.status).toBe(201)
    expect(await paymentCount()).toBe(before + 1)
  }, 20_000)
})

describe('routing and request ids', () => {
  it('404s unknown routes with the typed shape and echoes the request id', async () => {
    const res = await app.request('/api/platform/nope', { headers: { 'x-request-id': 'trace-12345678' } })
    expect(res.status).toBe(404)
    expect(res.headers.get('x-request-id')).toBe('trace-12345678')
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'No route for GET /api/platform/nope' },
    })
  })
})

describe('jobs', () => {
  it('created the queues with retries and backoff, and scheduled the recurring jobs in IST', async () => {
    const boss = runtime.jobs.boss()!
    const queue = await boss.getQueue('idempotency-cleanup')
    expect(queue).toMatchObject({ retryLimit: 5, retryBackoff: true, deleteAfterSeconds: 30 * 24 * 60 * 60 })
    const schedules = await boss.getSchedules()
    expect(schedules.map((s) => [s.name, s.cron, s.timezone]).sort()).toEqual([
      ['auth-cleanup', '45 * * * *', 'Asia/Kolkata'],
      ['billing-drafts', '30 6 * * *', 'Asia/Kolkata'],
      ['gateway-reconcile', '15 1 * * *', 'Asia/Kolkata'],
      ['idempotency-cleanup', '0 * * * *', 'Asia/Kolkata'],
      ['late-fees', '30 0 * * *', 'Asia/Kolkata'],
      ['privacy-retention', '30 2 * * *', 'Asia/Kolkata'],
      ['rate-limit-cleanup', '30 * * * *', 'Asia/Kolkata'],
      ['usage-daily', '55 23 * * *', 'Asia/Kolkata'],
    ])
  })

  it('runs a queued idempotency-cleanup job through the worker', async () => {
    const boss = runtime.jobs.boss()!
    const id = await boss.send('idempotency-cleanup', {})
    expect(id).toBeTruthy()
    let state: string | undefined
    for (let i = 0; i < 60 && state !== 'completed'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      const [job] = await boss.findJobs('idempotency-cleanup', { id: id! })
      state = job?.state
    }
    expect(state).toBe('completed')
    expect(runtime.logs.some((l) => l.msg === 'job done' && l.job === 'idempotency-cleanup')).toBe(true)
  }, 20_000)
})
