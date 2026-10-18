import { HTTPException } from 'hono/http-exception'
import { describe, expect, it } from 'vitest'
import { AppError, DB_RETRY_AFTER_SECONDS, isDatabaseUnavailable, toErrorResponse } from '../lib/errors'

describe('toErrorResponse', () => {
  it('passes an AppError through with its code, status and details', () => {
    const out = toErrorResponse(new AppError('validation_failed', 'Bad input', { details: [{ path: 'a' }] }))
    expect(out).toEqual({
      status: 400,
      body: { error: { code: 'validation_failed', message: 'Bad input', details: [{ path: 'a' }] } },
      headers: {},
      internal: false,
    })
  })

  it('gives each code its HTTP status', () => {
    expect(new AppError('not_found', 'x').status).toBe(404)
    expect(new AppError('idempotency_key_reused', 'x').status).toBe(422)
    expect(new AppError('idempotency_in_progress', 'x').status).toBe(409)
    expect(new AppError('rate_limited', 'x').status).toBe(429)
    expect(new AppError('service_unavailable', 'x').status).toBe(503)
  })

  it('omits details when there are none', () => {
    expect(toErrorResponse(new AppError('not_found', 'Nope')).body).toEqual({
      error: { code: 'not_found', message: 'Nope' },
    })
  })

  it("maps Hono's HTTP exceptions onto typed codes", () => {
    expect(toErrorResponse(new HTTPException(413, { message: 'too big' }))).toMatchObject({
      status: 413,
      body: { error: { code: 'payload_too_large' } },
    })
    expect(toErrorResponse(new HTTPException(400, { message: 'Malformed JSON in request body' }))).toMatchObject({
      status: 400,
      body: { error: { code: 'bad_request', message: 'Malformed JSON in request body' } },
    })
  })

  it('turns anything else into a 500 with a generic message and no stack', () => {
    const error = new Error('connection to db at 10.0.0.5 failed: password authentication failed')
    const out = toErrorResponse(error)
    expect(out.status).toBe(500)
    expect(out.internal).toBe(true)
    expect(out.body).toEqual({ error: { code: 'internal_error', message: 'Something went wrong. Please try again.' } })
    expect(JSON.stringify(out.body)).not.toContain('10.0.0.5')
    expect(JSON.stringify(out.body)).not.toContain('at ')
  })

  it('treats thrown non-errors as internal', () => {
    expect(toErrorResponse('boom').status).toBe(500)
    expect(toErrorResponse(undefined).status).toBe(500)
  })
})

// Prompt 37: a database the API can't reach, or a pool with no free connection in time, is "try again shortly"
// (503 + Retry-After), not "something is broken" (500). Clients and the offline attendance queue retry a 503.
describe('toErrorResponse: database unavailable', () => {
  const unavailable = {
    status: 503,
    body: {
      error: { code: 'service_unavailable', message: 'The service is busy right now. Please try again in a moment.' },
    },
    headers: { 'retry-after': String(DB_RETRY_AFTER_SECONDS) },
    internal: true,
    unavailable: true,
  }

  it("answers 503 with Retry-After when the pool can't hand out a connection in time", () => {
    // node-postgres' pool: every connection busy for connectionTimeoutMillis, or a new one took that long to open.
    expect(toErrorResponse(new Error('timeout exceeded when trying to connect'))).toEqual(unavailable)
    expect(toErrorResponse(new Error('Connection terminated due to connection timeout'))).toEqual(unavailable)
    expect(toErrorResponse(new Error('Connection terminated unexpectedly'))).toEqual(unavailable)
  })

  it('finds the pool error under the wrapper the query layer adds', () => {
    const wrapped = new Error('Failed query: select 1', { cause: new Error('timeout exceeded when trying to connect') })
    expect(toErrorResponse(wrapped)).toEqual(unavailable)
  })

  it('answers 503 when the database refuses or drops the connection', () => {
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'EPIPE']) {
      expect(toErrorResponse(Object.assign(new Error('connect failed'), { code }))).toEqual(unavailable)
    }
    // out of (shared) memory, too_many_connections, admin_shutdown, crash_shutdown, cannot_connect_now, and the 08
    // connection class.
    for (const code of ['53200', '53300', '57P01', '57P02', '57P03', '08006', '08001', '08P01']) {
      expect(toErrorResponse(Object.assign(new Error('pg'), { code }))).toEqual(unavailable)
    }
  })

  it('never says why: no host, no pool detail', () => {
    const error = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' })
    expect(JSON.stringify(toErrorResponse(error).body)).not.toContain('10.0.0.5')
  })

  it('leaves every other database error a 500 (a bug is not an outage)', () => {
    // unique_violation, undefined_table, a statement timeout (query_canceled), a rejected sign-in.
    for (const code of ['23505', '42P01', '57014', '28P01', '40001']) {
      const out = toErrorResponse(Object.assign(new Error('pg'), { code }))
      expect(out.status).toBe(500)
      expect(out.unavailable).toBeUndefined()
    }
    expect(toErrorResponse(new Error('timeout exceeded while reticulating splines')).status).toBe(500)
  })

  it('keeps the payroll guard ahead of it', () => {
    expect(toErrorResponse(Object.assign(new Error('pg'), { code: 'PR002' })).status).toBe(409)
  })
})

describe('isDatabaseUnavailable', () => {
  it('reads the cause chain, to a depth', () => {
    const deep = new Error('a', { cause: new Error('b', { cause: Object.assign(new Error('c'), { code: '57P01' }) }) })
    expect(isDatabaseUnavailable(deep)).toBe(true)
    expect(isDatabaseUnavailable(new Error('plain'))).toBe(false)
    expect(isDatabaseUnavailable(null)).toBe(false)
    expect(isDatabaseUnavailable('timeout exceeded when trying to connect')).toBe(false)
  })

  it('survives a cause loop', () => {
    const a = new Error('a') as Error & { cause?: unknown }
    a.cause = a
    expect(isDatabaseUnavailable(a)).toBe(false)
  })
})
