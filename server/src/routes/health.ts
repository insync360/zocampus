// Health and version endpoints.
//
// GET /api/health is the LIVENESS check the load balancer polls (contract in docs/backend/deploy.md): it depends on
// nothing but this process, so a stopped database (staging at night, RDS maintenance) never makes the Auto Scaling
// group replace healthy servers. The deploy smoke test requires `release` to equal the deployed git sha.
//
// GET /api/health/ready reports the dependencies: the database answers, every migration this build ships is applied
// (and none was edited), and the job queue is running. 503 names the failing check.
import { Hono } from 'hono'
import { appliedMigrations, compareMigrations } from '../db/migrator'
import type { AppDeps, AppEnv } from '../http/types'

// Just above the pool's 2 s connection timeout, so a probe never keeps holding a pool slot after it has answered.
const CHECK_TIMEOUT_MS = 2_500

type CheckState = 'ok' | 'fail' | 'pending' | 'unknown'

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function readiness(deps: AppDeps) {
  const checks: { database: CheckState; migrations: CheckState; jobs: CheckState } = {
    database: 'unknown',
    migrations: 'unknown',
    jobs: deps.jobs.isRunning() ? 'ok' : 'fail',
  }
  let pending: string[] = []
  try {
    const applied = await withTimeout(
      (async () => {
        await deps.pool.query('SELECT 1')
        checks.database = 'ok'
        return appliedMigrations(deps.pool)
      })(),
      CHECK_TIMEOUT_MS,
    )
    const status = compareMigrations(deps.migrations, applied)
    pending = status.pending
    checks.migrations = status.changed.length ? 'fail' : status.pending.length ? 'pending' : 'ok'
  } catch (error) {
    if (checks.database === 'unknown') checks.database = 'fail'
    deps.log.warn({ err: error }, 'readiness check failed')
  }
  const ok = Object.values(checks).every((state) => state === 'ok')
  return { ok, checks, pending }
}

export function healthRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>()

  routes.get('/health', (c) => {
    const { config, clock, startedAt } = c.var.deps
    return c.json({
      status: 'ok',
      release: config.releaseSha,
      uptime: Math.max(0, Math.floor((clock.now().getTime() - startedAt.getTime()) / 1000)),
    })
  })

  routes.get('/health/ready', async (c) => {
    const { ok, checks, pending } = await readiness(c.var.deps)
    const body = {
      status: ok ? 'ok' : 'unavailable',
      release: c.var.deps.config.releaseSha,
      checks,
      ...(pending.length ? { pendingMigrations: pending } : {}),
    }
    return c.json(body, ok ? 200 : 503)
  })

  routes.get('/version', (c) => {
    const { config, startedAt } = c.var.deps
    return c.json({ release: config.releaseSha, node: process.version, startedAt: startedAt.toISOString() })
  })

  return routes
}
