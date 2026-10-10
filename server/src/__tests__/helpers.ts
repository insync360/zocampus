// Test helpers: an app wired with a fixed clock, in-memory stores, a captured logger and a recording error reporter.
// No database: the pool points at a closed port, so anything that touches it fails fast (as when Postgres is down).
import { createPayments } from '../payments'
import { Writable } from 'node:stream'
import { createApp, type CreateAppOptions } from '../app'
import { createFileStore } from '../storage'
import { createAuthDeps } from '../auth/deps'
import { createMessaging } from '../messaging'
import { loadConfig, type Config } from '../config'
import { dbConnection } from '../db/connection'
import { createDatabase, createPool } from '../db/pool'
import { readMigrationFiles } from '../db/migration-files'
import { parseMigrations } from '../db/migrator'
import { MemoryIdempotencyStore } from '../http/idempotency'
import { MemoryRateLimitStore } from '../http/rate-limit'
import type { AppDeps } from '../http/types'
import { fixedClock } from '../lib/clock'
import { createLogger } from '../lib/logger'
import type { ErrorReporter } from '../lib/sentry'

/** Unit tests have no job queue: enqueueing fails like a queue that isn't running. */
export const noQueue: AppDeps['jobs']['enqueue'] = () => Promise.reject(new Error('no job queue in unit tests'))

export const TEST_NOW = '2026-10-02T04:30:00.000Z' // 10:00 IST, Friday 2 October 2026

export function captureLogs() {
  const lines: Record<string, unknown>[] = []
  const destination = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(line))
      done()
    },
  })
  return { lines, destination }
}

export function recordingReporter() {
  const captured: { error: unknown; tags: Record<string, string | undefined> | undefined }[] = []
  const reporter: ErrorReporter = {
    capture: (error, tags) => captured.push({ error, tags }),
    flush: async () => {},
    close: async () => {},
  }
  return { captured, reporter }
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({ DATABASE_URL: 'postgres://nobody@127.0.0.1:1/nothing', NODE_ENV: 'test', RELEASE_SHA: 'test-sha' }),
    ...overrides,
  }
}

export function buildTestApp(overrides: Partial<AppDeps> = {}, options: CreateAppOptions = {}) {
  const config = overrides.config ?? testConfig()
  const clock = fixedClock(TEST_NOW)
  const logs = captureLogs()
  const log = createLogger({ level: 'debug', release: config.releaseSha, destination: logs.destination })
  const { captured, reporter } = recordingReporter()
  const pool = createPool({ connection: dbConnection(config.database), log })
  const healthPool = createPool({ connection: dbConnection(config.database), log, max: 1, statementTimeoutMs: 2_000 })
  const stores = { idempotency: new MemoryIdempotencyStore(), rateLimit: new MemoryRateLimitStore() }
  const db = createDatabase(pool)
  const messaging = createMessaging(config, log, clock, db)
  const deps: AppDeps = {
    config,
    clock,
    log,
    startedAt: new Date(Date.parse(TEST_NOW) - 90_000),
    pool,
    healthPool,
    db,
    stores,
    jobs: { isRunning: () => true, enqueue: noQueue },
    migrations: parseMigrations(readMigrationFiles()),
    reporter,
    auth: createAuthDeps(config, messaging, { hasher: { params: { ln: 10, r: 8, p: 1 } } }),
    messaging,
    payments: createPayments(config, db),
    files: createFileStore(config, clock),
    ...overrides,
  }
  const app = createApp(deps, options)
  return {
    app,
    deps,
    clock,
    logs: logs.lines,
    captured,
    stores,
    close: async () => {
      await Promise.all([pool.end(), healthPool.end(), deps.files.close?.()])
    },
  }
}
