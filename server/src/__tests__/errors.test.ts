import { HTTPException } from 'hono/http-exception'
import { describe, expect, it } from 'vitest'
import { AppError, toErrorResponse } from '../lib/errors'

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
