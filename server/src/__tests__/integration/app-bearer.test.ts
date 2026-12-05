// Bearer authentication on the API host (native app, Phase 0). On APP_API_HOST only: cookies are never read, the
// access token comes from Authorization: Bearer and must be an app session's, the school comes from X-School and
// must be the token's own, the session's role must still be held, and CSRF doesn't apply (no cookies). Everywhere
// else a bearer header means nothing.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { issueAppSession } from '../../auth/app-sessions'
import { createSession } from '../../auth/sessions'
import { grantRoles } from '../../auth/users'
import { users } from '../../db/auth-schema'
import { withSchool } from '../../db/school-scope'
import { uuidv7 } from '../../lib/uuid'
import { API_HOST, appCall, TEST_DEVICE } from './app-client'
import { Browser, createAuthHarness, lastCode, type Harness } from './auth-harness'

let h: Harness
let phones = 0

beforeAll(async () => {
  h = await createAuthHarness({ env: { APP_API_HOST: API_HOST } })
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

beforeEach(() => {
  h.runtime.clock.set(Date.parse('2026-12-07T04:30:00Z'))
})

async function teacherAt(schoolId: string, roles: ('teacher' | 'admin')[] = ['teacher']) {
  const id = uuidv7()
  phones += 1
  await h.appDb
    .insert(users)
    .values({ id, name: 'Bearer Teacher', phone: `+9119911${String(phones).padStart(5, '0')}` })
  await withSchool(h.appDb, schoolId, (scope) => grantRoles(scope, id, roles, h.runtime.clock.now()))
  return id
}

async function appToken(schoolId: string, userId?: string) {
  const issued = await issueAppSession(h.appDb, {
    userId: userId ?? (await teacherAt(schoolId)),
    schoolId,
    method: 'password',
    activeRole: 'teacher',
    deviceId: TEST_DEVICE,
    now: h.runtime.clock.now(),
  })
  return issued.accessToken
}

describe('bearer on the API host', () => {
  it('bearer works on api host', async () => {
    const userId = await teacherAt(h.a.id)
    const token = await appToken(h.a.id, userId)
    const me = await appCall<{ user: { id: string }; activeRole: string }>(h.app, 'GET', '/api/v1/me', {
      token,
      school: h.a.subdomain,
    })
    expect(me.status).toBe(200)
    expect(me.body.user.id).toBe(userId)
    expect(me.body.activeRole).toBe('teacher')
    // Nothing cookie-shaped is handed out on the API host.
    expect(me.headers.getSetCookie()).toEqual([])
  })

  it('the forwarded viewer host counts when TRUST_FORWARDED_HOST is on', async () => {
    const auth = h.runtime.deps.config.auth
    const token = await appToken(h.a.id)
    auth.trustForwardedHost = true
    try {
      const forwarded = await appCall(h.app, 'GET', '/api/v1/me', {
        token,
        school: h.a.subdomain,
        host: 'internal-alb',
        headers: { 'x-forwarded-host': API_HOST },
      })
      expect(forwarded.status).toBe(200)
      // The origin's own Host header means nothing then: a request claiming the API host directly is no bearer call.
      expect((await appCall(h.app, 'GET', '/api/v1/me', { token, school: h.a.subdomain })).status).toBe(401)
    } finally {
      auth.trustForwardedHost = false
    }
  })

  it("bearer with another school's X-School is refused", async () => {
    const token = await appToken(h.a.id)
    const other = await appCall(h.app, 'GET', '/api/v1/me', { token, school: h.b.subdomain })
    expect(other.status).toBe(401)
    expect(JSON.stringify(other.body)).not.toContain(h.b.name)
  })

  it('bearer without X-School, or with an unknown one, is refused', async () => {
    const token = await appToken(h.a.id)
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token })).status).toBe(401)
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token, school: 'no-such-school' })).status).toBe(401)
  })

  it('the school must come from the X-School header, not ?school=', async () => {
    const token = await appToken(h.a.id)
    expect((await appCall(h.app, 'GET', `/api/v1/me?school=${h.a.subdomain}`, { token })).status).toBe(401)
  })

  it('cookie ignored on api host', async () => {
    const browser = new Browser(h.app, h.a.subdomain)
    await browser.open()
    await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    expect(
      (await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: lastCode(h, h.phoneA)! })).status,
    ).toBe(200)
    expect((await browser.get('/api/v1/me')).status).toBe(200)
    const onApi = await browser.get('/api/v1/me', { headers: { host: API_HOST } })
    expect(onApi.status).toBe(401)
  })

  it('bearer ignored on school host', async () => {
    const token = await appToken(h.a.id)
    const res = await appCall(h.app, 'GET', '/api/v1/me', { token, school: h.a.subdomain, host: 'auth-a.localhost' })
    expect(res.status).toBe(401)
  })

  it('an app access token in a session cookie is refused on a school host', async () => {
    const token = await appToken(h.a.id)
    const browser = new Browser(h.app, h.a.subdomain)
    browser.cookies.set('sos_session', token)
    expect((await browser.get('/api/v1/me')).status).toBe(401)
  })

  it('writes on api host need no CSRF', async () => {
    const token = await appToken(h.a.id)
    const res = await appCall(h.app, 'POST', '/api/v1/notifications/read-all', {
      token,
      school: h.a.subdomain,
      idempotent: true,
      headers: { origin: 'https://evil.example' },
    })
    expect(res.status).toBeLessThan(300)
  })

  it('app session stops when role is removed', async () => {
    const userId = await teacherAt(h.a.id)
    const token = await appToken(h.a.id, userId)
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token, school: h.a.subdomain })).status).toBe(200)
    await withSchool(h.appDb, h.a.id, ({ tx }) =>
      tx.execute(sql`DELETE FROM user_roles WHERE user_id = ${userId} AND role = 'teacher'`),
    )
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token, school: h.a.subdomain })).status).toBe(401)
  })

  it('web session token as bearer is refused', async () => {
    const userId = await teacherAt(h.a.id)
    const { token } = await createSession(h.appDb, {
      userId,
      schoolId: h.a.id,
      method: 'password',
      activeRole: 'teacher',
      state: 'active',
      device: 'phone',
      remember: true,
      now: h.runtime.clock.now(),
    })
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token, school: h.a.subdomain })).status).toBe(401)
  })

  it('an access token stops after 15 minutes (by the server clock)', async () => {
    const token = await appToken(h.a.id)
    h.runtime.clock.set(h.runtime.clock.now().getTime() + 901_000)
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token, school: h.a.subdomain })).status).toBe(401)
  })

  it('a malformed Authorization header is no session', async () => {
    for (const authorization of ['Bearer', 'Basic abc', 'Bearer a b', `Bearer ${'x'.repeat(300)}`]) {
      const res = await appCall(h.app, 'GET', '/api/v1/me', { school: h.a.subdomain, headers: { authorization } })
      expect(res.status).toBe(401)
    }
  })

  it('the web sign-in routes are not served on the API host', async () => {
    const res = await appCall(h.app, 'POST', '/api/v1/auth/password/sign-in', {
      school: h.a.subdomain,
      body: { identifier: 'x@example.com', password: 'whatever' },
    })
    expect(res.status).toBe(404)
  })

  it('the platform console is not served on the API host', async () => {
    expect((await appCall(h.app, 'GET', '/api/platform/me')).status).toBe(404)
  })
})
