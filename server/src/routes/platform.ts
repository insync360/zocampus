// /api/platform/* the console (Prompt 7; PLAT-2, PLAT-3, PLAT-8, PLAT-9). Platform team only (permission('platform'):
// a platform session; a school session is 401 here), as platform_app (withPlatform).
//
//   GET  /schools                    ?q= &state= &page= &pageSize=   the schools list
//   GET  /schools/:id                overview, facts, transitions (with blocking reasons), timeline, settings, users
//   POST /schools/:id/transitions    { to, reason?, confirm? }   idempotent; 409 transition_blocked with the reasons
//   GET  /audit                      ?school= &actor= &action= &realm= &from= &to= &limit= &cursor=
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { LIFECYCLE_STATES } from '@shared/lifecycle'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { listPlatformAudit } from '../platform/audit'
import { listSchools, schoolDetail, transitionSchool } from '../platform/schools'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

/** The signed-in platform user (permission('platform') has already required one). */
function platformUser(c: Context<AppEnv>): string {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return id
}

const byId = z.strictObject({ id: z.uuid() })
const listQuery = z.strictObject({
  q: z.string().max(100).optional(),
  state: z.enum(LIFECYCLE_STATES).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})
const transitionBody = z.strictObject({
  to: z.enum(LIFECYCLE_STATES),
  reason: z.string().max(500).optional(),
  confirm: z.string().max(63).optional(),
})
const day = z.iso.date('Use a real date, YYYY-MM-DD.')
const auditQuery = z.strictObject({
  school: z.uuid().optional(),
  actor: z.uuid().optional(),
  action: z
    .string()
    .regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*(\.\*)?$/)
    .max(100)
    .optional(),
  realm: z.enum(['school', 'platform']).optional(),
  from: day.optional(),
  to: day.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
})

export function platformRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/schools', permission('platform'), validate('query', listQuery), async (c) => {
    const query = c.req.valid('query')
    const now = c.var.deps.clock.now()
    return c.json(await withPlatform(platformDb(c), (tx) => listSchools(tx, query, now)))
  })

  r.get('/schools/:id', permission('platform'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const now = c.var.deps.clock.now()
    return c.json(await withPlatform(platformDb(c), (tx) => schoolDetail(tx, id, now)))
  })

  r.post(
    '/schools/:id/transitions',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', transitionBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const body = await withPlatform(platformDb(c), (tx) =>
        transitionSchool(tx, {
          schoolId: id,
          request: c.req.valid('json'),
          platformUserId: platformUser(c),
          requestId: c.var.requestId,
          now: c.var.deps.clock.now(),
        }),
      )
      // This instance sees the new state at once (sign-in, sessions); others within the directory's minute.
      c.var.deps.auth.schools.forget(body.school.subdomain)
      c.var.log.info(
        { school_id: id, to: body.school.lifecycleState, changed: body.changed },
        'school lifecycle transition',
      )
      return c.json(body, 200)
    },
  )

  r.get('/audit', permission('platform'), validate('query', auditQuery), async (c) => {
    const query = c.req.valid('query')
    return c.json(await withPlatform(platformDb(c), (tx) => listPlatformAudit(tx, query)))
  })

  return r
}
