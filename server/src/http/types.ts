// Types shared by the app, its middleware and (later) the route modules.
import type { HttpBindings } from '@hono/node-server'
import type { Pool } from 'pg'
import type { Config } from '../config'
import type { Database } from '../db/pool'
import type { Migration } from '../db/migrator'
import type { PlatformDatabase } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import type { ErrorReporter } from '../lib/sentry'
import type { ClaimRef, IdempotencyStore } from './idempotency'
import type { RateLimitStore } from './rate-limit'

/** Everything the app needs from outside, injected so tests can fix the clock and swap the database or stores. */
export interface AppDeps {
  config: Config
  clock: Clock
  log: Logger
  /** When the process started (for /api/health uptime and /api/version). */
  startedAt: Date
  /** app_user. School data only through withSchool(db, schoolId, ...). */
  pool: Pool
  /** One connection with short timeouts, for /api/health/ready only. */
  healthPool: Pool
  db: Database
  /** platform_app, for /api/platform/* (withPlatform). Unset when PLATFORM_DATABASE_URL isn't configured. */
  platformDb?: PlatformDatabase
  stores: {
    idempotency: IdempotencyStore
    rateLimit: RateLimitStore
  }
  jobs: { isRunning(): boolean }
  /** The migrations this build ships with; /api/health/ready checks they are all applied. */
  migrations: Migration[]
  reporter: ErrorReporter
}

export interface AppVariables {
  deps: AppDeps
  requestId: string
  /** A child logger carrying requestId (and, after sign-in, schoolId and userId). */
  log: Logger
  /** Set by the sign-in middleware (Prompt 5). */
  userId?: string
  schoolId?: string
  /** Set by idempotent() for completeIdempotentIn(). */
  idempotencyClaim?: ClaimRef
}

export interface AppEnv {
  // Present when served by @hono/node-server; absent in tests that call app.request() directly.
  Bindings: Partial<HttpBindings>
  Variables: AppVariables
}
