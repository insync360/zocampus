// A forced error goes through the real Sentry SDK to a recording transport: the event arrives, tagged with the
// request id, with no personal data, request body, cookies or auth headers in it.
import * as Sentry from '@sentry/node'
import { afterAll, describe, expect, it } from 'vitest'
import { createErrorReporter } from '../lib/sentry'
import { buildTestApp } from './helpers'

const envelopes: string[] = []
const reporter = createErrorReporter({
  dsn: 'https://public@o0.ingest.sentry.io/0',
  release: 'test-sha',
  environment: 'test',
  transport: (options) =>
    Sentry.createTransport(options, async (request) => {
      envelopes.push(typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body))
      return { statusCode: 200 }
    }),
})

const built = buildTestApp(
  { reporter },
  {
    mount: ({ v1 }) => {
      v1.post('/explode', async (c) => {
        const body = await c.req.json()
        throw new Error(`could not save guardian ${body.phone} (${body.email})`)
      })
      v1.post('/query-fails', async () => {
        const { DrizzleQueryError } = await import('drizzle-orm/errors')
        const cause = Object.assign(new Error('duplicate key'), { detail: 'Key (full_name)=(Ravi Kumar) exists.' })
        throw new DrizzleQueryError('insert into "students" ("full_name") values ($1)', ['Ravi Kumar'], cause)
      })
    },
  },
)

afterAll(async () => {
  await reporter.close(2_000)
  await built.close()
})

describe('Sentry', () => {
  it('receives a scrubbed event for an unexpected error', async () => {
    const res = await built.app.request('/api/v1/explode?phone=9876543210', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'session=secret-session',
        authorization: 'Bearer secret-token',
        'x-request-id': 'req-sentry-001',
      },
      body: JSON.stringify({ phone: '9876543210', email: 'kavita@example.com', guardianName: 'Kavita Sharma' }),
    })
    expect(res.status).toBe(500)
    await Sentry.flush(2_000)

    expect(envelopes.length).toBeGreaterThan(0)
    const items = envelopes.flatMap((envelope) =>
      envelope
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    )
    const event = items.find((item) => Array.isArray((item.exception as { values?: unknown })?.values)) as
      { exception: { values: { value: string }[] }; tags: Record<string, string>; release: string } | undefined
    expect(event).toBeDefined()
    expect(event!.exception.values[0]!.value).toBe('could not save guardian [phone] ([email])')
    expect(event!.tags).toMatchObject({ request_id: 'req-sentry-001', path: '/api/v1/explode' })
    expect(event!.release).toBe('test-sha')

    const everything = envelopes.join('\n')
    for (const secret of ['9876543210', 'kavita@example.com', 'Kavita', 'secret-session', 'secret-token']) {
      expect(everything).not.toContain(secret)
    }
  })

  it("drops a failed query's parameters and the database error's detail", async () => {
    envelopes.length = 0
    const res = await built.app.request('/api/v1/query-fails', { method: 'POST' })
    expect(res.status).toBe(500)
    await Sentry.flush(2_000)
    // Leave out the source-context lines Sentry quotes from this very file (they contain the test's literal values).
    const data = envelopes
      .join('\n')
      .replace(/"(pre_context|post_context)":\[[^\]]*\]/g, '')
      .replace(/"context_line":"(?:[^"\\]|\\.)*"/g, '')
    expect(data).toContain('Failed query: insert into')
    expect(data).toContain('params: [redacted]')
    expect(data).not.toContain('Ravi')
  })
})
