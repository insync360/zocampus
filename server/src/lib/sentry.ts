// Error reporting to Sentry (free tier), on only when SENTRY_DSN is set. Every event is scrubbed before it leaves the
// process: no request bodies, cookies, query strings or auth headers, only the user's id, and the same masking as
// the logs over everything else.
//
// @sentry/node is loaded with a dynamic import only when a DSN is set, so a server without Sentry never loads it.
import type { Breadcrumb, Event, NodeOptions } from '@sentry/node'
import { redact } from './redact'

const KEEP_HEADERS = new Set(['user-agent', 'x-request-id'])
// Sentry's own context blocks that describe the machine, not a person; left as they are.
const SAFE_CONTEXTS = new Set(['os', 'runtime', 'app', 'device', 'culture', 'cloud_resource', 'trace'])

export function scrubEvent<E extends Event>(event: E): E {
  const { sdk, contexts, request, user, ...rest } = event
  const out = redact(rest) as E

  if (sdk) out.sdk = sdk
  if (contexts) {
    out.contexts = Object.fromEntries(
      Object.entries(contexts).map(([key, value]) => [key, SAFE_CONTEXTS.has(key) ? value : redact(value)]),
    ) as E['contexts']
  }
  if (request) {
    const headers = Object.fromEntries(
      Object.entries(request.headers ?? {}).filter(([name]) => KEEP_HEADERS.has(name.toLowerCase())),
    )
    out.request = {
      ...(request.method ? { method: request.method } : {}),
      ...(request.url ? { url: request.url.split('?')[0] } : {}),
      ...(Object.keys(headers).length ? { headers: redact(headers) as Record<string, string> } : {}),
    }
  }
  if (user?.id !== undefined) out.user = { id: user.id }
  return out
}

export interface ErrorReporter {
  /** Report an unexpected error, tagged with the request id and the like. */
  capture(error: unknown, tags?: Record<string, string | undefined>): void
  /** Send what is queued. */
  flush(timeoutMs: number): Promise<void>
  /** Send what is queued and stop (shutdown). */
  close(timeoutMs: number): Promise<void>
}

export const noopReporter: ErrorReporter = {
  capture: () => {},
  flush: async () => {},
  close: async () => {},
}

export interface SentryOptions {
  dsn: string | undefined
  release: string
  environment: string
  /** Tests pass a transport that records envelopes instead of sending them. */
  transport?: NodeOptions['transport']
}

export async function createErrorReporter({
  dsn,
  release,
  environment,
  transport,
}: SentryOptions): Promise<ErrorReporter> {
  if (!dsn) return noopReporter
  const Sentry = await import('@sentry/node')
  Sentry.init({
    dsn,
    release,
    environment,
    // Collect as little as possible in the first place; scrubEvent below is the backstop.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ['user-agent', 'x-request-id'] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      genAI: { inputs: false, outputs: false },
    },
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (breadcrumb) => redact(breadcrumb) as Breadcrumb,
    ...(transport ? { transport } : {}),
  })
  return {
    capture(error, tags = {}) {
      Sentry.withScope((scope) => {
        for (const [key, value] of Object.entries(tags)) if (value !== undefined) scope.setTag(key, value)
        Sentry.captureException(error)
      })
    },
    async flush(timeoutMs) {
      await Sentry.flush(timeoutMs)
    },
    async close(timeoutMs) {
      await Sentry.close(timeoutMs)
    },
  }
}
