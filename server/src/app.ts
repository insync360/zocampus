// The Hono app. createApp takes every dependency (clock, database, stores, logger, error reporter) so tests can
// build it with a fixed clock and in-memory stores, or against the test database.
//
//   /api/health, /api/health/ready, /api/version   health and version (routes/health.ts)
//   /api/v1/*                                       school API (Prompt 4 onwards)
//   /api/platform/*                                 platform console API (Prompt 7 onwards)
//
// Unknown routes get a typed 404. Route modules opt in to idempotent(), rateLimit() and validate() per route.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { AppError } from './lib/errors'
import { corsForOrigins, handleError, notFound, requestContext, requestLog, securityHeaders } from './http/middleware'
import type { AppDeps, AppEnv } from './http/types'
import { healthRoutes } from './routes/health'

export type App = Hono<AppEnv>

/** The largest request body accepted (imports upload files to S3 directly, not through the API). */
export const MAX_BODY_BYTES = 1024 * 1024

export interface CreateAppOptions {
  /** Adds routes before the 404 fallback; integration tests use it to mount test-only routes. */
  mount?: (groups: { app: App; v1: App; platform: App }) => void
}

export function createApp(deps: AppDeps, options: CreateAppOptions = {}): App {
  const app = new Hono<AppEnv>()

  app.use('*', requestContext(deps))
  app.use('*', requestLog())
  app.use('*', securityHeaders())
  app.use('/api/*', corsForOrigins(deps.config.appOrigins))
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new AppError('payload_too_large', 'The request body is too large.')
      },
    }),
  )

  app.route('/api', healthRoutes())

  const v1 = new Hono<AppEnv>()
  const platform = new Hono<AppEnv>()
  options.mount?.({ app, v1, platform })
  app.route('/api/v1', v1)
  app.route('/api/platform', platform)

  app.notFound(notFound)
  app.onError(handleError)
  return app
}
