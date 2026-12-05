// Support access ("view as school"; Prompt 33, BILL-5), end to end, written as the list of things someone would try.
// A support view must be: for exactly one school, read-only, time-boxed on the server's clock, revocable at once by
// the school, blind to secrets, never mistaken for a school session, and recorded in the school's own audit log.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { AuditPage } from '@shared/permissions'
import type { SupportEnterTicket, SupportGrantDto, SupportGrantList } from '@shared/support'
import { hashToken, newToken } from '../../auth/crypto'
import { createDatabase } from '../../db/pool'
import { SchoolScopeError, withSchool } from '../../db/school-scope'
import { declaredAccess } from '../../http/permission'
import { isAppOnlyPath } from '../../auth/middleware'
import { routeRegistrations } from '../../http/route-gates'
import { supportScope, type SupportContext } from '../../support/context'
import { SUPPORT_READABLE } from '../../support/readable'
import { Browser } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { loadPayrollFixture } from './leak/payroll-fixture'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'
import { messageLog, platformPeople, setState, type PlatformPeople } from './platform-harness'

let p: PeopleHarness
let pp: PlatformPeople
let supportUserId: string
let adminName: string

const GRANTS = '/api/platform/support/grants'
const ACCESS = '/api/v1/support/access'
const REASON = 'Ticket T-1001: the fee receipt total looks wrong'
const BREAK_GLASS_REASON = 'The school admin is locked out and asked us by phone to check their sign-in settings.'
const MIN = 60_000

type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

beforeAll(async () => {
  p = await createPeopleHarness()
  pp = await platformPeople(p.h)
  supportUserId = (await p.h.db.pool.query(`SELECT id FROM platform_users WHERE email = 'help@schoolos.test'`)).rows[0]
    .id
  adminName = (await p.h.db.pool.query(`SELECT name FROM users WHERE email = 'admin@people.example'`)).rows[0].name
}, 180_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

let keys = 0
const key = () => ({ headers: { 'idempotency-key': `00000000-0000-4000-a000-${String(++keys).padStart(12, '0')}` } })

/** A team member asks for access to a school. */
async function ask(who: Browser, schoolId: string, minutes = 30, reason = REASON) {
  return who.post<SupportGrantDto & Refusal>(GRANTS, { schoolId, reason, minutes }, key())
}

async function decide(person: Person, verb: 'grant' | 'decline' | 'revoke', id: string, minutes = 30) {
  const b = await p.as(person)
  return b.post<SupportGrantDto & Refusal>(`${ACCESS}/${verb}`, verb === 'grant' ? { id, minutes } : { id }, key())
}

/** The one-time code of an enter link. */
const codeOf = (ticket: SupportEnterTicket) => ticket.url.split('#code=')[1]!

async function enterLink(who: Browser, grantId: string) {
  return who.post<SupportEnterTicket & Refusal>(`${GRANTS}/${grantId}/enter`)
}

/** Redeems a code at a school's address in a fresh browser (the support view's own cookie jar). */
async function redeem(code: string, subdomain: string) {
  const browser = new Browser(p.h.app, subdomain)
  await browser.open()
  const reply = await browser.post<{ status: string } & Refusal>('/api/v1/auth/support/enter', { code })
  return { browser, reply }
}

/** A granted access at school A for the support user, entered: the support view's browser and the grant. */
async function openView(minutes = 30, who: Browser = pp.support) {
  const asked = await ask(who, p.h.a.id, minutes)
  expect(asked.status, JSON.stringify(asked.body)).toBe(201)
  expect((await decide('admin', 'grant', asked.body.id, minutes)).status).toBe(200)
  const link = await enterLink(who, asked.body.id)
  expect(link.status, JSON.stringify(link.body)).toBe(201)
  const { browser, reply } = await redeem(codeOf(link.body), p.h.a.subdomain)
  expect(reply.status, JSON.stringify(reply.body)).toBe(200)
  return { view: browser, grantId: asked.body.id }
}

/** Ends whatever the team members have open at a school, so each test starts clean. */
async function endAll() {
  for (const who of [pp.support, pp.owner]) {
    const list = await who.get<SupportGrantList>(GRANTS)
    for (const g of list.body.grants.filter((g) => g.status === 'pending' || g.status === 'active')) {
      await who.post(`${GRANTS}/${g.id}/end`, undefined, key())
    }
  }
}

async function audits(schoolId: string, action?: string) {
  const { rows } = await p.h.db.pool.query<{
    action: string
    actor_type: string
    actor_id: string | null
    entity_id: string | null
    after: Record<string, unknown> | null
  }>(
    `SELECT action, actor_type, actor_id, entity_id, after FROM audit_log
      WHERE school_id = $1 AND action LIKE 'support.%' ${action ? 'AND action = $2' : ''} ORDER BY occurred_at, id`,
    action ? [schoolId, action] : [schoolId],
  )
  return rows
}

const count = async (query: string, values: unknown[] = []) =>
  (await p.h.db.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${query}`, values)).rows[0]!.n

describe('consent: a team member asks, the school admin decides', { timeout: 120_000 }, () => {
  it('the hand-off link is never built from a request header that names another site (Prompt 36)', async () => {
    await endAll()
    const asked = await ask(pp.support, p.h.a.id, 30)
    expect((await decide('admin', 'grant', asked.body.id, 30)).status).toBe(200)
    // sec-fetch-site lets the request past the Origin check, as if a browser said so; the Origin itself is foreign.
    const link = await pp.support.post<SupportEnterTicket>(`${GRANTS}/${asked.body.id}/enter`, undefined, {
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
    })
    expect(link.status, JSON.stringify(link.body)).toBe(201)
    expect(link.body.url).not.toContain('evil.example')
    await endAll()
  })

  it('asking gives nothing by itself: the school sees who and why, and the request is in both audit logs', async () => {
    await endAll()
    const asked = await ask(pp.support, p.h.a.id, 30)
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect(asked.body).toMatchObject({ kind: 'consent', status: 'pending', reason: REASON, expiresAt: null })
    expect(asked.body.requestedBy).toMatchObject({ name: 'Support', role: 'support' })

    // Not usable until the school says yes.
    const early = await enterLink(pp.support, asked.body.id)
    expect(early.status).toBe(409)

    const admin = await p.as('admin')
    const seen = await admin.get<SupportGrantList>(ACCESS)
    expect(seen.status).toBe(200)
    expect(seen.body.grants.find((g) => g.id === asked.body.id)).toMatchObject({ status: 'pending', reason: REASON })
    // The school never learns which other schools were asked: only its own rows.
    expect(seen.body.grants.every((g) => g.school === undefined)).toBe(true)

    const bell = await p.h.db.pool.query(
      `SELECT n.title_key, n.title_vars, n.link FROM notifications n JOIN users u ON u.id = n.user_id
        WHERE n.school_id = $1 AND u.email = 'admin@people.example' AND n.title_key = 'notice.supportRequest'
          AND n.params ->> 'grantId' = $2`,
      [p.h.a.id, asked.body.id],
    )
    expect(bell.rows).toEqual([
      { title_key: 'notice.supportRequest', title_vars: { name: 'Support' }, link: '/admin/settings?section=support' },
    ])
    const logged = (await audits(p.h.a.id, 'support.access_requested')).at(-1)!
    expect(logged).toMatchObject({ actor_type: 'platform', actor_id: supportUserId, entity_id: asked.body.id })
    expect(logged.after).toMatchObject({ supportUser: 'Support', minutes: 30, reason: REASON })
    expect(
      await count(`platform_audit WHERE action = 'support.access_requested' AND entity_id = $1`, [asked.body.id]),
    ).toBe(1)
    // Nothing of it in another school's log.
    expect(await audits(p.h.b.id)).toEqual([])
  })

  it('only the school’s admin decides: nobody else at the school, no other school, and never the platform', async () => {
    await endAll()
    const asked = await ask(pp.support, p.h.a.id)
    const id = asked.body.id
    for (const person of ['principal', 'teacher', 'accountant', 'counsellor', 'frontOffice'] as const) {
      expect((await decide(person, 'grant', id)).status, person).toBe(403)
      expect((await (await p.as(person)).get(ACCESS)).status, person).toBe(403)
    }
    const parent = await p.asParent()
    expect((await parent.post(`${ACCESS}/grant`, { id, minutes: 30 }, key())).status).toBe(403)
    // Another school's admin: the grant is not there at all.
    expect((await decide('adminB', 'grant', id)).status).toBe(404)
    expect((await decide('adminB', 'revoke', id)).status).toBe(404)
    // The platform console has no route that grants, and its database role may not write a decision.
    for (const who of [pp.support, pp.owner]) {
      expect((await who.post(`${ACCESS}/grant`, { id, minutes: 30 }, key())).status).toBe(401)
    }
    const error = await p.h.db.platformPool
      .query(
        `UPDATE support_grants SET decision = 'granted', decided_at = now(), granted_minutes = 30,
                expires_at = now() + interval '30 minutes' WHERE id = $1`,
        [id],
      )
      .catch((e: unknown) => e)
    expect(pgCode(error)).toBe('42501')
    expect((await enterLink(pp.support, id)).status).toBe(409)

    // Sizes: 15, 30 or 60 minutes, nothing else.
    expect((await decide('admin', 'grant', id, 45)).status).toBe(400)
    expect((await decide('admin', 'grant', id, 120)).status).toBe(400)
    const granted = await decide('admin', 'grant', id, 15)
    expect(granted.status, JSON.stringify(granted.body)).toBe(200)
    expect(granted.body).toMatchObject({ status: 'active', grantedMinutes: 15, decidedBy: adminName })
    expect(Date.parse(granted.body.expiresAt!) - p.h.runtime.clock.now().getTime()).toBe(15 * MIN)
    // Decided once: not again, not differently, not longer.
    expect((await decide('admin', 'grant', id, 60)).status).toBe(409)
    expect((await decide('admin', 'decline', id)).status).toBe(409)
  })

  it('a declined, withdrawn or unanswered request can never be used', async () => {
    await endAll()
    const declined = await ask(pp.support, p.h.a.id)
    expect((await decide('admin', 'decline', declined.body.id)).body.status).toBe('declined')
    expect((await enterLink(pp.support, declined.body.id)).status).toBe(409)

    const withdrawn = await ask(pp.support, p.h.a.id)
    const ended = await pp.support.post<SupportGrantDto>(`${GRANTS}/${withdrawn.body.id}/end`, undefined, key())
    expect(ended.body.status).toBe('withdrawn')
    expect((await decide('admin', 'grant', withdrawn.body.id)).status).toBe(409)

    // Asked 25 hours ago and never answered (written directly: the sessions here don't live that long).
    const asked = new Date(p.h.runtime.clock.now().getTime() - 25 * 60 * MIN).toISOString()
    const stale = (
      await p.h.db.pool.query<{ id: string }>(
        `INSERT INTO support_grants (id, school_id, kind, requested_by, requested_by_name, requested_by_role, reason,
                                     requested_minutes, requested_at, request_expires_at)
         VALUES (gen_random_uuid(), $1, 'consent', $2, 'Support', 'support', $3, 30, $4::timestamptz,
                 $4::timestamptz + interval '24 hours' - interval '1 second') RETURNING id`,
        [p.h.a.id, supportUserId, REASON, asked],
      )
    ).rows[0]!.id
    expect((await decide('admin', 'grant', stale)).status).toBe(409)
    const list = await (await p.as('admin')).get<SupportGrantList>(ACCESS)
    expect(list.body.grants.find((g) => g.id === stale)!.status).toBe('lapsed')
    expect((await enterLink(pp.support, stale)).status).toBe(409)
  })

  it('asking has rules: a reason, a real open school, one open request at a time', async () => {
    await endAll()
    expect((await ask(pp.support, p.h.a.id, 30, 'short')).status).toBe(400)
    expect((await ask(pp.support, p.h.a.id, 45)).status).toBe(400)
    expect((await ask(pp.support, '00000000-0000-4000-8000-00000000dead')).status).toBe(404)
    await setState(p.h, p.h.c.id, 'draft')
    expect((await ask(pp.support, p.h.c.id)).status).toBe(409)
    await setState(p.h, p.h.c.id, 'live')
    expect((await ask(pp.support, p.h.a.id)).status).toBe(201)
    const again = await ask(pp.support, p.h.a.id)
    expect(again.status).toBe(409)
    // A school user can't ask, list or enter anything on the platform side.
    const admin = await p.as('admin')
    expect((await admin.post(GRANTS, { schoolId: p.h.a.id, reason: REASON, minutes: 30 }, key())).status).toBe(401)
    expect((await admin.get(GRANTS)).status).toBe(401)
  })
})

describe('the support view', { timeout: 180_000 }, () => {
  it('reads the school as its office does, says who it is, and every request is in the school’s audit log first', async () => {
    await endAll()
    const { view, grantId } = await openView(30)
    const me = await view.get<MeResponse>('/api/v1/me')
    expect(me.status).toBe(200)
    expect(me.body.support).toMatchObject({
      grantId,
      kind: 'consent',
      name: 'Support',
      reason: REASON,
      grantedBy: adminName,
    })
    expect(me.body.user).toEqual({ id: supportUserId, name: 'Support', phone: null, email: null })
    expect(me.body.school.subdomain).toBe(p.h.a.subdomain)
    // View and nothing else: no edit or approve level anywhere, no fixed action beyond the read-only settings.
    expect(Object.values(me.body.permissions.modules).every((levels) => levels!.join() === 'view')).toBe(true)
    expect(me.body.permissions.actions.sort()).toEqual(
      ['audit.view', 'dashboard.view', 'handover.view', 'settings.permissions.view', 'settings.school.view'].sort(),
    )
    expect(me.body.permissions.fields).toEqual({
      salaries: false,
      fee_dues: true,
      guardian_phones: false,
      health_notes: false,
    })

    const before = (await audits(p.h.a.id, 'support.view')).length
    const students = await view.get<{ items: { id: string }[] }>('/api/v1/students')
    expect(students.status, JSON.stringify(students.body)).toBe(200)
    expect(students.body.items.length).toBeGreaterThan(0)
    const one = await view.get(`/api/v1/students/${students.body.items[0]!.id}`)
    expect(one.status).toBe(200)

    const views = (await audits(p.h.a.id, 'support.view')).slice(before)
    expect(views.map((v) => v.after!.request)).toEqual(['GET /api/v1/students', 'GET /api/v1/students/:id'])
    expect(views[1]).toMatchObject({ actor_type: 'platform', actor_id: supportUserId, entity_id: grantId })
    expect(views[1]!.after).toMatchObject({
      supportUser: 'Support',
      onBehalfOf: adminName,
      breakGlass: false,
      path: `/api/v1/students/${students.body.items[0]!.id}`,
    })
    expect((await audits(p.h.a.id, 'support.view_started')).at(-1)).toMatchObject({ entity_id: grantId })

    // The school's admin reads it in Settings → Audit log, with the team member named.
    const admin = await p.as('admin')
    const log = await admin.get<AuditPage>('/api/v1/audit?action=support.view&limit=5')
    expect(log.status).toBe(200)
    expect(log.body.entries[0]).toMatchObject({
      action: 'support.view',
      actor: { type: 'platform', id: supportUserId, name: 'Support' },
      entityType: 'support_access',
      entityId: grantId,
    })
    // And what the school granted is there as its own person's act.
    const grantedEntry = await admin.get<AuditPage>('/api/v1/audit?action=support.access_granted&limit=1')
    expect(grantedEntry.body.entries[0]!.actor).toMatchObject({ type: 'user', name: adminName })
    await endAll()
  })

  it('every route on the allowlist answers; every other GET is refused; no secret is in anything it can read', async () => {
    await endAll()
    // Secrets and private records in school A, so their absence below means something.
    const { rows: someone } = await p.h.db.pool.query<{ id: string }>(
      'SELECT id FROM students WHERE school_id = $1 ORDER BY id LIMIT 1',
      [p.h.a.id],
    )
    const studentId = someone[0]!.id
    await p.h.db.pool.query(
      `INSERT INTO gateway_accounts (id, school_id, mode, provider, key_id, key_secret_sealed, webhook_secret_sealed,
                                     webhook_token, updated_by_name)
       VALUES (gen_random_uuid(), $1, 'test', 'razorpay', 'rzp_test_SUPPORTATTACK01', 'v1:0badc0de:sealedkeysecret',
               'v1:0badc0de:sealedwebhooksecret', 'whtok_SUPPORTATTACK_0123456789abcdefghij', 'Seed')
       ON CONFLICT DO NOTHING`,
      [p.h.a.id],
    )
    const { view, grantId } = await openView(60)
    const sample = async (query: string) =>
      (await p.h.db.pool.query<{ id: string }>(query, [p.h.a.id])).rows[0]?.id ?? '00000000-0000-4000-8000-000000000001'
    const ids: Record<string, string> = {
      'sections/:id': await sample('SELECT id FROM sections WHERE school_id = $1 LIMIT 1'),
      'students/:id': studentId,
      'accounts/:studentId': studentId,
      'staff/:id': await sample('SELECT id FROM staff WHERE school_id = $1 LIMIT 1'),
      'teachers/:id': await sample('SELECT id FROM staff WHERE school_id = $1 LIMIT 1'),
    }
    const fill = (route: string) =>
      route
        .replace(/([a-z-]+)\/:([a-zA-Z]+)/g, (whole) => {
          const [name] = whole.split('/:')
          const known = ids[whole]
          return `${name}/${known ?? '00000000-0000-4000-8000-000000000001'}`
        })
        .replace('/attendance/sections/', '/attendance/sections/')

    const gets = routeRegistrations(p.h.app.routes).filter((r) => r.method === 'GET' && r.path.startsWith('/api/v1/'))
    const bodies: string[] = []
    const failures: string[] = []
    for (const r of gets) {
      const access = declaredAccess(r.handlers[0])
      const name = `GET ${r.path}`
      const reply = await view.get<Refusal>(fill(r.path))
      if (access === 'public') continue
      if (SUPPORT_READABLE.has(name)) {
        // 200, or 400/404 where this synthetic school has no such record or the route wants a query: the request got
        // past the gate either way. Never a sign-in or permission refusal, never a crash.
        if (![200, 400, 404].includes(reply.status))
          failures.push(`${name}: ${reply.status} ${JSON.stringify(reply.body)}`)
        if (reply.status === 200) bodies.push(JSON.stringify(reply.body))
      } else if (reply.status !== 403 || reply.body.error.code !== 'support_not_allowed') {
        failures.push(`${name} (not on the allowlist): ${reply.status} ${JSON.stringify(reply.body).slice(0, 200)}`)
      }
    }
    expect(failures).toEqual([])
    expect(bodies.length).toBeGreaterThan(25)
    // The refusals are in the school's log too.
    expect(
      (await audits(p.h.a.id, 'support.view_refused')).filter((a) => a.entity_id === grantId).length,
    ).toBeGreaterThan(20)

    const all = bodies.join('\n')
    // Shapes of secrets: password hashes, sealed secrets, anything named like one.
    expect(all).not.toMatch(/\$scrypt\$/)
    expect(all).not.toMatch(/v1:[0-9a-f]{8}:/)
    expect(all).not.toMatch(/"[^"]*(password|secret|token_?hash|totp|webhook_?token|key_?secret)[^"]*"\s*:/i)
    // The actual values in the database.
    const { rows: secrets } = await p.h.db.pool.query<{ v: string }>(`
      SELECT password_hash AS v FROM user_credentials WHERE password_hash IS NOT NULL
      UNION ALL SELECT totp_secret FROM user_credentials WHERE totp_secret IS NOT NULL
      UNION ALL SELECT encode(token_hash, 'hex') FROM sessions
      UNION ALL SELECT encode(token_hash, 'base64') FROM sessions
      UNION ALL SELECT password_hash FROM platform_users
      UNION ALL SELECT totp_secret FROM platform_users
      UNION ALL SELECT key_secret_sealed FROM gateway_accounts
      UNION ALL SELECT webhook_secret_sealed FROM gateway_accounts
      UNION ALL SELECT webhook_token FROM gateway_accounts
      UNION ALL SELECT key_id FROM gateway_accounts`)
    expect(secrets.length).toBeGreaterThan(10)
    for (const { v } of secrets) expect(all.includes(v), `a secret value appears: ${v.slice(0, 12)}…`).toBe(false)
    // Guardian phones are hidden from a support view (its field rules), as in the student list it just read.
    const { rows: phones } = await p.h.db.pool.query<{ phone: string }>(
      'SELECT phone FROM guardians WHERE school_id = $1',
      [p.h.a.id],
    )
    for (const { phone } of phones) expect(all.includes(phone), 'a guardian phone appears').toBe(false)
    // And so is every other contact detail and identity number, by the mask every answer passes through: staff
    // phones and emails, the school's own, students' APAAR ids.
    const { rows: contacts } = await p.h.db.pool.query<{ v: string }>(
      `SELECT phone AS v FROM staff WHERE school_id = $1 AND phone IS NOT NULL
       UNION SELECT email FROM staff WHERE school_id = $1 AND email IS NOT NULL
       UNION SELECT email FROM guardians WHERE school_id = $1 AND email IS NOT NULL
       UNION SELECT apaar_id FROM students WHERE school_id = $1 AND apaar_id IS NOT NULL`,
      [p.h.a.id],
    )
    expect(contacts.length).toBeGreaterThan(3)
    for (const { v } of contacts)
      expect(all.includes(v), `a contact or identity value appears: ${v.slice(0, 4)}…`).toBe(false)
    expect(all).toContain('••••')
    await endAll()
  })

  it('never writes: every write route answers 403 support_read_only, and nothing changes', async () => {
    await endAll()
    const { view, grantId } = await openView(60)
    const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
    const writes = [
      ...new Set(
        routeRegistrations(p.h.app.routes)
          // The native app's own routes are served on the API host only (404 here), where no support view exists.
          .filter((r) => WRITE.has(r.method) && r.path.startsWith('/api/v1/') && !isAppOnlyPath(r.path))
          .map((r) => `${r.method} ${r.path}`),
      ),
    ].filter((r) => r !== 'POST /api/v1/auth/support/exit' && r !== 'POST /api/v1/auth/support/enter')
    // The ones named in the brief are really among them.
    expect(writes).toEqual(
      expect.arrayContaining([
        'POST /api/v1/fees/counter/collect',
        'POST /api/v1/attendance/registers',
        'PUT /api/v1/exam-papers/:id/marks',
        'POST /api/v1/hr/leave/requests/:id/decision',
        'POST /api/v1/circulars',
        'POST /api/v1/circulars/:id/send-now',
        'PUT /api/v1/settings/profile',
        'PUT /api/v1/settings/permissions',
        'PUT /api/v1/settings/modules',
        'PUT /api/v1/settings/menus',
        'POST /api/v1/auth/invites',
        'POST /api/v1/auth/switch-role',
        'POST /api/v1/fees/exports',
        'POST /api/v1/reports/exports',
        'POST /api/v1/fees/refunds',
        'POST /api/v1/support/access/grant',
        'POST /api/v1/support/access/revoke',
        // Prompt 34: the student lifecycle and the year rollover are the school's own to do, never a view's.
        'POST /api/v1/students/:id/withdraw',
        'POST /api/v1/students/:id/reinstate',
        'POST /api/v1/students/:id/certificates',
        'POST /api/v1/rollover/prepare',
        'POST /api/v1/rollover/fee-structures/copy',
        'PUT /api/v1/rollover/decisions',
        'POST /api/v1/rollover/commit',
      ]),
    )
    const tables = ['students', 'audit_log', 'notifications', 'message_log', 'idempotency_keys', 'sessions']
    const snapshot = async () =>
      Object.fromEntries(
        await Promise.all(
          tables.map(async (t) => [
            t,
            await count(t === 'audit_log' ? `audit_log WHERE action NOT LIKE 'support.%'` : t),
          ]),
        ),
      )
    const before = await snapshot()
    const refusedBefore = (await audits(p.h.a.id, 'support.write_refused')).length
    for (const route of writes) {
      const [method, path] = route.split(' ') as [string, string]
      const url = path.replaceAll(/:[a-zA-Z]+/g, '00000000-0000-4000-8000-000000000001')
      const reply = await view.request<Refusal>(method, url, { anything: true }, key())
      expect(reply.status, route).toBe(403)
      expect(reply.body.error.code, route).toBe('support_read_only')
    }
    expect(await snapshot()).toEqual(before)
    // Each attempt is in the school's audit log.
    const refused = (await audits(p.h.a.id, 'support.write_refused')).slice(refusedBefore)
    expect(refused.length).toBe(writes.length)
    expect(refused.every((r) => r.entity_id === grantId && r.actor_id === supportUserId)).toBe(true)
    // A sign-out of the school session's kind is a write too; the view is still there afterwards.
    expect((await view.get('/api/v1/me')).status).toBe(200)
    await endAll()
  })

  it('pay is out of reach: no salary, payslip, loan, bank account or transfer sheet, by any route or query', async () => {
    await endAll()
    await loadPayrollFixture(p.h.db.pool, p.h.a.id)
    await p.h.db.pool.query(`UPDATE staff SET basic_pay_paise = 4321000 WHERE school_id = $1`, [p.h.a.id])
    const { view, grantId } = await openView(60)
    const routes = routeRegistrations(p.h.app.routes).filter((r) => r.path.startsWith('/api/v1/payroll'))
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(
      expect.arrayContaining([
        'GET /api/v1/payroll/runs',
        'GET /api/v1/payroll/runs/:id',
        'GET /api/v1/payroll/payslips',
        'GET /api/v1/payroll/payslips/me',
        'GET /api/v1/payroll/payslips/:id',
        'GET /api/v1/payroll/structures',
        'GET /api/v1/payroll/bank-accounts',
        'GET /api/v1/payroll/loans',
        'POST /api/v1/payroll/bank-accounts/:staffId/reveal',
        'POST /api/v1/payroll/exports/bank-file',
      ]),
    )
    const staffId = (
      await p.h.db.pool.query('SELECT staff_id FROM staff_bank_accounts WHERE school_id = $1', [p.h.a.id])
    ).rows[0].staff_id as string
    const payslipId = (await p.h.db.pool.query('SELECT id FROM payslips WHERE school_id = $1', [p.h.a.id])).rows[0]
      .id as string
    for (const r of routes) {
      const url = r.path
        .replace(':staffId', staffId)
        .replace('/payslips/:id', `/payslips/${payslipId}`)
        .replaceAll(/:[a-zA-Z]+/g, '00000000-0000-4000-8000-000000000001')
      const reply = await view.request<Refusal>(r.method, url, r.method === 'GET' ? undefined : {}, key())
      expect(reply.status, `${r.method} ${r.path}`).toBe(403)
      expect(reply.body.error.code, `${r.method} ${r.path}`).toBe(
        r.method === 'GET' ? 'support_not_allowed' : 'support_read_only',
      )
    }
    // What it may read about staff carries no pay: the salaries rule is off for a support view.
    const list = await view.get('/api/v1/staff')
    const one = await view.get(`/api/v1/staff/${staffId}`)
    expect(list.status).toBe(200)
    expect(one.status).toBe(200)
    const text = JSON.stringify([list.body, one.body, (await view.get('/api/v1/dashboard/school')).body])
    expect(text).not.toMatch(/basicPay|salary|payslip|accountNumber|account_sealed|ifsc/i)
    for (const value of ['4321000', '3000000', '2800000', 'only-this-school-may-read-it', 'LEAK0000001', 'Leak Bank']) {
      expect(text.includes(value), value).toBe(false)
    }
    // The school's own admin, for contrast, does see the pay it is allowed to.
    const admin = await p.as('admin')
    expect(JSON.stringify((await admin.get(`/api/v1/staff/${staffId}`)).body)).toContain('4321000')
    // And in the database a support view's transaction sees no row of any pay table.
    const app = createDatabase(p.h.db.appPool)
    const context: SupportContext = {
      sessionId: '00000000-0000-4000-8000-000000000001',
      grantId,
      schoolId: p.h.a.id,
      platformUserId: supportUserId,
      name: 'Support',
      kind: 'consent',
      reason: REASON,
      grantedBy: adminName,
      expiresAt: new Date(p.h.runtime.clock.now().getTime() + 30 * MIN),
    }
    for (const table of [
      'salary_templates',
      'salary_template_versions',
      'staff_salary_structures',
      'staff_bank_accounts',
      'staff_loans',
      'payroll_adjustments',
      'payroll_runs',
      'payslips',
      'payslip_lines',
    ]) {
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
    await endAll()
  })

  it('is read-only in the database too, and blind to the secret tables, whatever route was reached', async () => {
    await endAll()
    const { grantId } = await openView(30)
    const app = createDatabase(p.h.db.appPool)
    const context: SupportContext = {
      sessionId: '00000000-0000-4000-8000-000000000001',
      grantId,
      schoolId: p.h.a.id,
      platformUserId: supportUserId,
      name: 'Support',
      kind: 'consent',
      reason: REASON,
      grantedBy: adminName,
      expiresAt: new Date(p.h.runtime.clock.now().getTime() + 30 * MIN),
    }
    await p.h.db.pool.query(
      `INSERT INTO student_health (school_id, student_id, allergies)
       SELECT school_id, id, 'Peanuts' FROM students WHERE school_id = $1 ORDER BY id LIMIT 1
       ON CONFLICT DO NOTHING`,
      [p.h.a.id],
    )
    const attempt = (statement: ReturnType<typeof sql>) =>
      supportScope
        .run(context, () => withSchool(app, p.h.a.id, ({ tx }) => tx.execute(statement)))
        .then((r) => ({ rows: r.rows as Record<string, unknown>[], rowCount: r.rowCount }))
        .catch((e: unknown) => ({ error: pgCode(e) }))
    // Reads work.
    expect(await attempt(sql`SELECT count(*)::int AS n FROM students`)).toMatchObject({ rows: [{ n: 4 }] })
    // No write to any school table: refused by the policies of 0006, which now also ask whether this is a support view.
    expect(await attempt(sql`UPDATE students SET house = 'Red'`)).toEqual({ error: '42501' })
    expect(await attempt(sql`UPDATE schools SET name = 'Changed'`)).toEqual({ error: '42501' })
    expect(
      await attempt(
        sql`INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
            SELECT gen_random_uuid(), school_id, id, '2026-12-25', '2026-12-25', 'X', 'holiday' FROM academic_years LIMIT 1`,
      ),
    ).toEqual({ error: '42501' })
    expect(await attempt(sql`DELETE FROM student_guardians`)).toMatchObject({ rowCount: 0 })
    // It can't touch a grant (give itself more time, answer a request), or write an audit entry as anyone.
    expect(
      await attempt(sql`UPDATE support_grants SET expires_at = expires_at + interval '1 hour' WHERE id = ${grantId}`),
    ).toMatchObject({ rowCount: 0 })
    expect(
      await attempt(
        sql`INSERT INTO audit_log (id, school_id, actor_type, action, entity_type)
            VALUES (gen_random_uuid(), ${p.h.a.id}, 'system', 'support.view', 'support_access')`,
      ),
    ).toEqual({ error: '42501' })
    expect(
      await attempt(
        sql`INSERT INTO audit_log (id, school_id, actor_type, actor_id, action, entity_type)
            VALUES (gen_random_uuid(), ${p.h.a.id}, 'platform', ${supportUserId}, 'support.view', 'support_access')`,
      ),
    ).toEqual({ error: '42501' })
    // The secret and most private tables show it no row; the school itself still sees them.
    for (const table of [
      'gateway_accounts',
      'student_health',
      'staff_invites',
      'push_subscriptions',
      'push_devices',
      'thread_messages',
    ]) {
      const seen = await attempt(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`)
      expect(seen, table).toMatchObject({ rows: [{ n: 0 }] })
    }
    const own = await withSchool(app, p.h.a.id, ({ tx }) =>
      tx.execute<{ g: number; h: number }>(
        sql`SELECT (SELECT count(*)::int FROM gateway_accounts) AS g, (SELECT count(*)::int FROM student_health) AS h`,
      ),
    )
    expect(own.rows[0]!.g).toBeGreaterThan(0)
    expect(own.rows[0]!.h).toBeGreaterThan(0)
    // Another school's transaction is refused before it starts, and nobody of the school is acted for.
    await expect(supportScope.run(context, () => withSchool(app, p.h.b.id, async () => 1))).rejects.toThrow(
      SchoolScopeError,
    )
    await expect(
      supportScope.run(context, () =>
        withSchool(app, p.h.a.id, async () => 1, { userId: '00000000-0000-4000-8000-000000000001', role: 'admin' }),
      ),
    ).rejects.toThrow(SchoolScopeError)
    await endAll()
  })
})

describe('one school only', { timeout: 120_000 }, () => {
  it('a view of school A reads nothing of school B: not by address, not by id, not with a forged cookie', async () => {
    await endAll()
    const { view } = await openView(30)
    // School B's records by id, from school A's view: not there.
    const { rows } = await p.h.db.pool.query<{ id: string }>('SELECT id FROM students WHERE school_id = $1 LIMIT 1', [
      p.h.b.id,
    ])
    expect((await view.get(`/api/v1/students/${rows[0]!.id}`)).status).toBe(404)
    const names = await p.h.db.pool.query<{ first_name: string }>(
      'SELECT DISTINCT first_name FROM students WHERE school_id = $1 AND first_name NOT IN (SELECT first_name FROM students WHERE school_id = $2)',
      [p.h.b.id, p.h.a.id],
    )
    const list = JSON.stringify((await view.get('/api/v1/students')).body)
    for (const { first_name } of names.rows) expect(list.includes(`"${first_name}"`), first_name).toBe(false)

    // The same cookie at school B's address is nobody: refused, and dropped.
    const cookie = view.cookies.get('sos_support')!
    const atB = new Browser(p.h.app, p.h.b.subdomain)
    await atB.open()
    atB.cookies.set('sos_support', cookie)
    const refused = await atB.get<Refusal>('/api/v1/students')
    expect(refused.status).toBe(401)
    expect(refused.body.error.code).toBe('support_ended')
    expect(atB.cookies.get('sos_support') ?? '').toBe('')
    // Pointing the cookie's school at B (same token) finds nothing: the session is looked for inside that school.
    const token = cookie.split('.')[1]!
    for (const forged of [
      `${p.h.b.id}.${token}`,
      `${p.h.a.id}.${newToken()}`,
      `${p.h.b.id}.${newToken()}`,
      token,
      'x',
    ]) {
      const b = new Browser(p.h.app, p.h.b.subdomain)
      await b.open()
      b.cookies.set('sos_support', forged)
      expect((await b.get('/api/v1/students')).status, forged.slice(0, 8)).toBe(401)
      const a = new Browser(p.h.app, p.h.a.subdomain)
      await a.open()
      a.cookies.set('sos_support', forged)
      if (forged !== cookie) expect((await a.get('/api/v1/students')).status, forged.slice(0, 8)).toBe(401)
    }
    // The view still works where it belongs.
    expect((await view.get('/api/v1/students')).status).toBe(200)
    await endAll()
  })

  it('a code for school A can’t be redeemed at school B, a code works once, and only for a minute', async () => {
    await endAll()
    const asked = await ask(pp.support, p.h.a.id)
    await decide('admin', 'grant', asked.body.id)

    const first = await enterLink(pp.support, asked.body.id)
    const atB = await redeem(codeOf(first.body), p.h.b.subdomain)
    expect(atB.reply.status).toBe(401)
    expect(atB.browser.cookies.get('sos_support') ?? '').toBe('')
    // That attempt burned the code.
    expect((await redeem(codeOf(first.body), p.h.a.subdomain)).reply.status).toBe(401)

    const second = await enterLink(pp.support, asked.body.id)
    const good = await redeem(codeOf(second.body), p.h.a.subdomain)
    expect(good.reply.status).toBe(200)
    expect((await redeem(codeOf(second.body), p.h.a.subdomain)).reply.status).toBe(401) // replayed
    expect((await good.browser.get('/api/v1/students')).status).toBe(200)

    // A new link cancels the earlier session; a link not used within a minute is dead.
    const third = await enterLink(pp.support, asked.body.id)
    expect((await good.browser.get('/api/v1/students')).status).toBe(401)
    p.h.runtime.clock.advance(61_000)
    expect((await redeem(codeOf(third.body), p.h.a.subdomain)).reply.status).toBe(401)

    // Codes are not guessable and not stored in the clear.
    const { rows } = await p.h.db.pool.query<{ code_hash: Buffer | null; token_hash: Buffer | null }>(
      'SELECT code_hash, token_hash FROM support_sessions WHERE grant_id = $1',
      [asked.body.id],
    )
    const raw = [codeOf(first.body), codeOf(second.body), codeOf(third.body)].map((c) => c.split('.')[1]!)
    for (const row of rows) {
      for (const secret of raw) {
        expect(row.code_hash?.toString('utf8') === secret).toBe(false)
        expect(row.token_hash?.equals(hashToken(secret)) ?? false).toBe(false) // the cookie token is a new secret
      }
    }
    expect((await redeem(`${p.h.a.id}.${newToken()}`, p.h.a.subdomain)).reply.status).toBe(401)
    expect((await redeem('not-a-code', p.h.a.subdomain)).reply.status).toBe(400)
    await endAll()
  })

  it('only the person it was given to can use a grant; a grant id from elsewhere opens nothing', async () => {
    await endAll()
    const asked = await ask(pp.support, p.h.a.id)
    await decide('admin', 'grant', asked.body.id)
    // The owner can end it, never use it.
    expect((await enterLink(pp.owner, asked.body.id)).status).toBe(403)
    expect((await enterLink(pp.support, '00000000-0000-4000-8000-00000000dead')).status).toBe(404)
    // The database refuses a session row for someone else's grant, for a grant that isn't live, or without a code.
    const insert = (grantId: string, user: string) =>
      p.h.db.platformPool
        .query(
          `INSERT INTO support_sessions (id, school_id, grant_id, platform_user_id, code_hash, code_expires_at, created_at, expires_at)
           SELECT gen_random_uuid(), g.school_id, g.id, $2, sha256('x'::bytea), g.decided_at + interval '1 minute',
                  g.decided_at, g.expires_at FROM support_grants g WHERE g.id = $1`,
          [grantId, user],
        )
        .catch((e: unknown) => e)
    expect(pgCode(await insert(asked.body.id, pp.ownerId))).toBe('42501')
    const ended = await pp.owner.post<SupportGrantDto>(`${GRANTS}/${asked.body.id}/end`, undefined, key())
    expect(ended.body.status).toBe('ended')
    expect(pgCode(await insert(asked.body.id, supportUserId))).toBe('42501')
    // And app_user (a school's connection) can't mint a grant or a session at all.
    const asSchool = (statement: string) =>
      p.h.db.appPool
        .query(`SELECT set_config('app.school_id', $1, false)`, [p.h.a.id])
        .then(() => p.h.db.appPool.query(statement).catch((e: unknown) => e))
    expect(
      pgCode(
        await asSchool(
          `INSERT INTO support_grants (id, school_id, kind, requested_by, requested_by_name, requested_by_role, reason,
                                       requested_minutes, requested_at, request_expires_at)
           SELECT gen_random_uuid(), '${p.h.a.id}', 'consent', '${supportUserId}', 'Support', 'support',
                  'made up by the school side', 30, now(), now() + interval '1 hour'`,
        ),
      ),
    ).toBe('42501')
  })
})

describe('time-boxed and revocable', { timeout: 120_000 }, () => {
  it('ends on the server’s clock: one second before, it reads; at the end, nothing', async () => {
    await endAll()
    const { view, grantId } = await openView(15)
    p.h.runtime.clock.advance(15 * MIN - 1000)
    expect((await view.get('/api/v1/students')).status).toBe(200)
    p.h.runtime.clock.advance(1000)
    const after = await view.get<Refusal>('/api/v1/students')
    expect(after.status).toBe(401)
    expect(after.body.error.code).toBe('support_ended')
    expect((await view.get('/api/v1/me')).status).toBe(401)
    // It can't be opened again, and both sides show it as over.
    expect((await enterLink(pp.support, grantId)).status).toBe(409)
    const school = await (await p.as('admin')).get<SupportGrantList>(ACCESS)
    expect(school.body.grants.find((g) => g.id === grantId)!.status).toBe('expired')
    const platform = await pp.support.get<SupportGrantList>(GRANTS)
    expect(platform.body.grants.find((g) => g.id === grantId)!.status).toBe('expired')
  })

  it('the database refuses any grant longer than 60 minutes, or one made longer afterwards', async () => {
    await endAll()
    const asked = await ask(pp.support, p.h.a.id, 60)
    const id = asked.body.id
    const asSchool = async (statement: string, values: unknown[]) => {
      const client = await p.h.db.appPool.connect()
      try {
        await client.query('BEGIN')
        await client.query(`SELECT set_config('app.school_id', $1, true)`, [p.h.a.id])
        const result = await client.query(statement, values).catch((e: unknown) => e)
        await client.query('ROLLBACK')
        return result
      } finally {
        client.release()
      }
    }
    const admin = (await p.h.db.pool.query(`SELECT id FROM users WHERE email = 'admin@people.example'`)).rows[0].id
    const grant = (minutes: number, claimed: number) =>
      asSchool(
        `UPDATE support_grants SET decision = 'granted', decided_at = requested_at, decided_by = $2,
                decided_by_name = 'Admin', granted_minutes = $4,
                expires_at = requested_at + make_interval(mins => $3) WHERE id = $1`,
        [id, admin, minutes, claimed],
      )
    expect(pgCode(await grant(61, 61))).toBe('23514')
    expect(pgCode(await grant(600, 60))).toBe('23514')
    expect((await decide('admin', 'grant', id, 60)).status).toBe(200)
    expect(
      pgCode(
        await asSchool(`UPDATE support_grants SET expires_at = expires_at + interval '1 minute' WHERE id = $1`, [id]),
      ),
    ).toBe('23001')
    expect(
      pgCode(
        await asSchool(
          `UPDATE support_grants SET decided_at = decided_at + interval '30 minutes',
                  expires_at = expires_at + interval '30 minutes' WHERE id = $1`,
          [id],
        ),
      ),
    ).toBe('23001')
    await endAll()
  })

  it('the school revokes mid-session and the very next request is refused; revoking can’t be undone', async () => {
    await endAll()
    const { view, grantId } = await openView(60)
    expect((await view.get('/api/v1/students')).status).toBe(200)
    const revoked = await decide('admin', 'revoke', grantId)
    expect(revoked.status).toBe(200)
    expect(revoked.body).toMatchObject({ status: 'revoked', revokedBy: adminName })
    const next = await view.get<Refusal>('/api/v1/students')
    expect(next.status).toBe(401)
    expect(next.body.error.code).toBe('support_ended')
    // No way back in: not with the old cookie, not with a new link, not by asking the platform's database.
    expect((await view.get('/api/v1/me')).status).toBe(401)
    expect((await enterLink(pp.support, grantId)).status).toBe(409)
    const undo = await p.h.db.platformPool
      .query('UPDATE support_grants SET revoked_at = NULL WHERE id = $1', [grantId])
      .catch((e: unknown) => e)
    expect(pgCode(undo)).toBe('42501')
    expect((await audits(p.h.a.id, 'support.access_revoked')).at(-1)).toMatchObject({
      actor_type: 'user',
      entity_id: grantId,
    })
    // Saying it twice is fine.
    expect((await decide('admin', 'revoke', grantId)).body.status).toBe('revoked')
  })

  it('a suspended school can still revoke and decline, though not grant', async () => {
    await endAll()
    const { view, grantId } = await openView(60)
    await setState(p.h, p.h.a.id, 'suspended')
    try {
      expect((await view.get('/api/v1/students')).status).toBe(200)
      expect((await decide('admin', 'revoke', grantId)).status).toBe(200)
      expect((await view.get('/api/v1/students')).status).toBe(401)
    } finally {
      await setState(p.h, p.h.a.id, 'live')
    }
    // A request made while the school was open can be declined, never granted, once it is suspended.
    const again = await ask(pp.support, p.h.a.id)
    await setState(p.h, p.h.a.id, 'suspended')
    try {
      expect((await decide('admin', 'grant', again.body.id)).status).toBe(423)
      expect((await decide('admin', 'decline', again.body.id)).status).toBe(200)
      // Asking a suspended school is refused: nobody there could say yes.
      const asked = await ask(pp.support, p.h.a.id)
      expect(asked.status).toBe(409)
      expect(asked.body.error.details).toMatchObject({ reason: 'school_read_only' })
    } finally {
      await setState(p.h, p.h.a.id, 'live')
    }
  })

  it('a view never starts on top of a school sign-in, and a link opened there is not used up', async () => {
    await endAll()
    const asked = await ask(pp.support, p.h.a.id)
    await decide('admin', 'grant', asked.body.id)
    const link = await enterLink(pp.support, asked.body.id)
    // The link reaches the school admin's own browser (sent to them, or opened by mistake).
    const admin = await p.as('admin')
    const refused = await admin.post<Refusal>('/api/v1/auth/support/enter', { code: codeOf(link.body) })
    expect(refused.status).toBe(409)
    expect(refused.body.error.details).toMatchObject({ reason: 'school_session_present' })
    expect(admin.cookies.get('sos_support') ?? '').toBe('')
    // The admin is still the admin: able to revoke this very access and to sign out.
    expect((await admin.get<MeResponse>('/api/v1/me')).body.support).toBeUndefined()
    // The code was not burned: the team member's own browser can still use it within its minute.
    expect((await redeem(codeOf(link.body), p.h.a.subdomain)).reply.status).toBe(200)
    expect((await decide('admin', 'revoke', asked.body.id)).body.status).toBe('revoked')
  })

  it('signing out of the console ends the views opened from it; the grant itself stays', async () => {
    await endAll()
    const { view, grantId } = await openView(60, pp.owner)
    expect((await view.get('/api/v1/students')).status).toBe(200)
    const cookies = new Map(pp.owner.cookies)
    expect((await pp.owner.post('/api/platform/auth/sign-out')).status).toBe(200)
    try {
      expect((await view.get('/api/v1/students')).status).toBe(401)
    } finally {
      // Give the owner's browser its session back for the tests that follow (the row is un-revoked directly).
      await p.h.db.pool.query('UPDATE platform_sessions SET revoked_at = NULL WHERE platform_user_id = $1', [
        pp.ownerId,
      ])
      for (const [k, v] of cookies) pp.owner.cookies.set(k, v)
    }
    expect((await pp.owner.get('/api/platform/me')).status).toBe(200)
    // The grant still stands: a new view can be opened.
    const link = await enterLink(pp.owner, grantId)
    expect(link.status).toBe(201)
    await endAll()
  })

  it('the audit log in a view: what happened and who, and its own trail, never the before and after of records', async () => {
    await endAll()
    const admin = await p.as('admin')
    // Something with a before and after in the school's log.
    const changed = await admin.request('PUT', '/api/v1/settings/modules', { modules: { hr: false } }, key())
    expect(changed.status).toBe(200)
    await admin.request('PUT', '/api/v1/settings/modules', { modules: { hr: true } }, key())
    const { view } = await openView(30)
    const own = await admin.get<AuditPage>('/api/v1/audit?action=settings.modules_changed&limit=1')
    expect(own.body.entries[0]!.after).not.toBeNull()
    const seen = await view.get<AuditPage>('/api/v1/audit?action=settings.modules_changed&limit=1')
    expect(seen.status).toBe(200)
    expect(seen.body.entries[0]).toMatchObject({ action: 'settings.modules_changed', before: null, after: null })
    const trail = await view.get<AuditPage>('/api/v1/audit?action=support.view&limit=1')
    expect(trail.body.entries[0]!.after).toMatchObject({ supportUser: 'Support' })
    await endAll()
  })

  it('leaving ends that session only; disabling the team member ends everything of theirs', async () => {
    await endAll()
    const { view, grantId } = await openView(60)
    const left = await view.post('/api/v1/auth/support/exit')
    expect(left.status).toBe(200)
    expect((await view.get('/api/v1/students')).status).toBe(401)
    expect((await audits(p.h.a.id, 'support.view_left')).at(-1)).toMatchObject({ entity_id: grantId })
    // The grant is still inside its time: the same person may open the view again.
    const link = await enterLink(pp.support, grantId)
    const back = await redeem(codeOf(link.body), p.h.a.subdomain)
    expect((await back.browser.get('/api/v1/students')).status).toBe(200)
    await p.h.db.pool.query('UPDATE platform_users SET disabled_at = now() WHERE id = $1', [supportUserId])
    try {
      expect((await back.browser.get('/api/v1/students')).status).toBe(401)
    } finally {
      await p.h.db.pool.query('UPDATE platform_users SET disabled_at = NULL WHERE id = $1', [supportUserId])
    }
  })
})

describe('never mistaken for a school session', { timeout: 120_000 }, () => {
  it('a support view is nobody at the school: no “my” pages, no platform console, no school session beside it', async () => {
    await endAll()
    const { view } = await openView(30)
    for (const path of [
      '/api/v1/notifications',
      '/api/v1/hr/leave/me',
      '/api/v1/hr/claims/me',
      '/api/v1/timetable/me',
    ]) {
      const r = await view.get<Refusal>(path)
      expect(r.status, path).toBe(403)
      expect(r.body.error.code, path).toBe('support_not_allowed')
    }
    // The support cookie is not a platform session.
    expect((await view.get('/api/platform/me')).status).toBe(401)
    expect((await view.get('/api/platform/schools')).status).toBe(401)
    // Nor anything of billing (Prompt 32), read or write.
    expect((await view.get('/api/platform/billing/invoices')).status).toBe(401)
    expect((await view.post('/api/platform/billing/invoices', {}, key())).status).toBe(401)
    expect((await view.request('PUT', '/api/platform/billing/settings', {}, key())).status).toBe(401)
    // A school session in the same browser is set aside while the view lasts (the view wins, read-only), and is the
    // person's own again once the view is left.
    const admin = await p.as('admin')
    admin.cookies.set('sos_support', view.cookies.get('sos_support')!)
    const me = await admin.get<MeResponse>('/api/v1/me')
    expect(me.body.support?.name).toBe('Support')
    expect((await admin.request('PUT', '/api/v1/settings/modules', { modules: { fin: true } }, key())).status).toBe(403)
    expect((await admin.post('/api/v1/auth/support/exit')).status).toBe(200)
    const mine = await admin.get<MeResponse>('/api/v1/me')
    expect(mine.body.support).toBeUndefined()
    expect(mine.body.user.email).toBe('admin@people.example')
    await endAll()
  })
})

describe('break-glass: the owner alone, with a reason, and the school told at once', { timeout: 120_000 }, () => {
  const open = (who: Browser, body: Record<string, unknown> = {}) =>
    who.post<SupportGrantDto & Refusal>(
      `${GRANTS}/break-glass`,
      { schoolId: p.h.a.id, reason: BREAK_GLASS_REASON, minutes: 15, confirm: p.h.a.subdomain, ...body },
      key(),
    )

  it('a support user can’t; the owner must confirm the school and say why at length', async () => {
    await endAll()
    expect((await open(pp.support)).status).toBe(403)
    expect((await open(pp.owner, { confirm: 'auth-b' })).status).toBe(400)
    expect((await open(pp.owner, { reason: 'Admin locked out' })).status).toBe(400)
    expect((await open(pp.owner, { minutes: 120 })).status).toBe(400)
    expect(await count(`support_grants WHERE kind = 'break_glass'`)).toBe(0)
    // The database says the same, whatever the API does.
    const forged = await p.h.db.platformPool
      .query(
        `INSERT INTO support_grants (id, school_id, kind, requested_by, requested_by_name, requested_by_role, reason,
                                     requested_minutes, requested_at, request_expires_at, decision, decided_at,
                                     granted_minutes, expires_at)
         VALUES (gen_random_uuid(), $1, 'break_glass', $2, 'Support', $3, $4, 15, now(), now() + interval '1 hour',
                 'granted', now(), 15, now() + interval '15 minutes')`,
        [p.h.a.id, supportUserId, 'owner', BREAK_GLASS_REASON],
      )
      .catch((e: unknown) => e)
    expect(pgCode(forged)).toBe('42501')
    // A consent request can't arrive already granted either.
    const pregranted = await p.h.db.platformPool
      .query(
        `INSERT INTO support_grants (id, school_id, kind, requested_by, requested_by_name, requested_by_role, reason,
                                     requested_minutes, requested_at, request_expires_at, decision, decided_at,
                                     granted_minutes, expires_at)
         VALUES (gen_random_uuid(), $1, 'consent', $2, 'Support', 'support', $3, 15, now(), now() + interval '1 hour',
                 'granted', now(), 15, now() + interval '15 minutes')`,
        [p.h.a.id, supportUserId, BREAK_GLASS_REASON],
      )
      .catch((e: unknown) => e)
    expect(pgCode(pregranted)).toBe('23514')
  })

  it('the owner opens it: active at once, the admin and principal are told (bell and email), the log says so', async () => {
    await endAll()
    p.h.runtime.deps.messaging.outbox?.clear()
    const opened = await open(pp.owner)
    expect(opened.status, JSON.stringify(opened.body)).toBe(201)
    expect(opened.body).toMatchObject({ kind: 'break_glass', status: 'active', decidedBy: null, grantedMinutes: 15 })
    const id = opened.body.id

    const bell = await p.h.db.pool.query<{ email: string; link: string }>(
      `SELECT u.email, n.link FROM notifications n JOIN users u ON u.id = n.user_id
        WHERE n.school_id = $1 AND n.title_key = 'notice.supportBreakGlass' AND n.params ->> 'grantId' = $2
        ORDER BY u.email`,
      [p.h.a.id, id],
    )
    expect(bell.rows).toEqual([
      { email: 'admin@people.example', link: '/admin/settings?section=support' },
      { email: 'principal@people.example', link: '/staff' },
    ])
    const emails = (await messageLog(p.h, p.h.a.id)).filter((m) => m.purpose === 'support_access')
    expect(emails.map((m) => [m.channel, m.status])).toEqual([
      ['email', 'delivered'],
      ['email', 'delivered'],
    ])
    const sent = p.h.runtime.deps.messaging.outbox!.list('admin@people.example').at(-1)!
    expect(sent.text).toContain('without waiting for approval')
    expect(sent.text).not.toContain(BREAK_GLASS_REASON) // the reason stays in the app
    const logged = (await audits(p.h.a.id, 'support.break_glass')).at(-1)!
    expect(logged).toMatchObject({ actor_type: 'platform', actor_id: pp.ownerId, entity_id: id })
    expect(logged.after).toMatchObject({ breakGlass: true, reason: BREAK_GLASS_REASON, supportUser: 'Platform Owner' })

    // It works like any view (read-only), and the log marks each request as without consent.
    const link = await enterLink(pp.owner, id)
    const { browser: view, reply } = await redeem(codeOf(link.body), p.h.a.subdomain)
    expect(reply.status).toBe(200)
    expect((await view.get('/api/v1/students')).status).toBe(200)
    expect((await view.request('PUT', '/api/v1/settings/profile', { name: 'X' }, key())).status).toBe(403)
    expect((await audits(p.h.a.id, 'support.view')).at(-1)!.after).toMatchObject({ breakGlass: true, onBehalfOf: null })
    const me = await view.get<MeResponse>('/api/v1/me')
    expect(me.body.support).toMatchObject({ kind: 'break_glass', grantedBy: null })

    // The school sees it and can end it at once.
    const seen = await (await p.as('admin')).get<SupportGrantList>(ACCESS)
    expect(seen.body.grants.find((g) => g.id === id)).toMatchObject({
      kind: 'break_glass',
      status: 'active',
      reason: BREAK_GLASS_REASON,
    })
    expect((await decide('admin', 'revoke', id)).body.status).toBe('revoked')
    expect((await view.get('/api/v1/students')).status).toBe(401)
  })

  it('with nobody at the school to tell, it is refused and nothing is left behind', async () => {
    await endAll()
    // School C has no accounts at all.
    const before = await count('support_grants WHERE school_id = $1', [p.h.c.id])
    const opened = await open(pp.owner, { schoolId: p.h.c.id, confirm: p.h.c.subdomain })
    expect(opened.status).toBe(409)
    expect(opened.body.error.details).toMatchObject({ reason: 'nobody_to_tell' })
    expect(await count('support_grants WHERE school_id = $1', [p.h.c.id])).toBe(before)
    expect(await audits(p.h.c.id)).toEqual([])
    // A request for consent there has nobody to answer it either.
    expect((await ask(pp.support, p.h.c.id)).status).toBe(409)
  })

  it('it works at a suspended school too: the school is still told, and can still end it', async () => {
    await endAll()
    await setState(p.h, p.h.a.id, 'suspended')
    try {
      const opened = await open(pp.owner)
      expect(opened.status, JSON.stringify(opened.body)).toBe(201)
      // Told in the same transaction as the grant, by the platform (the school's own connection writes nothing now).
      expect(
        await count(
          `notifications WHERE school_id = $1 AND title_key = 'notice.supportBreakGlass' AND params ->> 'grantId' = $2`,
          [p.h.a.id, opened.body.id],
        ),
      ).toBe(2)
      const link = await enterLink(pp.owner, opened.body.id)
      const { browser: view, reply } = await redeem(codeOf(link.body), p.h.a.subdomain)
      expect(reply.status).toBe(200)
      expect((await view.get('/api/v1/students')).status).toBe(200)
      expect((await decide('admin', 'revoke', opened.body.id)).body.status).toBe('revoked')
      expect((await view.get('/api/v1/students')).status).toBe(401)
    } finally {
      await setState(p.h, p.h.a.id, 'live')
    }
  })

  it('the platform can write a school only the support and ticket bell items, for its own people, to its own pages', async () => {
    const user = async (email: string) =>
      (await p.h.db.pool.query(`SELECT id FROM users WHERE email = $1`, [email])).rows[0].id
    const admin = await user('admin@people.example')
    const adminB = await user('adminb@people.example')
    const insert = (key: string, to = admin, link = '/admin/settings?section=support', module = 'rep') =>
      p.h.db.platformPool
        .query(
          `INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language, created_at)
           VALUES (gen_random_uuid(), $1, $2, $3, '{}'::jsonb, '{}'::jsonb, $4, $5, 'en', now())`,
          [p.h.a.id, to, key, link, module],
        )
        .then(() => 'ok')
        .catch((e: unknown) => pgCode(e))
    expect(await insert('notice.circular')).toBe('42501')
    expect(await insert('notice.feePaid')).toBe('42501')
    // Not for someone who has no role at that school, not to any other page, not in another module.
    expect(await insert('notice.supportRequest', adminB)).toBe('42501')
    expect(await insert('notice.supportRequest', admin, '/admin/fees?tab=counter')).toBe('42501')
    expect(await insert('notice.supportRequest', admin, '/admin/settings?section=support', 'fin')).toBe('42501')
    expect(await insert('notice.ticketReply', admin, '/admin/help?ticket=not-a-ticket')).toBe('42501')
    for (const statement of ['UPDATE notifications SET read_at = now()', 'DELETE FROM notifications']) {
      expect(pgCode(await p.h.db.platformPool.query(statement).catch((e: unknown) => e))).toBe('42501')
    }
  })

  it('an owner who stops being the owner loses a break-glass view at once', async () => {
    await endAll()
    const opened = await open(pp.owner)
    const link = await enterLink(pp.owner, opened.body.id)
    const { browser: view } = await redeem(codeOf(link.body), p.h.a.subdomain)
    expect((await view.get('/api/v1/students')).status).toBe(200)
    await p.h.db.pool.query(`UPDATE platform_users SET role = 'support' WHERE id = $1`, [pp.ownerId])
    try {
      expect((await view.get('/api/v1/students')).status).toBe(401)
    } finally {
      await p.h.db.pool.query(`UPDATE platform_users SET role = 'owner' WHERE id = $1`, [pp.ownerId])
    }
    await endAll()
  })
})
