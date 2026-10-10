// GET /api/v1/notices: the incident and maintenance banners for the signed-in person's school (Prompt 33, BILL-6).
// Anyone signed in (and a support view, which reads its grant's school). A notice shows while
// shared/support.ts noticeShowsBanner holds on the server's clock: an open incident, maintenance in progress, or
// maintenance starting within 48 hours. Row-level security limits the rows to notices for every school and ones
// that name this school; which other schools a notice names is never sent.
import { Hono } from 'hono'
import type { SchoolNotices } from '@shared/support'
import { withSchool } from '../db/school-scope'
import { permission, schoolIdOf } from '../http/permission'
import type { AppEnv } from '../http/types'
import { schoolNotices } from '../support/notices'

export function noticeRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/notices', permission('signed_in'), async (c) => {
    const { db, clock } = c.var.deps
    const now = clock.now()
    const notices = await withSchool(db, schoolIdOf(c), (scope) => schoolNotices(scope, now))
    const body: SchoolNotices = { notices, now: now.toISOString() }
    return c.json(body)
  })

  return r
}
