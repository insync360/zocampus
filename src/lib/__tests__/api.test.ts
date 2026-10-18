// The app's API client, with fetch mocked (runs under Vitest's node environment; no DOM needed).
import { describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  createApiClient,
  readCsrfCookie,
  selectedYear,
  setApiErrorListener,
  setSelectedYear,
} from '../api'

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function setup(response: Response | (() => Response | Promise<Response>)) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    typeof response === 'function' ? response() : response,
  )
  const keys: string[] = []
  const api = createApiClient({
    fetch: fetchMock as unknown as typeof fetch,
    newKey: () => {
      const key = `00000000-0000-4000-8000-00000000000${keys.length}`
      keys.push(key)
      return key
    },
  })
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i]!
    return { url: String(url), init: init!, headers: new Headers(init!.headers) }
  }
  return { api, fetchMock, call, keys }
}

describe('api client', () => {
  it('GETs under /api with cookies included and query parameters encoded', async () => {
    const { api, call } = setup(json(200, { items: [] }))
    const data = await api.get<{ items: unknown[] }>('/v1/students', { query: { section: '10-A', page: 2, q: undefined } })
    expect(data).toEqual({ items: [] })
    const { url, init, headers } = call()
    expect(url).toBe('/api/v1/students?section=10-A&page=2')
    expect(init.method).toBe('GET')
    expect(init.credentials).toBe('include')
    expect(headers.get('accept')).toBe('application/json')
    expect(headers.has('idempotency-key')).toBe(false)
  })

  it('sends JSON bodies with an automatic Idempotency-Key on writes', async () => {
    const { api, call } = setup(json(201, { id: 'p1' }))
    await api.post('/v1/payments', { amount: 100 })
    const { init, headers } = call()
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"amount":100}')
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('idempotency-key')).toBe('00000000-0000-4000-8000-000000000000')
  })

  it('uses a new key per call, but reuses one passed in (a retry of the same write)', async () => {
    const { api, call, fetchMock } = setup(() => json(200, {}))
    await api.put('/v1/a', {})
    await api.patch('/v1/a', {})
    await api.delete('/v1/a')
    await api.post('/v1/a', {}, { idempotencyKey: 'retry-key-1' })
    await api.post('/v1/a', {}, { idempotencyKey: 'retry-key-1' })
    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect([0, 1, 2, 3, 4].map((i) => call(i).headers.get('idempotency-key'))).toEqual([
      '00000000-0000-4000-8000-000000000000',
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      'retry-key-1',
      'retry-key-1',
    ])
  })

  it('returns undefined for 204', async () => {
    const { api } = setup(new Response(null, { status: 204 }))
    expect(await api.delete('/v1/a')).toBeUndefined()
  })

  it('turns the typed error shape into an ApiError with code, status, details and request id', async () => {
    const { api } = setup(
      json(
        400,
        { error: { code: 'validation_failed', message: 'Some fields are missing', details: [{ path: 'name' }] } },
        { 'x-request-id': 'req-42' },
      ),
    )
    const error = await api.post('/v1/students', {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      code: 'validation_failed',
      status: 400,
      message: 'Some fields are missing',
      details: [{ path: 'name' }],
      requestId: 'req-42',
    })
  })

  it('reads Retry-After on a 429', async () => {
    const { api } = setup(json(429, { error: { code: 'rate_limited', message: 'Slow down' } }, { 'retry-after': '30' }))
    const error = (await api.get('/v1/a').catch((e: unknown) => e)) as ApiError
    expect(error.code).toBe('rate_limited')
    expect(error.retryAfterSeconds).toBe(30)
  })

  it('copes with a non-JSON error (a proxy page)', async () => {
    const { api } = setup(new Response('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }))
    const error = (await api.get('/v1/a').catch((e: unknown) => e)) as ApiError
    expect(error).toMatchObject({ code: 'http_error', status: 502 })
  })

  it('reports a network failure as code network_error, status 0', async () => {
    const { api } = setup(() => {
      throw new TypeError('Failed to fetch')
    })
    const error = (await api.get('/v1/a').catch((e: unknown) => e)) as ApiError
    expect(error).toMatchObject({ code: 'network_error', status: 0 })
  })

  it('replaces a caller-supplied Idempotency-Key header instead of sending two', async () => {
    const { api, call } = setup(json(200, {}))
    await api.post('/v1/a', {}, { headers: { 'Idempotency-Key': 'from-caller' } })
    expect(call().headers.get('idempotency-key')).toBe('from-caller')
  })

  it('reads a 200 with an empty body as undefined, and a non-JSON 200 as an http_error', async () => {
    expect(await setup(new Response('', { status: 200 })).api.post('/v1/a', {})).toBeUndefined()
    const html = setup(new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect(await html.api.get('/v1/a').catch((e: unknown) => e)).toMatchObject({ code: 'http_error', status: 200 })
  })

  it('reports a cancellation or timeout as its own code (not a network error), with the Idempotency-Key', async () => {
    const aborted = setup(() => {
      throw new DOMException('aborted', 'AbortError')
    })
    const abortError = await aborted.api.post('/v1/a', {}).catch((e: unknown) => e)
    expect(abortError).toBeInstanceOf(ApiError)
    expect(abortError).toMatchObject({ code: 'aborted', status: 0, idempotencyKey: aborted.keys[0] })
    const timedOut = setup(() => {
      throw new DOMException('timed out', 'TimeoutError')
    })
    const timeoutError = await timedOut.api.post('/v1/a', {}, { idempotencyKey: 'k-9' }).catch((e: unknown) => e)
    expect(timeoutError).toMatchObject({ code: 'timeout', status: 0, idempotencyKey: 'k-9' })
    expect(await timedOut.api.get('/v1/a').catch((e: unknown) => e)).toMatchObject({ code: 'timeout', idempotencyKey: null })
  })

  it('puts the Idempotency-Key on the error, so a retry can reuse it', async () => {
    const failing = setup(json(503, { error: { code: 'service_unavailable', message: 'Down' } }))
    const error = (await failing.api.post('/v1/a', {}).catch((e: unknown) => e)) as ApiError
    expect(error.idempotencyKey).toBe(failing.keys[0])
    const offline = setup(() => {
      throw new TypeError('Failed to fetch')
    })
    const offlineError = (await offline.api.post('/v1/a', {}, { idempotencyKey: 'k-1' }).catch((e: unknown) => e)) as ApiError
    expect(offlineError).toMatchObject({ code: 'network_error', idempotencyKey: 'k-1' })
    // A 502 page from the load balancer (not our JSON) is exactly when the client must retry with the same key.
    const gateway = setup(new Response('<html>502 Bad Gateway</html>', { status: 502 }))
    const gatewayError = (await gateway.api.post('/v1/a', {}).catch((e: unknown) => e)) as ApiError
    expect(gatewayError).toMatchObject({ code: 'http_error', status: 502, idempotencyKey: gateway.keys[0] })
    const read = setup(json(404, { error: { code: 'not_found', message: 'x' } }))
    expect(((await read.api.get('/v1/a').catch((e: unknown) => e)) as ApiError).idempotencyKey).toBeNull()
  })

  it('passes an abort signal through', async () => {
    const { api, call } = setup(json(200, {}))
    const controller = new AbortController()
    await api.get('/v1/a', { signal: controller.signal })
    expect(call().init.signal).toBe(controller.signal)
  })
})

describe('CSRF and the local school', () => {
  it('sends the CSRF cookie back as X-CSRF-Token on writes only, and X-School when a school is remembered', async () => {
    const fetchMock = vi.fn(async () => json(200, { ok: true }))
    const api = createApiClient({
      fetch: fetchMock as unknown as typeof fetch,
      csrfToken: () => 'tok-123',
      school: () => 'aarambh',
    })
    await api.get('/v1/me')
    await api.post('/v1/auth/sign-out')
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][]
    const get = new Headers(calls[0]![1].headers)
    const post = new Headers(calls[1]![1].headers)
    expect(get.get('x-csrf-token')).toBeNull()
    expect(get.get('x-school')).toBe('aarambh')
    expect(post.get('x-csrf-token')).toBe('tok-123')
    expect(post.get('x-school')).toBe('aarambh')
  })

  it('reads the CSRF cookie under either name', () => {
    expect(readCsrfCookie('a=1; sos_csrf=abc; b=2')).toBe('abc')
    expect(readCsrfCookie('__Host-sos_csrf=xyz')).toBe('xyz')
    expect(readCsrfCookie('sos_session=nope')).toBeNull()
    expect(readCsrfCookie(undefined)).toBeNull()
  })
})

describe('the academic year being looked at (Prompt 34)', () => {
  const calls = (fetchMock: ReturnType<typeof vi.fn>) =>
    (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => new Headers(init.headers))

  it('sends X-Academic-Year on every call while another year is selected, and nothing for the current year', async () => {
    const fetchMock = vi.fn(async () => json(200, { ok: true }))
    let year: string | null = null
    const api = createApiClient({ fetch: fetchMock as unknown as typeof fetch, year: () => year })
    await api.get('/v1/students')
    year = '2026-27'
    await api.get('/v1/students')
    await api.post('/v1/students', { firstName: 'A' })
    await api.postForFile('/v1/fees/exports', { kind: 'defaulters' })
    year = null
    await api.put('/v1/a', {})
    const sent = calls(fetchMock).map((h) => h.get('x-academic-year'))
    expect(sent).toEqual([null, '2026-27', '2026-27', '2026-27', null])
  })

  it('leaves the header off a call that is about the school, not one of its years', async () => {
    const fetchMock = vi.fn(async () => json(200, { ok: true }))
    const api = createApiClient({ fetch: fetchMock as unknown as typeof fetch, year: () => '2026-27' })
    await api.get('/v1/academic-years', { currentYear: true })
    await api.post('/v1/rollover/prepare', {}, { currentYear: true })
    // Even when a caller named the year itself.
    await api.get('/v1/me', { currentYear: true, headers: { 'X-Academic-Year': '2025-26' } })
    expect(calls(fetchMock).map((h) => h.get('x-academic-year'))).toEqual([null, null, null])
  })

  it("keeps a caller's own year over the selected one", async () => {
    const fetchMock = vi.fn(async () => json(200, { ok: true }))
    const api = createApiClient({ fetch: fetchMock as unknown as typeof fetch, year: () => '2026-27' })
    await api.get('/v1/students', { headers: { 'X-Academic-Year': '2025-26' } })
    expect(calls(fetchMock)[0]!.get('x-academic-year')).toBe('2025-26')
  })

  it('reads the selected year by default, and refuses a label that is not a year', async () => {
    const fetchMock = vi.fn(async () => json(200, { ok: true }))
    const api = createApiClient({ fetch: fetchMock as unknown as typeof fetch })
    try {
      setSelectedYear('2026-27')
      expect(selectedYear()).toBe('2026-27')
      await api.get('/v1/students')
      setSelectedYear('last year')
      expect(selectedYear()).toBeNull()
      await api.get('/v1/students')
      setSelectedYear(null)
      await api.get('/v1/students')
    } finally {
      setSelectedYear(null)
    }
    expect(calls(fetchMock).map((h) => h.get('x-academic-year'))).toEqual(['2026-27', null, null])
  })
})

describe('the app-wide error listener (Prompt 33: a support view that ended)', () => {
  it('hears every refusal with its typed code, still throws it to the caller, and survives its own failure', async () => {
    const heard: string[] = []
    setApiErrorListener((error) => {
      heard.push(error.code)
      throw new Error('a broken listener')
    })
    try {
      const ended = setup(json(401, { error: { code: 'support_ended', message: 'This support access has ended.' } }))
      await expect(ended.api.get('/v1/students')).rejects.toMatchObject({ code: 'support_ended', status: 401 })
      const refused = setup(json(403, { error: { code: 'support_read_only', message: 'Read-only.' } }))
      await expect(refused.api.post('/v1/students', {})).rejects.toBeInstanceOf(ApiError)
      const file = setup(json(403, { error: { code: 'support_read_only', message: 'Read-only.' } }))
      await expect(file.api.postForFile('/v1/fees/exports', {})).rejects.toMatchObject({ code: 'support_read_only' })
      const fine = setup(json(200, { ok: true }))
      await fine.api.get('/v1/me')
      expect(heard).toEqual(['support_ended', 'support_read_only', 'support_read_only'])
    } finally {
      setApiErrorListener(null)
    }
  })
})
