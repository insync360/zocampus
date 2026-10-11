// GET /api/status: the public status page's data (Prompt 33, BILL-6). No sign-in, no cookies, nothing to authorise:
// it says only what the platform owner wrote for EVERY school (incidents and planned maintenance), never anything
// about one school, a count, a person or the running build. Rate-limited per client address and cacheable for half
// a minute, so the page can be reloaded freely without loading the database.
import { Hono } from 'hono'
import type { PublicStatus } from '@shared/support'
import { permission } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { publicStatus } from '../support/notices'

const LIMIT = rateLimit({ name: 'status.public', limit: 60, windowSeconds: 60, by: 'ip' })

export function statusRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/status', permission('public'), LIMIT, async (c) => {
    const { db, clock } = c.var.deps
    let body: PublicStatus
    try {
      // As app_user with no school set: row-level security shows only notices for every school.
      body = await publicStatus(db, clock.now())
    } catch (error) {
      c.var.log.error({ err: error }, 'the public status could not be read')
      throw new AppError('service_unavailable', 'The status is unavailable right now. Please try again shortly.')
    }
    c.header('cache-control', 'public, max-age=30')
    return c.json(body)
  })

  return r
}
