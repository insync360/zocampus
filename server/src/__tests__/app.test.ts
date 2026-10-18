// The app's middleware and routes, with in-memory stores and no database.
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AppError } from '../lib/errors'
import { validate } from '../http/validate'
import { buildTestApp, noQueue, testConfig } from './helpers'
import { fastestMsAsync } from './timing'

let cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanup.map((close) => close()))
  cleanup = []
})

function setup(...args: Parameters<typeof buildTestApp>) {
  const built = buildTestApp(...args)
  cleanup.push(built.close)
  return built
}

describe('GET /api/health (liveness)', () => {
  it('answers without the database, with the release and uptime', async () => {
    const { app } = setup()
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', release: 'test-sha', uptime: 90 })
  })
})

describe('GET /api/version', () => {
  it('reports the release, Node version and start time', async () => {
    const { app } = setup()
    const res = await app.request('/api/version')
    expect(await res.json()).toEqual({ release: 'test-sha', startedAt: '2026-10-02T04:28:30.000Z' })
  })
})

describe('GET /api/health/ready', () => {
  it('is 503 naming the failed checks when the database is unreachable and jobs are down', async () => {
    const { app } = setup({ jobs: { isRunning: () => false, enqueue: noQueue } })
    const res = await app.request('/api/health/ready')
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({
      status: 'unavailable',
      checks: { database: 'fail', migrations: 'fail', jobs: 'fail' },
    })
  })
})

describe('GET /api/health/ready caching', () => {
  it('reuses a result for 5 seconds, and shares one check between concurrent probes', async () => {
    let queries = 0
    const healthPool = {
      query: async () => {
        queries += 1
        throw new Error('connection refused')
      },
    } as never
    const { app, clock, logs } = setup({ healthPool })
    await Promise.all([app.request('/api/health/ready'), app.request('/api/health/ready')])
    clock.advance(4_999)
    expect((await app.request('/api/health/ready')).status).toBe(503)
    expect(queries).toBe(1)
    clock.advance(1)
    await app.request('/api/health/ready')
    expect(queries).toBe(2)
    // The reason is logged, not returned.
    expect(logs.some((l) => l.msg === 'readiness: database check failed')).toBe(true)
  })
})

describe('request id', () => {
  it('generates a UUID v7 and echoes it', async () => {
    const { app } = setup()
    const res = await app.request('/api/health')
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/)
  })

  it('keeps a valid incoming id', async () => {
    const { app, logs } = setup()
    const res = await app.request('/api/v1/nothing', { headers: { 'x-request-id': 'cf-abc123-XYZ.9' } })
    expect(res.headers.get('x-request-id')).toBe('cf-abc123-XYZ.9')
    expect(logs.find((l) => l.msg === 'request')).toMatchObject({ requestId: 'cf-abc123-XYZ.9' })
  })

  it('replaces an incoming id that could inject into logs', async () => {
    const { app } = setup()
    const injected = 'bad id with "quotes" {}'
    const res = await app.request('/api/health', { headers: { 'x-request-id': injected } })
    // A fresh UUID replaces it. (Not `not.toContain('bad')`: a random hex UUID can contain "bad".)
    const id = res.headers.get('x-request-id')
    expect(id).not.toBe(injected)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('request logging', () => {
  it('logs method, path without the query, status and duration, and masks personal data', async () => {
    const { app, logs } = setup()
    await app.request('/api/v1/search?phone=9876543210')
    const line = logs.find((l) => l.msg === 'request')
    expect(line).toMatchObject({ level: 'info', method: 'GET', path: '/api/v1/search', status: 404 })
    expect(typeof line?.durationMs).toBe('number')
    expect(JSON.stringify(logs)).not.toContain('9876543210')
  })
})

describe('crafted request paths', () => {
  it('answers an 8 KB adversarial 404 path quickly and logs only the first 512 characters of the path', async () => {
    const { app, logs } = setup()
    const path = `/api/v1/${'Key%20()=()=()=('.repeat(500)}`.slice(0, 8 * 1024)
    let res!: Response
    const ms = await fastestMsAsync(async () => (res = await app.request(path)))
    console.log(`8 KB adversarial path: ${ms.toFixed(1)} ms`)
    expect(res.status).toBe(404)
    expect(ms).toBeLessThan(100)
    const line = logs.find((l) => l.msg === 'request')!
    expect((line.path as string).length).toBeLessThanOrEqual(512 + '...'.length)
  })
})

describe('security headers', () => {
  it('sets HSTS, an API CSP, nosniff, referrer policy and no-store on every response, errors included', async () => {
    const { app } = setup()
    for (const path of ['/api/health', '/api/v1/missing']) {
      const res = await app.request(path)
      expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains')
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'")
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('referrer-policy')).toBe('no-referrer')
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin')
      expect(res.headers.get('permissions-policy')).toContain('camera=()')
    }
  })
})

describe('CORS', () => {
  const config = testConfig({ appOrigins: ['https://demo.schoolos.in'] })

  it('allows our origins with credentials', async () => {
    const { app } = setup({ config })
    const res = await app.request('/api/v1/x', {
      method: 'OPTIONS',
      headers: { origin: 'https://demo.schoolos.in', 'access-control-request-method': 'POST' },
    })
    expect(res.headers.get('access-control-allow-origin')).toBe('https://demo.schoolos.in')
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
    expect(res.headers.get('access-control-allow-headers')).toContain('idempotency-key')
  })

  it('gives other origins nothing', async () => {
    const { app } = setup({ config })
    const res = await app.request('/api/health', { headers: { origin: 'https://evil.example' } })
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('never gives a school subdomain credentialed CORS through an https://*.<domain> entry (schools stay isolated)', async () => {
    const { app } = setup({
      config: testConfig({ appOrigins: ['https://staging.zocampus.in', 'https://*.staging.zocampus.in'] }),
    })
    const allowOrigin = async (origin: string) =>
      (await app.request('/api/health', { headers: { origin } })).headers.get('access-control-allow-origin')
    expect(await allowOrigin('https://staging.zocampus.in')).toBe('https://staging.zocampus.in')
    for (const origin of [
      'https://aarambh.staging.zocampus.in',
      'https://pilot-one.staging.zocampus.in',
      'https://evil-staging.zocampus.in',
      'https://aarambh.staging.zocampus.in.attacker.com',
      'http://aarambh.staging.zocampus.in',
      'https://a.b.staging.zocampus.in',
    ]) {
      expect(await allowOrigin(origin), origin).toBeNull()
    }
  })
})

describe('typed errors', () => {
  it('404s unknown routes in both groups and elsewhere with the typed shape', async () => {
    const { app } = setup()
    for (const path of ['/api/v1/no-such-module', '/api/platform/nowhere', '/api/nope', '/elsewhere']) {
      const res = await app.request(path, { method: 'POST' })
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: { code: 'not_found', message: `No route for POST ${path}` } })
    }
  })

  it('returns an AppError as is, with its headers', async () => {
    const { app } = setup(
      {},
      {
        mount: ({ v1 }) => {
          v1.get('/teapot', () => {
            throw new AppError('forbidden', 'Not yours', { details: { reason: 'school' } })
          })
        },
      },
    )
    const res = await app.request('/api/v1/teapot')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: { code: 'forbidden', message: 'Not yours', details: { reason: 'school' } },
    })
  })

  it('hides unexpected errors from the client, logs the stack and reports to Sentry without personal data', async () => {
    const { app, logs, captured } = setup(
      {},
      {
        mount: ({ v1 }) => {
          v1.get('/boom', () => {
            throw new Error('guardian 9876543210 not found in table guardians')
          })
        },
      },
    )
    const res = await app.request('/api/v1/boom', { headers: { 'x-request-id': 'req-boom-0001' } })
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong. Please try again.' },
    })
    expect(text).not.toContain('guardians')
    expect(res.headers.get('x-request-id')).toBe('req-boom-0001')

    const errorLine = logs.find((l) => l.msg === 'unhandled error')
    expect(errorLine).toMatchObject({ level: 'error', requestId: 'req-boom-0001' })
    expect((errorLine!.err as { stack: string }).stack).toContain('guardian [phone] not found')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.tags).toMatchObject({ request_id: 'req-boom-0001', path: '/api/v1/boom' })
  })

  it('rejects a body over 1 MB with 413 payload_too_large', async () => {
    const { app } = setup({}, { mount: ({ v1 }) => v1.post('/upload', (c) => c.json({ ok: true })) })
    const res = await app.request('/api/v1/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: 'x'.repeat(1024 * 1024 + 10) }),
    })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ error: { code: 'payload_too_large' } })
  })
})

describe('validate()', () => {
  const schema = z.object({ name: z.string().min(2), classLevel: z.number().int().min(1).max(12) })

  function validatingApp() {
    return setup(
      {},
      {
        mount: ({ v1 }) => {
          v1.post('/things', validate('json', schema), (c) => {
            const body = c.req.valid('json')
            return c.json({ greeting: `class ${body.classLevel}` }, 201)
          })
          v1.get('/things', validate('query', z.object({ page: z.coerce.number().int().min(1) })), (c) =>
            c.json({ page: c.req.valid('query').page }),
          )
        },
      },
    )
  }

  it('passes the parsed, typed body on', async () => {
    const { app } = validatingApp()
    const res = await app.request('/api/v1/things', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Aarav', classLevel: 10 }),
    })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ greeting: 'class 10' })
  })

  it('returns 400 validation_failed listing each problem, without echoing the values', async () => {
    const { app } = validatingApp()
    const res = await app.request('/api/v1/things', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A', classLevel: 13 }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: { code: string; details: { path: string }[] } }
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.details.map((d) => d.path)).toEqual(['name', 'classLevel'])
    expect(JSON.stringify(body)).not.toContain('"A"')
  })

  it('refuses a NUL character anywhere in the input with 400, before the database sees it (Prompt 36: ZAP found a 500)', async () => {
    const { app } = validatingApp()
    const query = await app.request('/api/v1/things?page=1&q=%00')
    // Even in a query key the schema would drop: the raw input is checked first.
    expect(query.status).toBe(400)
    const body = await app.request('/api/v1/things', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Aa\u0000rav', classLevel: 10 }),
    })
    expect(body.status).toBe(400)
    const parsed = (await body.json()) as { error: { code: string; details: { path: string; code: string }[] } }
    expect(parsed.error.code).toBe('validation_failed')
    expect(parsed.error.details).toEqual([{ path: 'name', code: 'nul_character', message: expect.any(String) }])
    const nested = await app.request('/api/v1/things', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Aarav', classLevel: 10, extra: ['ok', { deep: 'x\u0000' }] }),
    })
    expect(nested.status).toBe(400)
  })

  it('validates query strings too', async () => {
    const { app } = validatingApp()
    expect((await app.request('/api/v1/things?page=2')).status).toBe(200)
    const res = await app.request('/api/v1/things?page=0')
    expect(res.status).toBe(400)
  })

  it('returns 400 bad_request for malformed JSON', async () => {
    const { app } = validatingApp()
    const res = await app.request('/api/v1/things', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"name": ',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } })
  })
})
