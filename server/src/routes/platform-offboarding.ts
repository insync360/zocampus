// /api/platform/schools/:id/offboarding: an offboarded school's export, deletion date, dry run and deletion (Prompt 35;
// PRD CMP-3). Platform team only, as platform_app; every write is the owner's (the repository checks, and the database
// function that deletes checks again). Contract: shared/privacy.ts OffboardingView.
//
//   GET  /schools/:id/offboarding               where the school stands, what is kept, the certificate
//   POST /schools/:id/offboarding/export        starts the export (it is prepared after the response)
//   POST /schools/:id/offboarding/export-link   { part } → a five-minute link (a platform_audit row each)
//   PUT  /schools/:id/offboarding/schedule      { deleteOn, note }: the date agreed with the school
//   POST /schools/:id/offboarding/dry-run       what a deletion would remove and keep; changes nothing else
//   POST /schools/:id/offboarding/delete        { confirm: the subdomain }: files, then rows; returns the certificate
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  runSchoolDeletionInBackground,
  startSchoolDeletion,
  offboardingDryRun,
  offboardingExportLink,
  offboardingView,
  runOffboardingExportInBackground,
  scheduleDeletion,
  startOffboardingExport,
  type OffboardingContext,
} from '../platform/offboarding'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function contextOf(c: Context<AppEnv>): OffboardingContext {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return { platformUserId: id, requestId: c.var.requestId, now: c.var.deps.clock.now() }
}

const byId = z.strictObject({ id: z.uuid() })
const noBody = z.strictObject({})
const linkBody = z.strictObject({ part: z.number().int().min(0).max(999).optional() })
const scheduleBody = z.strictObject({
  deleteOn: z.iso.date('Use a real date, YYYY-MM-DD.'),
  note: z.string().trim().min(1, 'Record how the school agreed to this date.').max(500),
})
const deleteBody = z.strictObject({ confirm: z.string().max(63) })

export function platformOffboardingRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/schools/:id/offboarding', permission('platform'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const now = c.var.deps.clock.now()
    return c.json(await withPlatform(platformDb(c), (tx) => offboardingView(tx, id, now)))
  })

  r.post(
    '/schools/:id/offboarding/export',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', noBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = contextOf(c)
      const db = platformDb(c)
      const { files, clock } = c.var.deps
      const run = await withPlatform(db, (tx) => startOffboardingExport(tx, id, ctx))
      // Prepared after the response: a whole school's data takes longer than a request should.
      runOffboardingExportInBackground({ platformDb: db, files, clock, log: c.var.log }, id, run)
      return c.json(await withPlatform(db, (tx) => offboardingView(tx, id, ctx.now)), 202)
    },
  )

  r.post(
    '/schools/:id/offboarding/export-link',
    permission('platform'),
    validate('param', byId),
    validate('json', linkBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { part = 0 } = c.req.valid('json')
      const ctx = contextOf(c)
      const { files } = c.var.deps
      return c.json(await withPlatform(platformDb(c), (tx) => offboardingExportLink(tx, files, id, part, ctx)))
    },
  )

  r.put(
    '/schools/:id/offboarding/schedule',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', scheduleBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = contextOf(c)
      return c.json(
        await withPlatform(platformDb(c), async (tx) => {
          await scheduleDeletion(tx, id, input, ctx)
          return offboardingView(tx, id, ctx.now)
        }),
      )
    },
  )

  r.post(
    '/schools/:id/offboarding/dry-run',
    permission('platform'),
    validate('param', byId),
    validate('json', noBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = contextOf(c)
      return c.json(await offboardingDryRun(platformDb(c), c.var.deps.files, id, ctx))
    },
  )

  r.post(
    '/schools/:id/offboarding/delete',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', deleteBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = contextOf(c)
      const { files, clock } = c.var.deps
      const view = await withPlatform(platformDb(c), async (tx) => {
        await startSchoolDeletion(tx, id, input, ctx)
        return offboardingView(tx, id, ctx.now)
      })
      // The work outlasts a request: it runs on, and the console reads its progress from the view.
      runSchoolDeletionInBackground({ platformDb: platformDb(c), files, clock, log: c.var.log }, id, input, ctx)
      return c.json(view, 202)
    },
  )

  return r
}
