// The native app's public endpoints (Phase 0), served on the API host only (apiHostGate) and before any school is
// chosen. Contract: shared/app-auth.ts.
//
//   GET /schools/lookup?q=   "find your school": name, town and subdomain of at most 10 UAT, Handover or Live schools
//                            matching q (3–60 characters); 30 a minute per IP. Through schools_lookup (migration
//                            0040, SECURITY DEFINER), which returns those three columns and nothing else.
//   GET /app/config          { minVersionCode }: the lowest app build still allowed (APP_MIN_VERSION_CODE).
import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { SCHOOL_LOOKUP_MAX, SCHOOL_LOOKUP_MIN, type AppConfig, type SchoolLookupResult } from '@shared/app-auth'
import { permission } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'

const lookupQuery = z.object({ q: z.string().trim().min(SCHOOL_LOOKUP_MIN).max(SCHOOL_LOOKUP_MAX) })

export function appPublicRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/schools/lookup',
    permission('public'),
    rateLimit({ name: 'school_lookup', limit: 30, windowSeconds: 60, by: 'ip' }),
    validate('query', lookupQuery),
    async (c) => {
      const { q } = c.req.valid('query')
      const result = await c.var.deps.db.execute<{ name: string; town: string | null; subdomain: string }>(
        sql`SELECT name, town, subdomain FROM schools_lookup(${q})`,
      )
      const body: SchoolLookupResult = {
        schools: result.rows.map((s) => ({ name: s.name, town: s.town, subdomain: s.subdomain })),
      }
      return c.json(body)
    },
  )

  r.get('/app/config', permission('public'), (c) => {
    const body: AppConfig = { minVersionCode: c.var.deps.config.appMinVersionCode }
    return c.json(body)
  })

  return r
}
