// The Sentry end-to-end scenario, run against the source (sentry-transport.test.ts) and against the production bundle
// of the same module (sentry-bundled.test.ts). A recording transport captures what would be sent.
import { afterAll, describe, expect, it } from 'vitest'
import type { createErrorReporter as CreateErrorReporter } from '../lib/sentry'
import { buildTestApp } from './helpers'

export function describeSentry(name: string, load: () => Promise<typeof CreateErrorReporter>) {
  describe(name, async () => {
    const envelopes: string[] = []
    const createErrorReporter = await load()
    const reporter = await createErrorReporter({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      release: 'test-sha',
      environment: 'test',
      transport: () => ({
        send: async (envelope) => {
          envelopes.push(JSON.stringify(envelope))
          return { statusCode: 200 }
        },
        flush: async () => true,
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
    // Sentry quotes source lines from this file (they contain the test's literal values); leave them out.
    const dataOnly = () =>
      envelopes
        .join('\n')
        .replace(/"(pre_context|post_context)":\[[^\]]*\]/g, '')
        .replace(/"context_line":"(?:[^"\\]|\\.)*"/g, '')

    afterAll(async () => {
      await reporter.close(2_000)
      await built.close()
    })

    it('receives a scrubbed event for an unexpected error', async () => {
      envelopes.length = 0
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
      await reporter.flush(2_000)
      const sent = envelopes.join('\n')
      expect(sent).toContain('could not save guardian [phone] ([email])')
      expect(sent).toContain('req-sentry-001')
      expect(sent).toContain('test-sha')
      for (const secret of ['9876543210', 'kavita@example.com', 'Kavita', 'secret-session', 'secret-token']) {
        expect(sent).not.toContain(secret)
      }
    })

    it("drops a failed query's parameters and the database error's detail", async () => {
      envelopes.length = 0
      expect((await built.app.request('/api/v1/query-fails', { method: 'POST' })).status).toBe(500)
      await reporter.flush(2_000)
      const data = dataOnly()
      expect(data).toContain('Failed query: insert into')
      expect(data).toContain('params: [redacted]')
      expect(data).not.toContain('Ravi')
    })
  })
}
