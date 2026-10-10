// /api/platform/usage* usage, cost and margin per school (Prompt 31; PRD BILL-1, BILL-2). Platform team only
// (permission('platform'): a platform session; a school session is 401 here), as platform_app (withPlatform). Both
// roles read; entering costs and closing a month are owner-only (support gets 403); every write is idempotent.
//
//   GET  /usage                 ?month=YYYY-MM (default: this IST month) → UsageReport
//   GET  /usage/schools/:id     ?month=                                   → UsageSchoolDetail (day by day)
//   POST /usage/refresh         { month }                                 → UsageReport (records the open month again)
//   PUT  /usage/costs           { month, category, amountPaise, note? }   → UsageReport (owner; audited)
//   POST /usage/close           { month, confirm: month, acceptedWarnings? } → UsageReport (owner; audited; final)
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { INFRA_COST_CATEGORIES, INFRA_COST_MAX_PAISE, istDayOf, isUsageMonth } from '@shared/usage'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { closeUsageMonth, refreshUsage, setInfraCost, usageReport, usageSchoolDetail } from '../platform/usage'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function platformUser(c: Context<AppEnv>): string {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return id
}

const month = z.string().refine(isUsageMonth, 'Give the month as YYYY-MM.')
const byId = z.strictObject({ id: z.uuid() })
const monthQuery = z.strictObject({ month: month.optional() })
const monthBody = z.strictObject({ month })
const costBody = z.strictObject({
  month,
  category: z.enum(INFRA_COST_CATEGORIES),
  amountPaise: z.number().int().min(0).max(INFRA_COST_MAX_PAISE),
  note: z.string().trim().max(300).optional(),
})
const closeBody = z.strictObject({
  month,
  confirm: z.string().max(7),
  acceptedWarnings: z.array(z.string().max(2000)).max(20).optional(),
})

export function platformUsageRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/usage', permission('platform'), validate('query', monthQuery), async (c) => {
    const now = c.var.deps.clock.now()
    const asked = c.req.valid('query').month ?? istDayOf(now).slice(0, 7)
    return c.json(await withPlatform(platformDb(c), (tx) => usageReport(tx, asked, now)))
  })

  r.get(
    '/usage/schools/:id',
    permission('platform'),
    validate('param', byId),
    validate('query', monthQuery),
    async (c) => {
      const now = c.var.deps.clock.now()
      const asked = c.req.valid('query').month ?? istDayOf(now).slice(0, 7)
      const { id } = c.req.valid('param')
      return c.json(await withPlatform(platformDb(c), (tx) => usageSchoolDetail(tx, id, asked, now)))
    },
  )

  r.post('/usage/refresh', permission('platform'), idempotent(), validate('json', monthBody), async (c) => {
    const now = c.var.deps.clock.now()
    const body = c.req.valid('json')
    return c.json(await withPlatform(platformDb(c), (tx) => refreshUsage(tx, body.month, now)), 200)
  })

  r.put('/usage/costs', permission('platform'), idempotent(), validate('json', costBody), async (c) => {
    const request = c.req.valid('json')
    const report = await withPlatform(platformDb(c), (tx) =>
      setInfraCost(tx, {
        request,
        platformUserId: platformUser(c),
        requestId: c.var.requestId,
        now: c.var.deps.clock.now(),
      }),
    )
    c.var.log.info({ month: request.month, category: request.category }, 'platform cost entered')
    return c.json(report, 200)
  })

  r.post('/usage/close', permission('platform'), idempotent(), validate('json', closeBody), async (c) => {
    const body = c.req.valid('json')
    const report = await withPlatform(platformDb(c), (tx) =>
      closeUsageMonth(tx, {
        month: body.month,
        confirm: body.confirm,
        acceptedWarnings: body.acceptedWarnings,
        platformUserId: platformUser(c),
        requestId: c.var.requestId,
        now: c.var.deps.clock.now(),
      }),
    )
    c.var.log.info({ month: body.month }, 'usage month closed')
    return c.json(report, 200)
  })

  return r
}
