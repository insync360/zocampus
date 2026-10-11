// Reading another academic year than the current one (Prompt 34; PRD CORE-6). The app's year select sends
// X-Academic-Year: 2026-27 with every request while someone looks at that year; this middleware, installed on every
// /api/v1 route after sign-in (app.ts), checks the label is one of the session's school's years and runs the request
// in it (src/db/view-year.ts: withSchool tells Postgres, and every "this year" query resolves through app_year_id()).
//
//   - the school's current year, or no header: nothing changes;
//   - a year made ready for the rollover (not started yet): read and written like the current one, so the office can
//     set next year's fee structure, timetable and sections before the rollover. Only the office and the principal
//     (403 for anyone else, and GET /academic-years doesn't list it for them);
//   - an archived or older year: READ-ONLY. A write (POST, PUT, PATCH, DELETE) answers 409 year_archived before the
//     route runs, except the few that change nothing of the year (YEAR_VIEW_ALLOWED_WRITES). The database refuses
//     writes to an archived year's rows whoever asks (migration 0033's guards), which also covers a request that
//     names an old record without the header.
//
// A label that isn't one of the school's years is a 404: never another school's (row-level security), never a
// silent fall-back to the current year.
import { sql } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import { YEAR_HEADER, YEAR_LABEL } from '@shared/rollover'
import { withSchool } from '../db/school-scope'
import { runInViewYear } from '../db/view-year'
import { AppError } from '../lib/errors'
import type { AppEnv } from './types'

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Who may look at and set up a year that hasn't started: the office and the principal. */
export const canSetUpYears = (role: string): boolean =>
  role === 'admin' || role === 'principal' || role === 'accountant'

/**
 * Writes still allowed while looking at an archived year: they change the person's own session, bell and devices, or
 * only read (a file to download, a figure worked out). rollover.test.ts checks a refused write and the sign-out.
 */
export const YEAR_VIEW_ALLOWED_WRITES: readonly RegExp[] = [
  /^\/api\/v1\/auth\//,
  /^\/api\/v1\/notifications(\/|$)/,
  /^\/api\/v1\/push(\/|$)/,
  /^\/api\/v1\/(fees|reports)\/exports$/,
  /^\/api\/v1\/circulars\/estimate$/,
]

export function viewYear(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const label = c.req.header(YEAR_HEADER)?.trim()
    const schoolId = c.var.session?.schoolId
    // Before sign-in there is no school to have years; the header means nothing there.
    if (!label || !schoolId) return next()
    if (!YEAR_LABEL.test(label)) throw new AppError('bad_request', 'The academic year must look like 2026-27.')
    const year = await withSchool(c.var.deps.db, schoolId, async ({ tx }) => {
      const { rows } = await tx.execute<{ is_current: boolean; archived: boolean; upcoming: boolean }>(sql`
        SELECT y.is_current, y.archived_at IS NOT NULL AS archived,
               y.starts_on > coalesce((SELECT c.starts_on FROM academic_years c WHERE c.is_current
                                        ORDER BY c.starts_on DESC LIMIT 1), y.starts_on) AS upcoming
          FROM academic_years y WHERE y.label = ${label}`)
      return rows[0] ?? null
    })
    if (!year) throw new AppError('not_found', `This school has no academic year ${label}.`)
    if (year.is_current) return next()
    // A year that hasn't started is the office's to set up: nobody else works in it (a teacher marking a register or
    // a parent paying there would be writing into a year nobody is in yet).
    if (year.upcoming && !canSetUpYears(c.var.session!.activeRole)) {
      throw new AppError('forbidden', `${label} hasn't started yet.`)
    }
    const path = c.req.path
    if (!year.upcoming && WRITES.has(c.req.method) && !YEAR_VIEW_ALLOWED_WRITES.some((allowed) => allowed.test(path))) {
      throw new AppError(
        'year_archived',
        `${label} is ${year.archived ? 'archived' : 'a past year'}: its records can be read, not changed. Switch to the current year to make changes.`,
      )
    }
    return runInViewYear(label, next)
  }
}
