// /api/platform/support/notices* incidents and planned maintenance (Prompt 33; PRD BILL-6). Platform team only
// (permission('platform')), as platform_app (withPlatform). Both roles read; posting a notice and updating one are
// owner-only (support gets 403), idempotent and audited in platform_audit (notice.created, notice.updated).
//
//   GET  /support/notices                → PlatformNoticeList (newest first; the schools a notice names, its author)
//   POST /support/notices                CreateNoticeRequest → PlatformNoticeDto (201)
//   POST /support/notices/:id/updates    NoticeUpdateRequest → PlatformNoticeDto
//
// A notice for every school shows on the public status page (GET /api/status) and as a banner in every school's app;
// one for named schools shows only as a banner in those schools.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  INCIDENT_IMPACTS,
  INCIDENT_STATUSES,
  MAINTENANCE_STATUSES,
  NOTICE_BODY_MAX,
  NOTICE_KINDS,
  NOTICE_TITLE_MAX,
  type PlatformNoticeList,
} from '@shared/support'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  addNoticeUpdate,
  createNotice,
  listPlatformNotices,
  NOTICE_SCHOOLS_MAX,
  type NoticeActor,
} from '../support/notices'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function actorOf(c: Context<AppEnv>): NoticeActor {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return { platformUserId: id, requestId: c.var.requestId, now: c.var.deps.clock.now() }
}

const byId = z.strictObject({ id: z.uuid() })
const body = z.string().trim().min(1).max(NOTICE_BODY_MAX)
const when = z.iso.datetime({ offset: true })
const createBody = z.strictObject({
  kind: z.enum(NOTICE_KINDS),
  title: z.string().trim().min(1).max(NOTICE_TITLE_MAX),
  body,
  impact: z.enum(INCIDENT_IMPACTS).optional(),
  startsAt: when.optional(),
  endsAt: when.optional(),
  audience: z.enum(['all', 'schools']),
  schoolIds: z.array(z.uuid()).max(NOTICE_SCHOOLS_MAX).optional(),
})
const updateBody = z.strictObject({
  status: z.enum([...INCIDENT_STATUSES, ...MAINTENANCE_STATUSES]),
  body,
})

export function platformNoticeRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/support/notices', permission('platform'), async (c) => {
    const notices = await withPlatform(platformDb(c), (tx) => listPlatformNotices(tx))
    const list: PlatformNoticeList = { notices, now: c.var.deps.clock.now().toISOString() }
    return c.json(list)
  })

  r.post('/support/notices', permission('platform'), idempotent(), validate('json', createBody), async (c) => {
    const input = c.req.valid('json')
    const notice = await withPlatform(platformDb(c), (tx) => createNotice(tx, actorOf(c), input))
    c.var.log.info({ notice_id: notice.id, kind: notice.kind, audience: notice.audience }, 'platform notice posted')
    return c.json(notice, 201)
  })

  r.post(
    '/support/notices/:id/updates',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', updateBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const notice = await withPlatform(platformDb(c), (tx) => addNoticeUpdate(tx, actorOf(c), id, input))
      c.var.log.info({ notice_id: notice.id, status: notice.status }, 'platform notice updated')
      return c.json(notice, 200)
    },
  )

  return r
}
