// The Hono app. createApp takes every dependency (clock, database, stores, logger, error reporter) so tests can
// build it with a fixed clock and in-memory stores, or against the test database.
//
//   /api/health, /api/health/ready, /api/version   health and version (routes/health.ts)
//   /api/v1/*                                       school API: sign-in (/auth/*, /me), settings/permissions, audit,
//                                                   and the modules
//   /api/platform/*                                 platform console API: the team's sign-in, later the console
//   /api/dev/*                                      development and tests only: the code outbox
//
// Unknown routes get a typed 404. Route modules opt in to idempotent(), rateLimit() and validate() per route.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { AppError } from './lib/errors'
import { corsForOrigins, handleError, notFound, requestContext, requestLog, securityHeaders } from './http/middleware'
import type { AppDeps, AppEnv } from './http/types'
import { authenticate, csrfProtection } from './auth/middleware'
import { authenticatePlatform } from './auth/platform'
import { auditRoutes } from './routes/audit'
import { schoolAuthRoutes, meRoutes } from './routes/auth'
import { devRoutes } from './routes/dev'
import { healthRoutes } from './routes/health'
import { peopleRoutes } from './routes/people'
import { platformAuthRoutes } from './routes/platform-auth'
import { settingsRoutes } from './routes/settings'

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

  // Sign-in (Prompt 5). CSRF checks run on every cookie-carrying write; authenticate() finds the session (it never
  // throws) before any route, so idempotent() and the routes see userId and schoolId.
  app.use('/api/v1/*', csrfProtection())
  app.use('/api/platform/*', csrfProtection())
  const v1 = new Hono<AppEnv>()
  const platform = new Hono<AppEnv>()
  v1.use('*', authenticate())
  platform.use('*', authenticatePlatform())
  v1.route('/auth', schoolAuthRoutes())
  v1.route('/', meRoutes())
  // Prompt 6: every route declares its permission (src/http/permission.ts; route-permissions.test.ts checks).
  v1.route('/', settingsRoutes())
  v1.route('/', auditRoutes())
  v1.route('/', peopleRoutes())
  platform.route('/', platformAuthRoutes())
  // Development and tests only (the outbox exists only outside production).
  if (deps.auth.outbox) app.route('/api/dev', devRoutes(deps.auth.outbox))
  options.mount?.({ app, v1, platform })
  app.route('/api/v1', v1)
  app.route('/api/platform', platform)

  app.notFound(notFound)
  app.onError(handleError)
  return app
}
