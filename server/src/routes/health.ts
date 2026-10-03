// Health and version endpoints.
//
// GET /api/health is the LIVENESS check the load balancer polls (contract in docs/backend/deploy.md): it depends on
// nothing but this process, so a stopped database (staging at night, RDS maintenance) never makes the Auto Scaling
// group replace healthy servers. The deploy smoke test requires `release` to equal the deployed git sha.
//
// GET /api/health/ready reports the dependencies: the database answers, every migration this build ships is applied
// (and none was edited), and the job queue is running. 503 when any check fails. It is public, so it says only ok or
// fail per check; the details (which migration is pending, the database error) go to the log.
import { Hono } from 'hono'
import { appliedMigrations, compareMigrations } from '../db/migrator'
import { permission } from '../http/permission'
import type { AppDeps, AppEnv } from '../http/types'

/** How long a readiness result is reused, so frequent probes can't load the database. */
export const READY_CACHE_MS = 5_000
// The checks run on their own one-connection pool (2 s connect and statement timeouts), so they can never hold a
// connection the API needs; this bounds the whole check even if the database stops answering mid-query.
const CHECK_TIMEOUT_MS = 2_500

type CheckState = 'ok' | 'fail'

export interface Readiness {
  ok: boolean
  checks: { database: CheckState; migrations: CheckState; jobs: CheckState }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function readiness(deps: AppDeps): Promise<Readiness> {
  const jobs: CheckState = deps.jobs.isRunning() ? 'ok' : 'fail'
  let database: CheckState = 'fail'
  let migrations: CheckState = 'fail'
  try {
    // The query and the migrations read finish (or time out) together; nothing is written after the timeout.
    const applied = await withTimeout(
      deps.healthPool.query('SELECT 1').then(() => appliedMigrations(deps.healthPool)),
      CHECK_TIMEOUT_MS,
    )
    database = 'ok'
    const status = compareMigrations(deps.migrations, applied)
    if (status.pending.length || status.changed.length) {
      deps.log.warn({ pending: status.pending, changed: status.changed }, 'readiness: migrations not current')
    } else {
      migrations = 'ok'
    }
  } catch (error) {
    deps.log.warn({ err: error }, 'readiness: database check failed')
  }
  const checks: Readiness['checks'] = { database, migrations, jobs }
  if (jobs === 'fail') deps.log.warn('readiness: job queue not running')
  return { ok: Object.values(checks).every((state) => state === 'ok'), checks }
}

export function healthRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>()
  let cached: { at: number; result: Promise<Readiness> } | undefined

  routes.get('/health', permission('public'), (c) => {
    const { config, clock, startedAt, auth } = c.var.deps
    // The one exception to "depends on nothing": a server missing an AUTH_SECRET key that enrolled authenticators
    // need is a broken deploy, not a passing state (src/auth/totp-keys.ts). Ids stay in the log.
    if (auth.keyState.missingTotpKeyIds.length) {
      return c.json({ status: 'unavailable', release: config.releaseSha, reason: 'auth_key_missing' }, 503)
    }
    return c.json({
      status: 'ok',
      release: config.releaseSha,
      uptime: Math.max(0, Math.floor((clock.now().getTime() - startedAt.getTime()) / 1000)),
    })
  })

  routes.get('/health/ready', permission('public'), async (c) => {
    const { deps } = c.var
    const now = deps.clock.now().getTime()
    // Concurrent probes share one check; a result is reused for READY_CACHE_MS.
    if (!cached || now - cached.at >= READY_CACHE_MS) cached = { at: now, result: readiness(deps) }
    const { ok, checks } = await cached.result
    return c.json({ status: ok ? 'ok' : 'unavailable', checks }, ok ? 200 : 503)
  })

  routes.get('/version', permission('public'), (c) => {
    const { config, startedAt } = c.var.deps
    return c.json({ release: config.releaseSha, startedAt: startedAt.toISOString() })
  })

  return routes
}
