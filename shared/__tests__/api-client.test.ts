import { describe, expect, it } from 'vitest'
import { createApiCore, newIdempotencyKey, type AuthAdapter, type FetchLike, type ResponseLike } from '../api/client'
import { ApiError } from '../api/errors'

interface Sent {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  credentials?: 'include' | 'omit'
}

function reply(status: number, body: unknown, headers: Record<string, string> = {}): ResponseLike {
  const text = body === undefined ? '' : JSON.stringify(body)
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
  }
}

/** A fake fetch that answers from a queue and records every call. */
function fakeFetch(...answers: ResponseLike[]) {
  const sent: Sent[] = []
  const fetch: FetchLike = async (url, init) => {
    sent.push({ url, method: init.method, headers: init.headers, body: init.body, credentials: init.credentials })
    const next = answers[Math.min(sent.length - 1, answers.length - 1)]
    if (!next) throw new Error('no answer queued')
    return next
  }
  return { fetch, sent }
}

const plainAuth: AuthAdapter = { headers: () => ({}), credentials: 'omit' }

function core(fetch: FetchLike, auth: AuthAdapter = plainAuth) {
  let n = 0
  return createApiCore({ baseUrl: 'https://api.test', fetch, auth, newKey: () => `key-${++n}` })
}

describe('createApiCore', () => {
  it('adds Idempotency-Key on writes only', async () => {
    const { fetch, sent } = fakeFetch(reply(200, { ok: true }))
    const api = core(fetch)
    await api.get('/v1/a')
    await api.post('/v1/a', { x: 1 })
    await api.put('/v1/a', {})
    await api.patch('/v1/a', {})
    await api.delete('/v1/a')
    expect(sent.map((s) => s.headers['idempotency-key'])).toEqual([undefined, 'key-1', 'key-2', 'key-3', 'key-4'])
    expect(sent[1]!.body).toBe('{"x":1}')
    expect(sent[1]!.headers['content-type']).toBe('application/json')
    expect(sent[0]!.url).toBe('https://api.test/v1/a')
  })

  it('tells onUnauthorized the headers the refused request was sent with', async () => {
    const { fetch } = fakeFetch(reply(401, { error: { code: 'unauthorized', message: 'no' } }))
    const seen: Record<string, string>[] = []
    let token = 'old'
    const auth: AuthAdapter = {
      credentials: 'omit',
      headers: () => ({ authorization: `Bearer ${token}` }),
      onUnauthorized: async (refused) => {
        seen.push(refused.headers)
        token = 'new'
        return seen.length === 1
      },
    }
    await expect(core(fetch, auth).get('/v1/a')).rejects.toBeInstanceOf(ApiError)
    expect(seen.map((h) => h.authorization)).toEqual(['Bearer old'])
  })

  it('sends a JSON body with a DELETE when given one (the app unregistering its push device)', async () => {
    const { fetch, sent } = fakeFetch(reply(204, undefined))
    await core(fetch).delete('/v1/push/devices', { body: { fcmToken: 't' } })
    expect(sent[0]!.method).toBe('DELETE')
    expect(sent[0]!.body).toBe('{"fcmToken":"t"}')
    expect(sent[0]!.headers['content-type']).toBe('application/json')
    expect(sent[0]!.headers['idempotency-key']).toBe('key-1')
  })

  it('uses a caller-supplied key and puts query parameters in the URL', async () => {
    const { fetch, sent } = fakeFetch(reply(200, {}))
    await core(fetch).post('/v1/p', {}, { idempotencyKey: 'mine', query: { a: 1, b: undefined, c: "x y!'()~é&=" } })
    expect(sent[0]!.headers['idempotency-key']).toBe('mine')
    // The same encoding URLSearchParams gives (the web client's behaviour before the core moved to shared/).
    const expected = new URLSearchParams({ c: "x y!'()~é&=" }).toString().slice(2)
    expect(sent[0]!.url).toBe(`https://api.test/v1/p?a=1&c=${expected}`)
  })

  it('sends adapter headers, and the adapter credentials mode', async () => {
    const { fetch, sent } = fakeFetch(reply(200, {}))
    await core(fetch, { headers: () => ({ authorization: 'Bearer t' }), credentials: 'omit' }).get('/v1/a')
    expect(sent[0]!.headers['authorization']).toBe('Bearer t')
    expect(sent[0]!.credentials).toBe('omit')
  })

  it('lets a header set on the call win over the adapter', async () => {
    const { fetch, sent } = fakeFetch(reply(200, {}))
    await core(fetch, { headers: () => ({ 'x-school': 'from-adapter' }), credentials: 'include' }).get('/v1/a', {
      headers: { 'X-School': 'from-call' },
    })
    expect(sent[0]!.headers['x-school']).toBe('from-call')
  })

  it('passes the method to the adapter, and waits for an async adapter', async () => {
    const { fetch, sent } = fakeFetch(reply(200, {}))
    const methods: string[] = []
    const auth: AuthAdapter = {
      headers: async (method) => {
        methods.push(method)
        const none: Record<string, string> = {}
        return method === 'GET' ? none : { 'x-csrf-token': 'c' }
      },
      credentials: 'include',
    }
    const api = core(fetch, auth)
    await api.get('/v1/a')
    await api.post('/v1/a', {})
    expect(methods).toEqual(['GET', 'POST'])
    expect(sent[0]!.headers['x-csrf-token']).toBeUndefined()
    expect(sent[1]!.headers['x-csrf-token']).toBe('c')
  })

  it('sends X-Academic-Year unless the call is for the current year', async () => {
    const { fetch, sent } = fakeFetch(reply(200, {}))
    const api = createApiCore({ baseUrl: '', fetch, auth: plainAuth, year: () => '2025-26' })
    await api.get('/v1/a')
    await api.get('/v1/a', { currentYear: true })
    expect(sent[0]!.headers['x-academic-year']).toBe('2025-26')
    expect(sent[1]!.headers['x-academic-year']).toBeUndefined()
  })

  it('retries once after onUnauthorized returns true', async () => {
    const { fetch, sent } = fakeFetch(
      reply(401, { error: { code: 'unauthorized', message: 'No' } }),
      reply(200, { id: 7 }),
    )
    let token = 'old'
    const auth: AuthAdapter = {
      headers: () => ({ authorization: `Bearer ${token}` }),
      credentials: 'omit',
      onUnauthorized: async () => {
        token = 'new'
        return true
      },
    }
    const result = await core(fetch, auth).get<{ id: number }>('/v1/a')
    expect(result).toEqual({ id: 7 })
    expect(sent).toHaveLength(2)
    expect(sent[0]!.headers['authorization']).toBe('Bearer old')
    expect(sent[1]!.headers['authorization']).toBe('Bearer new')
  })

  it('does not retry when onUnauthorized returns false', async () => {
    const { fetch, sent } = fakeFetch(reply(401, { error: { code: 'unauthorized', message: 'No' } }))
    const auth: AuthAdapter = { ...plainAuth, onUnauthorized: async () => false }
    const error = await core(fetch, auth)
      .get('/v1/a')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(401)
    expect((error as ApiError).code).toBe('unauthorized')
    expect(sent).toHaveLength(1)
  })

  it('retries only once, and survives an adapter that throws', async () => {
    const unauthorized = reply(401, { error: { code: 'unauthorized', message: 'No' } })
    const twice = fakeFetch(unauthorized)
    await expect(
      core(twice.fetch, { ...plainAuth, onUnauthorized: async () => true }).get('/v1/a'),
    ).rejects.toMatchObject({ status: 401 })
    expect(twice.sent).toHaveLength(2)
    const thrown = fakeFetch(unauthorized)
    await expect(
      core(thrown.fetch, {
        ...plainAuth,
        onUnauthorized: async () => {
          throw new Error('storage failed')
        },
      }).get('/v1/a'),
    ).rejects.toMatchObject({ status: 401 })
    expect(thrown.sent).toHaveLength(1)
  })

  it('keeps the same idempotency key on the retry', async () => {
    const { fetch, sent } = fakeFetch(
      reply(401, { error: { code: 'unauthorized', message: 'No' } }),
      reply(201, { id: 1 }),
    )
    await core(fetch, { ...plainAuth, onUnauthorized: async () => true }).post('/v1/pay', { amount: 5 })
    expect(sent).toHaveLength(2)
    expect(sent[0]!.headers['idempotency-key']).toBe('key-1')
    expect(sent[1]!.headers['idempotency-key']).toBe('key-1')
    expect(sent[1]!.body).toBe('{"amount":5}')
  })

  it('throws typed ApiError with code and requestId', async () => {
    const { fetch } = fakeFetch(
      reply(
        409,
        { error: { code: 'refresh_reused', message: 'Sign in again', details: { why: 'reuse' } } },
        { 'x-request-id': 'req-9', 'retry-after': '12' },
      ),
    )
    const error = (await core(fetch)
      .post('/v1/a', {})
      .catch((e: unknown) => e)) as ApiError
    expect(error).toBeInstanceOf(ApiError)
    expect(error.code).toBe('refresh_reused')
    expect(error.status).toBe(409)
    expect(error.requestId).toBe('req-9')
    expect(error.retryAfterSeconds).toBe(12)
    expect(error.details).toEqual({ why: 'reuse' })
    expect(error.idempotencyKey).toBe('key-1')
  })

  it('falls back to http_error when the body is not the server envelope, and reports failures to onError', async () => {
    const { fetch } = fakeFetch(reply(502, undefined))
    const seen: ApiError[] = []
    const api = createApiCore({ baseUrl: '', fetch, auth: plainAuth, onError: (e) => void seen.push(e) })
    await expect(api.get('/v1/a')).rejects.toMatchObject({ code: 'http_error', status: 502 })
    expect(seen).toHaveLength(1)
  })

  it('turns a thrown fetch into network_error, and an abort into aborted', async () => {
    const down: FetchLike = async () => {
      throw new TypeError('Network request failed')
    }
    await expect(core(down).post('/v1/a', {})).rejects.toMatchObject({
      code: 'network_error',
      status: 0,
      idempotencyKey: 'key-1',
    })
    const aborted: FetchLike = async () => {
      throw Object.assign(new Error('x'), { name: 'AbortError' })
    }
    await expect(core(aborted).get('/v1/a')).rejects.toMatchObject({ code: 'aborted' })
  })

  it('returns undefined for an empty body and refuses a body that is not JSON', async () => {
    const empty = fakeFetch(reply(204, undefined))
    expect(await core(empty.fetch).delete('/v1/a')).toBeUndefined()
    const html: ResponseLike = {
      status: 200,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => '<html>',
    }
    await expect(core(fakeFetch(html).fetch).get('/v1/a')).rejects.toMatchObject({ code: 'http_error' })
  })
})

describe('query encoding', () => {
  it('does not throw on a lone surrogate and matches URLSearchParams (U+FFFD)', async () => {
    const { fetch, sent } = fakeFetch(reply(200, {}))
    const value = 'a\uD800b\uDC00c'
    await core(fetch).get('/v1/a', { query: { q: value } })
    expect(sent[0]!.url).toBe(`https://api.test/v1/a?${new URLSearchParams({ q: value }).toString()}`)
  })
})

describe('newIdempotencyKey', () => {
  it('makes distinct v4 UUIDs', () => {
    const a = newIdempotencyKey()
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(newIdempotencyKey()).not.toBe(a)
  })
})
