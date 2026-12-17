// Limits on the expensive school routes (Prompt 36, ASVS 11.1.4): exports that stream a whole year, estimates that
// count every recipient, dashboards and reports that read the whole school, imports, searches and upload links.
// Each is behind its permission already; this stops one signed-in person (or a stolen session) from running them in
// a loop. Per person, counted in Postgres like every rate limit (http/rate-limit.ts), shared by the routes of one
// kind, and generous: the app's own use never comes close.
//
// One table rather than a rateLimit() on each route, so the list of what is expensive is in one place, and
// costly-routes.test.ts checks every entry names a real route. Installed on /api/v1 after sign-in (app.ts): a person
// who isn't signed in has no counter here, and is refused by the route's own gate. A support view counts against the
// platform team member looking.
import type { MiddlewareHandler } from 'hono'
import { countHit, type LimitRule } from './rate-limit'
import type { AppEnv } from './types'

const EXPORTS: LimitRule = { name: 'costly-exports', limit: 60, windowSeconds: 600, by: 'user' }
const ESTIMATES: LimitRule = { name: 'costly-estimates', limit: 60, windowSeconds: 60, by: 'user' }
const AI: LimitRule = { name: 'costly-ai', limit: 30, windowSeconds: 600, by: 'user' }
const REPORTS: LimitRule = { name: 'costly-reports', limit: 120, windowSeconds: 60, by: 'user' }
const SEARCH: LimitRule = { name: 'costly-search', limit: 240, windowSeconds: 60, by: 'user' }
const IMPORTS: LimitRule = { name: 'costly-imports', limit: 300, windowSeconds: 3600, by: 'user' }
const UPLOADS: LimitRule = { name: 'costly-uploads', limit: 600, windowSeconds: 3600, by: 'user' }

const IMPORT_KINDS = ['students', 'staff', 'opening_balances', 'marks', 'boarders']

export const COSTLY_ROUTES: readonly { method: string; path: string; rule: LimitRule }[] = [
  { method: 'POST', path: '/api/v1/fees/exports', rule: EXPORTS },
  { method: 'POST', path: '/api/v1/reports/exports', rule: EXPORTS },
  { method: 'POST', path: '/api/v1/payroll/exports/bank-file', rule: EXPORTS },
  { method: 'POST', path: '/api/v1/payroll/exports/statutory', rule: EXPORTS },
  // Prompt 35: the school's data export and a family's (each builds a file of everything held).
  { method: 'POST', path: '/api/v1/privacy/exports', rule: EXPORTS },
  { method: 'POST', path: '/api/v1/privacy/exports/:id/link', rule: EXPORTS },
  { method: 'POST', path: '/api/v1/privacy/requests/:id/export', rule: EXPORTS },
  { method: 'POST', path: '/api/v1/circulars/estimate', rule: ESTIMATES },
  { method: 'POST', path: '/api/v1/fees/reminders/estimate', rule: ESTIMATES },
  // Each is a call to a paid AI provider.
  { method: 'POST', path: '/api/v1/circulars/draft', rule: AI },
  { method: 'GET', path: '/api/v1/circulars/:id/recipients', rule: ESTIMATES },
  { method: 'GET', path: '/api/v1/dashboard/school', rule: REPORTS },
  { method: 'GET', path: '/api/v1/dashboard/students', rule: REPORTS },
  { method: 'GET', path: '/api/v1/dashboard/staff', rule: REPORTS },
  { method: 'GET', path: '/api/v1/reports/data-gaps', rule: REPORTS },
  { method: 'GET', path: '/api/v1/compliance', rule: REPORTS },
  { method: 'GET', path: '/api/v1/payroll/preview', rule: REPORTS },
  { method: 'GET', path: '/api/v1/audit', rule: REPORTS },
  { method: 'GET', path: '/api/v1/reports/below-threshold', rule: REPORTS },
  { method: 'GET', path: '/api/v1/exams/:id/analysis', rule: REPORTS },
  { method: 'GET', path: '/api/v1/fees/summary', rule: REPORTS },
  { method: 'GET', path: '/api/v1/fees/defaulters', rule: REPORTS },
  ...['collections', 'outstanding', 'concessions', 'cancelled-receipts', 'cheques', 'refunds'].map((report) => ({
    method: 'GET',
    path: `/api/v1/fees/reports/${report}`,
    rule: REPORTS,
  })),
  { method: 'GET', path: '/api/v1/privacy/retention/preview', rule: REPORTS },
  // Second review: more whole-section or whole-school work.
  { method: 'GET', path: '/api/v1/exams/:id/report-cards', rule: REPORTS },
  { method: 'POST', path: '/api/v1/exams/:id/report-cards/reissue', rule: REPORTS },
  { method: 'POST', path: '/api/v1/fees/accounts/generate', rule: REPORTS },
  { method: 'POST', path: '/api/v1/fees/late-fees/run', rule: REPORTS },
  { method: 'GET', path: '/api/v1/attendance/overview', rule: REPORTS },
  { method: 'GET', path: '/api/v1/payroll/statutory', rule: REPORTS },
  { method: 'GET', path: '/api/v1/payroll/statutory/tds', rule: REPORTS },
  { method: 'GET', path: '/api/v1/payroll/statutory/form16', rule: REPORTS },
  { method: 'GET', path: '/api/v1/fees/online/reconciliation', rule: REPORTS },
  { method: 'GET', path: '/api/v1/privacy/consents', rule: SEARCH },
  { method: 'GET', path: '/api/v1/students', rule: SEARCH },
  { method: 'GET', path: '/api/v1/staff', rule: SEARCH },
  ...IMPORT_KINDS.flatMap((kind) => [
    { method: 'POST', path: `/api/v1/imports/${kind}`, rule: IMPORTS },
    ...['uploaded', 'validate', 'commit', 'undo'].map((step) => ({
      method: 'POST',
      path: `/api/v1/imports/${kind}/:id/${step}`,
      rule: IMPORTS,
    })),
  ]),
  { method: 'POST', path: '/api/v1/students/:id/documents', rule: UPLOADS },
  { method: 'POST', path: '/api/v1/staff/:id/documents', rule: UPLOADS },
  { method: 'POST', path: '/api/v1/circulars/attachments', rule: UPLOADS },
  { method: 'POST', path: '/api/v1/homework/attachments', rule: UPLOADS },
  { method: 'POST', path: '/api/v1/hr/claims/receipt-uploads', rule: UPLOADS },
  { method: 'POST', path: '/api/v1/privacy/paper-forms', rule: UPLOADS },
]

const matchers = COSTLY_ROUTES.map((route) => ({
  ...route,
  pattern: new RegExp(`^${route.path.replace(/:[A-Za-z]+/g, '[^/]+')}/?$`),
}))

/**
 * Counts a signed-in person's request to an expensive route; 429 past its kind's limit. A HEAD runs the GET route's
 * handler in full (Hono answers HEAD with the GET route), so it counts as that GET. A support view is counted by the
 * platform team member looking.
 */
export function costlyRequests(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const subject = c.var.userId ?? (c.var.support ? `platform:${c.var.support.platformUserId}` : undefined)
    if (subject) {
      const method = c.req.method === 'HEAD' ? 'GET' : c.req.method
      const hit = matchers.find((m) => m.method === method && m.pattern.test(c.req.path))
      if (hit) await countHit(c, hit.rule, subject, { failClosed: false })
    }
    await next()
  }
}
