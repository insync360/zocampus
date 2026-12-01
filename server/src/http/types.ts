// Types shared by the app, its middleware and (later) the route modules.
import type { HttpBindings } from '@hono/node-server'
import type { Pool } from 'pg'
import type { CircularWriter } from '../ai/circular-writer'
import type { AuthDeps } from '../auth/deps'
import type { Messaging } from '../messaging'
import type { Payments } from '../payments'
import type { PlatformSessionRow } from '../auth/platform'
import type { SessionRow } from '../auth/sessions'
import type { Action, Principal } from '@shared/permissions'
import type { Config } from '../config'
import type { Database } from '../db/pool'
import type { Migration } from '../db/migrator'
import type { PlatformDatabase } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import type { ErrorReporter } from '../lib/sentry'
import type { FileStore } from '../storage/files'
import type { SchoolEnqueue } from '../jobs/enqueue'
import type { SupportContext } from '../support/context'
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
  /** The job queue: whether it runs (readiness), and putting a school job on a queue (src/jobs/enqueue.ts). */
  jobs: { isRunning(): boolean; enqueue: SchoolEnqueue }
  /** The migrations this build ships with; /api/health/ready checks they are all applied. */
  migrations: Migration[]
  reporter: ErrorReporter
  /** Sign-in: secrets, the password hasher, the code sender, the school lookup. */
  auth: AuthDeps
  /** Every outbound message goes through messaging.gateway (src/messaging; the UAT guard and the message log). */
  messaging: Messaging
  /** The payment gateway adapters this process may use (src/payments; Prompt 19). */
  payments: Payments
  /** Document files (src/storage): S3 in production, local files in development and tests. */
  files: FileStore
  /** The AI circular writer (src/ai); unset when no provider is wired. */
  circularWriter?: CircularWriter
}

export interface AppVariables {
  deps: AppDeps
  requestId: string
  /** A child logger carrying requestId (and, after sign-in, schoolId and userId). */
  log: Logger
  /** Set by authenticate() (src/auth/middleware.ts) for a live, fully signed-in school session. */
  userId?: string
  schoolId?: string
  session?: SessionRow
  /**
   * Set by authenticate() for a live support view (Prompt 33): a platform team member looking at one school,
   * read-only. Never set together with `session`, `userId` or `schoolId`: a support view is nobody at the school.
   */
  support?: SupportContext
  /** The request carried a support cookie that no longer stands (revoked, out of time, ended). */
  supportEnded?: boolean
  /** A session still waiting for its authenticator code: only the TOTP routes accept it. */
  pendingSession?: SessionRow
  /** Set by authenticatePlatform() for a live platform-team session (/api/platform/*). */
  platformUserId?: string
  /** The platform session, active or still waiting for its authenticator code. */
  platformSession?: PlatformSessionRow
  /** Who is asking, for can(): loaded once per request by principalOf() (src/auth/principal.ts). */
  principal?: Principal
  /** For a role limited to its own records: the gate's action, which the route must check (src/http/permission.ts). */
  scopeRequired?: Action
  /** The action the route checked against a record or took a list scope for. */
  scopeChecked?: Action
  /** Set by idempotent(): false when the route's response body is never kept for replay. */
  idempotencyKeepsBody?: boolean
  /** Set by idempotent() for completeIdempotentIn(). */
  idempotencyClaim?: ClaimRef
}

export interface AppEnv {
  // Present when served by @hono/node-server; absent in tests that call app.request() directly.
  Bindings: Partial<HttpBindings>
  Variables: AppVariables
}
