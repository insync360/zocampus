import { describe, expect, it } from 'vitest'
import { scrubEvent } from '../lib/sentry'

describe('scrubEvent (Sentry beforeSend)', () => {
  it('drops request bodies, cookies, query strings and every header but the user agent and request id', () => {
    const event = scrubEvent({
      request: {
        method: 'POST',
        url: 'https://demo.schoolos.in/api/v1/students?phone=9876543210',
        data: { name: 'Aarav', phone: '9876543210' },
        cookies: { session: 'abc' },
        query_string: 'phone=9876543210',
        headers: {
          Authorization: 'Bearer secret',
          Cookie: 'session=abc',
          'User-Agent': 'Mozilla/5.0',
          'X-Request-Id': 'req-1',
          'X-Forwarded-For': '1.2.3.4',
        },
      },
    })
    expect(event.request).toEqual({
      method: 'POST',
      url: 'https://demo.schoolos.in/api/v1/students',
      headers: { 'User-Agent': 'Mozilla/5.0', 'X-Request-Id': 'req-1' },
    })
  })

  it('keeps only the user id', () => {
    const event = scrubEvent({ user: { id: 'u1', email: 'a@b.in', username: 'rakesh', ip_address: '1.2.3.4' } })
    expect(event.user).toEqual({ id: 'u1' })
  })

  it('masks personal data in the message, exceptions, breadcrumbs, extra and tags', () => {
    const event = scrubEvent({
      message: 'failed for 9876543210',
      exception: {
        values: [
          {
            type: 'Error',
            value: 'no guardian with email p@q.in',
            stacktrace: {
              frames: [{ filename: '/opt/school-os/current/dist/index.js', function: 'handler', lineno: 1 }],
            },
          },
        ],
      },
      breadcrumbs: [{ message: 'sms to +91 98765 43210', data: { guardianName: 'Rakesh' } }],
      extra: { phone: '9876543210', count: 2 },
      tags: { request_id: 'r1', note: 'x@y.com' },
      sdk: { name: 'sentry.javascript.node', version: '11.4.0' },
      contexts: { runtime: { name: 'node', version: 'v22' }, custom: { mobile: '9876543210' } },
      server_name: 'ip-10-0-1-5',
    })
    const text = JSON.stringify(event)
    expect(text).not.toMatch(/9876543210|98765 43210|p@q\.in|x@y\.com|Rakesh/)
    expect(event.exception?.values?.[0]?.value).toBe('no guardian with email [email]')
    expect(event.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename).toBe('/opt/school-os/current/dist/index.js')
    expect(event.extra).toEqual({ phone: '[redacted]', count: 2 })
    expect(event.tags).toEqual({ request_id: 'r1', note: '[email]' })
    // Sentry's own metadata survives.
    expect(event.sdk).toEqual({ name: 'sentry.javascript.node', version: '11.4.0' })
    expect(event.contexts?.runtime).toEqual({ name: 'node', version: 'v22' })
    expect(event.server_name).toBe('ip-10-0-1-5')
  })
})
