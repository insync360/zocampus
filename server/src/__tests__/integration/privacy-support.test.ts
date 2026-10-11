// Privacy and a support view (Prompts 33 and 35). A platform team member looking at a school ("view as school") must
// reach nothing of the privacy module: no consent answer, no request, no export and no download link, no erasure and
// no retention schedule. By the route allowlist (none of these routes is on it), by the read-only rule, and in the
// database (a support view is shown no row of the consent, request and export tables).
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PrivacyRequest } from '@shared/privacy'
import type { SupportEnterTicket, SupportGrantDto } from '@shared/support'
import { createDatabase } from '../../db/pool'
import { withSchool } from '../../db/school-scope'
import { routeRegistrations } from '../../http/route-gates'
import { supportScope, type SupportContext } from '../../support/context'
import { SUPPORT_READABLE } from '../../support/readable'
import { Browser } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { platformPeople, type PlatformPeople } from './platform-harness'
import { createPrivacyHarness, type PrivacyHarness } from './privacy-harness'

let p: PrivacyHarness
let pp: PlatformPeople
let view: Browser
let grantId: string
let request: PrivacyRequest
let schoolExportId: string

let keys = 0
const key = () => ({ headers: { 'idempotency-key': `00000000-0000-4000-b000-${String(++keys).padStart(12, '0')}` } })

beforeAll(async () => {
  p = await createPrivacyHarness()
  pp = await platformPeople(p.h)
  // A family export and a school export exist, ready to download, before anyone from support looks.
  const parent = await p.asParent()
  const raised = await p.write<PrivacyRequest>(parent, 'POST', '/api/v1/privacy/me/requests', { kind: 'access' })
  expect(raised.status, JSON.stringify(raised.body)).toBe(201)
  request = raised.body
  const admin = await p.as('admin')
  const started = await p.write<{ id: string }>(admin, 'POST', '/api/v1/privacy/exports', { scope: 'school' })
  expect(started.status, JSON.stringify(started.body)).toBe(201)
  schoolExportId = started.body.id
  // Support asks, the school's admin grants, support enters: a live support view of school A.
  const asked = await pp.support.post<SupportGrantDto>(
    '/api/platform/support/grants',
    { schoolId: p.h.a.id, reason: 'Ticket T-1001: checking a privacy setting with the school', minutes: 30 },
    key(),
  )
  expect(asked.status, JSON.stringify(asked.body)).toBe(201)
  grantId = asked.body.id
  expect((await admin.post('/api/v1/support/access/grant', { id: grantId, minutes: 30 }, key())).status).toBe(200)
  const link = await pp.support.post<SupportEnterTicket>(`/api/platform/support/grants/${grantId}/enter`)
  expect(link.status, JSON.stringify(link.body)).toBe(201)
  view = new Browser(p.h.app, p.h.a.subdomain)
  await view.open()
  const entered = await view.post('/api/v1/auth/support/enter', { code: link.body.url.split('#code=')[1]! })
  expect(entered.status, JSON.stringify(entered.body)).toBe(200)
}, 180_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('a support view and the privacy module', { timeout: 60_000 }, () => {
  it('the view itself works (it reads what support may read)', async () => {
    expect((await view.get('/api/v1/school')).status).toBe(200)
    expect((await view.get('/api/v1/students')).status).toBe(200)
  })

  it('no privacy route is on the support allowlist, and every one answers a support view with a refusal', async () => {
    const routes = routeRegistrations(p.h.app.routes).filter((r) => r.path.startsWith('/api/v1/privacy'))
    expect(routes.length).toBeGreaterThanOrEqual(25)
    for (const route of routes) expect(SUPPORT_READABLE.has(`${route.method} ${route.path}`), route.path).toBe(false)
    const id = request.id
    for (const route of routes) {
      const path = route.path.replace(':id', route.path.includes('/exports/') ? schoolExportId : id)
      const reply = await view.request(route.method, path, route.method === 'GET' ? undefined : {}, key())
      expect(reply.status, `${route.method} ${route.path}`).toBe(403)
    }
  })

  it('a family’s export and the school’s export can’t be downloaded from a support view, and nothing was changed', async () => {
    for (const path of [
      `/api/v1/privacy/me/requests/${request.id}/export-link`,
      `/api/v1/privacy/requests/${request.id}/export-link`,
      `/api/v1/privacy/exports/${schoolExportId}/link`,
    ]) {
      const reply = await view.post<{ url?: string }>(path, { part: 0 })
      expect(reply.status, path).toBe(403)
      expect(reply.body.url).toBeUndefined()
    }
    const downloads = await p.one<{ downloads: number }>('SELECT downloads FROM privacy_exports WHERE school_id = $1', [
      p.h.a.id,
    ])
    expect(downloads.every((d) => d.downloads === 0)).toBe(true)
    const links = await p.one(`SELECT 1 FROM audit_log WHERE school_id = $1 AND action = 'privacy.export_link'`, [
      p.h.a.id,
    ])
    expect(links).toEqual([])
    // The people the export belongs to still can.
    expect((await (await p.asParent()).post(`/api/v1/privacy/me/requests/${request.id}/export-link`, {})).status).toBe(
      200,
    )
  })

  it('in the database, a support view is shown no consent answer, request or export, and can write none', async () => {
    const app = createDatabase(p.h.db.appPool)
    const context: SupportContext = {
      sessionId: '00000000-0000-4000-8000-000000000001',
      grantId,
      schoolId: p.h.a.id,
      platformUserId: pp.ownerId,
      name: 'Support',
      kind: 'consent',
      reason: 'Ticket T-1001',
      grantedBy: 'Admin',
      expiresAt: new Date(p.h.runtime.clock.now().getTime() + 30 * 60_000),
    }
    for (const table of ['consent_events', 'data_requests', 'privacy_exports']) {
      const count = (inView: boolean) => {
        const read = () =>
          withSchool(app, p.h.a.id, ({ tx }) =>
            tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`),
          )
        return (inView ? supportScope.run(context, read) : read()).then((r) => r.rows[0]!.n)
      }
      expect(await count(true), table).toBe(0)
      expect(await count(false), table).toBeGreaterThan(0)
    }
    const attempt = (statement: ReturnType<typeof sql>) =>
      supportScope
        .run(context, () => withSchool(app, p.h.a.id, ({ tx }) => tx.execute(statement)))
        .then(() => 'ok')
        .catch((e: unknown) => pgCode(e))
    // A view sees no row of these tables, so a DELETE or UPDATE finds nothing to touch; an INSERT is refused outright.
    const before = await p.one<{ a: number; b: number }>(
      `SELECT (SELECT count(*)::int FROM consent_events WHERE school_id = $1) AS a,
              (SELECT count(*)::int FROM data_requests WHERE school_id = $1 AND closed_at IS NULL) AS b`,
      [p.h.a.id],
    )
    await attempt(sql`DELETE FROM consent_events`)
    await attempt(sql`UPDATE data_requests SET status = 'rejected', closed_at = now()`)
    await attempt(sql`DELETE FROM privacy_exports`)
    expect(
      await p.one(
        `SELECT (SELECT count(*)::int FROM consent_events WHERE school_id = $1) AS a,
                (SELECT count(*)::int FROM data_requests WHERE school_id = $1 AND closed_at IS NULL) AS b`,
        [p.h.a.id],
      ),
    ).toEqual(before)
    expect((await p.one('SELECT 1 FROM privacy_exports WHERE school_id = $1', [p.h.a.id])).length).toBe(2)
    expect(
      await attempt(sql`INSERT INTO privacy_settings (school_id, officer_name) VALUES (${p.h.a.id}::uuid, 'x')`),
    ).toBe('42501')
  })
})
