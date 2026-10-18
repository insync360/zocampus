// The middleware every request goes through, in the order app.ts installs them.
import type { Context, MiddlewareHandler } from 'hono'
import { cors } from 'hono/cors'
import { AppError, toErrorResponse } from '../lib/errors'
import { isWildcardOrigin } from './origins'
import { uuidv7 } from '../lib/uuid'
import type { AppDeps, AppEnv } from './types'

// An incoming X-Request-Id is kept (so a trace can span the client, CloudFront and us) only if it is a plain token;
// anything else could inject into logs, so it is replaced.
const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/

/** Puts the deps on the context, assigns the request id, echoes it back and creates the request's logger. */
export function requestContext(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incoming = c.req.header('x-request-id')
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : uuidv7(deps.clock.now().getTime())
    c.set('deps', deps)
    c.set('requestId', requestId)
    c.set('log', deps.log.child({ requestId }))
    await next()
    c.header('x-request-id', requestId)
  }
}

/** One log line per request: method, path (never the query string, which can hold personal data), status, time. */
export function requestLog(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const started = performance.now()
    // The request's own logger: sign-in re-binds c.var.log with school_id and user_id, which this line adds itself.
    const log = c.var.log
    await next()
    const status = c.res.status
    const line = {
      method: c.req.method,
      path: loggedPath(c),
      status,
      durationMs: Math.round((performance.now() - started) * 10) / 10,
      // snake_case, as CLAUDE.md names them for log queries.
      school_id: c.var.schoolId,
      user_id: c.var.userId,
    }
    // The load balancer polls /api/health every 15 s per server; keep that out of the normal log level.
    // (A 503 from /api/health/ready while staging's database sleeps is expected, not an error.)
    const level = c.req.path.startsWith('/api/health') ? 'debug' : status >= 500 ? 'error' : 'info'
    log[level](line, 'request')
  }
}

/** Headers for an API that serves JSON only and is never framed. */
export function securityHeaders(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next()
    c.header('strict-transport-security', 'max-age=31536000; includeSubDomains')
    c.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
    c.header('x-content-type-options', 'nosniff')
    c.header('referrer-policy', 'no-referrer')
    c.header('x-frame-options', 'DENY')
    c.header('cross-origin-resource-policy', 'same-origin')
    c.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()')
    c.header('cross-origin-opener-policy', 'same-origin')
    // API responses are per user; nothing in between may cache them.
    if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store')
  }
}

/**
 * CORS for our own app origins only, with cookies: the EXACT APP_ORIGINS entries. In production the app and API share an
 * origin anyway (the SPA calls /api on its own host). A https://*.<domain> entry (the school subdomains) is deliberately
 * not honoured here: every school's address is the same site, so its __Host- cookies would travel on a credentialed
 * fetch from another school's page, and CORS would then let that page read the answer. The wildcard counts only for the
 * CSRF Origin check (auth/middleware.ts), where the double-submit token still guards writes.
 */
export function corsForOrigins(origins: string[]): MiddlewareHandler<AppEnv> {
  const allowed = new Set(origins.filter((origin) => !isWildcardOrigin(origin)))
  return cors({
    origin: (origin) => (allowed.has(origin) ? origin : null),
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['content-type', 'idempotency-key', 'x-request-id', 'x-csrf-token', 'x-school'],
    exposeHeaders: ['x-request-id', 'retry-after', 'idempotent-replayed'],
    maxAge: 600,
  })
}

/** app.onError: typed JSON errors; unexpected ones are logged with the stack and reported, never shown. */
export function handleError(error: Error, c: Context<AppEnv>): Response {
  const mapped = toErrorResponse(error)
  if (mapped.internal) {
    const log = c.var.log ?? c.var.deps?.log
    // "database unavailable" (503 + Retry-After) is searchable on its own: the runbooks look for it.
    const message = mapped.unavailable ? 'database unavailable' : 'unhandled error'
    log?.error({ err: error, method: c.req.method, path: loggedPath(c) }, message)
    c.var.deps?.reporter.capture(error, { request_id: c.var.requestId, method: c.req.method, path: loggedPath(c) })
  }
  return c.json(mapped.body, mapped.status, mapped.headers)
}

/** app.notFound: the typed 404 for /api/v1/*, /api/platform/* and anything else. */
export function notFound(c: Context<AppEnv>): Response {
  return handleError(new AppError('not_found', `No route for ${c.req.method} ${c.req.path}`), c)
}

const MAX_LOGGED_PATH = 512

/** The request path for logs and Sentry tags, cut to 512 characters: a long crafted path costs nothing to log. */
function loggedPath(c: Context<AppEnv>): string {
  const path = c.req.path
  return path.length > MAX_LOGGED_PATH ? `${path.slice(0, MAX_LOGGED_PATH)}...` : path
}
