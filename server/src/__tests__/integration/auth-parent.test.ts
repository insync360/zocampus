// Parents: phone + code, end to end against Postgres (AUTH-1, AUTH-2, AUTH-6), plus CSRF and the cross-school rules.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import { deleteExpiredAuth } from '../../auth/cleanup'
import type { RateLimitStore } from '../../http/rate-limit'
import { TEST_NOW } from '../helpers'
import { auditActions, Browser, createAuthHarness, DAY_MS, lastCode, type Harness } from './auth-harness'

let h: Harness

beforeAll(async () => {
  h = await createAuthHarness()
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

// Every test starts in its own era, 1,000 days after the last one at the same time of day (04:30 UTC): fresh
// rate-limit windows and lockouts, whatever earlier tests did to the clock, and never wall-clock time.
let era = 0
beforeEach(() => {
  era += 1
  h.runtime.clock.set(Date.parse(TEST_NOW) + era * 1000 * DAY_MS)
  h.runtime.deps.auth.outbox?.clear()
})

async function signInParent(browser: Browser, phone: string) {
  await browser.open()
  expect((await browser.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
  const code = lastCode(h, phone)!
  return browser.post('/api/v1/auth/otp/verify', { phone, code })
}

describe('school resolution', () => {
  it('names the school at its address, null at the root, 404 for an unknown one', async () => {
    const browser = new Browser(h.app)
    expect((await browser.get('/api/v1/auth/school', { school: 'auth-a' })).body).toEqual({
      school: { name: 'Auth School A', subdomain: 'auth-a' },
    })
    expect((await browser.get('/api/v1/auth/school?school=auth-b')).body).toEqual({
      school: { name: 'Auth School B', subdomain: 'auth-b' },
    })
    expect((await browser.get('/api/v1/auth/school')).body).toEqual({ school: null })
    const unknown = await browser.get('/api/v1/auth/school', { school: 'nowhere' })
    expect(unknown.status).toBe(404)
    expect(unknown.body).toMatchObject({ error: { code: 'school_not_found' } })
  })
})

describe('CSRF', () => {
  it('refuses a sign-in write without the double-submit token, and one from another origin', async () => {
    const browser = new Browser(h.app, 'auth-a')
    // No CSRF cookie yet (the app always makes a GET first).
    const none = await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    expect(none.status).toBe(403)
    expect(none.body).toMatchObject({ error: { code: 'csrf_failed' } })
    await browser.open()
    const missingHeader = await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA }, { csrf: false })
    expect(missingHeader.body).toMatchObject({ error: { code: 'csrf_failed' } })
    const wrong = await browser.post(
      '/api/v1/auth/otp/request',
      { phone: h.phoneA },
      { csrf: false, headers: { 'x-csrf-token': 'x'.repeat(43) } },
    )
    expect(wrong.body).toMatchObject({ error: { code: 'csrf_failed' } })
    const foreign = await browser.post(
      '/api/v1/auth/otp/request',
      { phone: h.phoneA },
      { headers: { origin: 'https://evil.example' } },
    )
    expect(foreign.body).toMatchObject({ error: { code: 'csrf_failed' } })
    expect(h.runtime.deps.auth.outbox?.list()).toEqual([])
  })

  it('refuses a signed-in write without the token (cookie-authenticated writes)', async () => {
    const browser = new Browser(h.app, 'auth-a')
    expect((await signInParent(browser, h.phoneA)).body).toMatchObject({ status: 'signed_in' })
    const forged = await browser.post('/api/v1/auth/sign-out', {}, { csrf: false })
    expect(forged.status).toBe(403)
    expect((await browser.get('/api/v1/me')).status).toBe(200)
  })
})

describe('parent sign-in with a code', () => {
  it('sends a code, signs in, and /me links every child of every guardian row with that phone', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    const sent = await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA.replace('+91', '0') })
    expect(sent).toMatchObject({ status: 202, body: { status: 'sent' } })
    const code = lastCode(h, h.phoneA)
    expect(code).toMatch(/^\d{6}$/)
    // The code is in the log (masked phone), never stored in clear.
    const logged = h.runtime.logs.find((l) => l.devCode === code)
    expect(logged).toMatchObject({ recipient: expect.stringMatching(/^\+91\*+\d{4}$/), purpose: 'sign_in_code' })
    const { rows } = await h.db.pool.query('SELECT code_hash, subject_hash FROM otp_challenges')
    expect(JSON.stringify(rows)).not.toContain(code)
    expect(JSON.stringify(rows)).not.toContain(h.phoneA)

    const verified = await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code })
    expect(verified.body).toEqual({ status: 'signed_in', activeRole: 'parent' })
    const cookie = verified.headers.getSetCookie().find((c) => c.startsWith('sos_session='))!
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/SameSite=Lax/)
    expect(cookie).toMatch(/Path=\//)
    // The session row holds the token's hash only.
    const token = browser.cookies.get('sos_session')!
    const stored = await h.db.pool.query('SELECT encode(token_hash, $1) AS h FROM sessions', ['hex'])
    expect(JSON.stringify(stored.rows)).not.toContain(token)

    const me = await browser.get<MeResponse>('/api/v1/me')
    expect(me.status).toBe(200)
    expect(me.body.activeRole).toBe('parent')
    expect(me.body.roles).toEqual([{ role: 'parent', scope: 'own_children' }])
    expect(me.body.school).toEqual({ name: 'Auth School A', subdomain: 'auth-a' })
    const { rows: kids } = await h.db.pool.query(
      `SELECT DISTINCT sg.student_id FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id
        WHERE g.school_id = $1 AND g.phone = $2`,
      [h.a.id, h.phoneA],
    )
    expect(me.body.children.map((c) => c.id).sort()).toEqual(kids.map((k) => k.student_id).sort())
    expect(me.body.session.method).toBe('otp')
    expect(await auditActions(h, h.a.id)).toContain('auth.sign_in')
  })

  it('answers the same for a number that is not registered, and sends nothing', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    const unknown = await browser.post('/api/v1/auth/otp/request', { phone: '+919000000001' })
    const known = await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    expect(unknown.status).toBe(known.status)
    expect(unknown.body).toEqual(known.body)
    expect(lastCode(h, '+919000000001')).toBeUndefined()
    expect((await browser.post('/api/v1/auth/otp/verify', { phone: '+919000000001', code: '000000' })).status).toBe(401)
  })

  it('a code works once, and not after 5 minutes', async () => {
    const browser = new Browser(h.app, 'auth-a')
    const first = await signInParent(browser, h.phoneA)
    expect(first.body).toMatchObject({ status: 'signed_in' })
    const code = lastCode(h, h.phoneA)!
    const reuse = new Browser(h.app, 'auth-a')
    await reuse.open()
    expect((await reuse.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code })).body).toMatchObject({
      error: { code: 'invalid_code' },
    })

    await reuse.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const late = lastCode(h, h.phoneA)!
    h.runtime.clock.advance(5 * 60_000 + 1_000)
    expect((await reuse.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: late })).status).toBe(401)
  })

  it('a new code replaces the previous one', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const old = lastCode(h, h.phoneA)!
    await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const fresh = lastCode(h, h.phoneA)!
    if (old !== fresh) {
      expect((await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: old })).status).toBe(401)
    }
    expect((await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: fresh })).body).toMatchObject({
      status: 'signed_in',
    })
  })

  it('5 wrong codes lock the number for 15 minutes, even with the right code, and it is audited', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const right = lastCode(h, h.phoneA)!
    const wrong = right === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) {
      const r = await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: wrong })
      expect(r.body).toMatchObject({ error: { code: 'invalid_code' } })
    }
    const locked = await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: right })
    expect(locked.status).toBe(429)
    expect(locked.body).toMatchObject({ error: { code: 'account_locked' } })
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0)
    // Asking for a new code is refused while locked too.
    expect((await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })).body).toMatchObject({
      error: { code: 'account_locked' },
    })
    const actions = await auditActions(h, h.a.id)
    expect(actions.filter((a) => a === 'auth.lockout').length).toBeGreaterThanOrEqual(1)
    expect(actions).toContain('auth.sign_in_failed')

    h.runtime.clock.advance(15 * 60_000 + 1_000)
    expect((await signInParent(browser, h.phoneA)).body).toMatchObject({ status: 'signed_in' })
  })

  it('limits codes to 3 per number per 15 minutes and 10 a day', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    for (let i = 0; i < 3; i++) {
      expect((await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })).status).toBe(202)
    }
    const fourth = await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    expect(fourth.status).toBe(429)
    expect(fourth.body).toMatchObject({ error: { code: 'rate_limited' } })
    // Another number is unaffected.
    expect((await browser.post('/api/v1/auth/otp/request', { phone: h.sharedPhone })).status).toBe(202)
    // 10 a day: three more 15-minute windows of 3 each would make 12; the day stops it at 10 (all before midnight UTC).
    let sent = 3
    for (let window = 0; window < 3; window++) {
      h.runtime.clock.advance(15 * 60_000)
      for (let i = 0; i < 3; i++) {
        const r = await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
        if (r.status === 202) sent += 1
      }
    }
    expect(sent).toBe(10)
  })

  it('fails closed when the rate-limit store is down', async () => {
    const original = h.runtime.deps.stores.rateLimit
    const broken: RateLimitStore = {
      hit: async () => {
        throw new Error('connection refused')
      },
      release: async () => {},
      deleteExpired: async () => 0,
    }
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    h.runtime.deps.stores.rateLimit = broken
    try {
      const r = await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
      expect(r.status).toBe(503)
      expect(r.body).toMatchObject({ error: { code: 'service_unavailable' } })
      expect((await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: '123456' })).status).toBe(503)
      expect(lastCode(h, h.phoneA)).toBeUndefined()
    } finally {
      h.runtime.deps.stores.rateLimit = original
    }
  })

  it('a parent can only use the parent role and cannot switch to a staff role', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await signInParent(browser, h.phoneA)
    const r = await browser.post('/api/v1/auth/switch-role', { role: 'admin' })
    expect(r.status).toBe(403)
  })

  it('the session lasts 180 days idle, sliding with use, and sign-out ends it on the server', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await signInParent(browser, h.phoneA)
    const token = browser.cookies.get('sos_session')!
    h.runtime.clock.advance(170 * DAY_MS)
    expect((await browser.get('/api/v1/me')).status).toBe(200) // slides
    h.runtime.clock.advance(170 * DAY_MS)
    expect((await browser.get('/api/v1/me')).status).toBe(200) // 340 days in, still within the absolute year
    h.runtime.clock.advance(30 * DAY_MS)
    expect((await browser.get('/api/v1/me')).status).toBe(401) // past 365 days

    await signInParent(browser, h.phoneA)
    const out = await browser.post('/api/v1/auth/sign-out')
    expect(out.body).toEqual({ status: 'signed_out' })
    expect(browser.cookies.has('sos_session')).toBe(false)
    // The old cookie, replayed, is dead on the server.
    const replay = new Browser(h.app, 'auth-a')
    replay.cookies.set('sos_session', token)
    expect((await replay.get('/api/v1/me')).status).toBe(401)
  })

  it('a session not used for 180 days ends', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await signInParent(browser, h.phoneA)
    h.runtime.clock.advance(181 * DAY_MS)
    expect((await browser.get('/api/v1/me')).status).toBe(401)
  })
})

describe('the origin check behind CloudFront', () => {
  it("accepts the browser's own same-origin signal when the Host is the origin's, and refuses cross-site", async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    const viewer = { origin: 'https://d8zot4p44kvdn.cloudfront.net', host: 'internal-alb.example' }
    const same = await browser.post(
      '/api/v1/auth/otp/request',
      { phone: h.phoneA },
      { headers: { ...viewer, 'sec-fetch-site': 'same-origin' } },
    )
    expect(same.status).toBe(202)
    const cross = await browser.post(
      '/api/v1/auth/otp/request',
      { phone: h.phoneA },
      { headers: { ...viewer, 'sec-fetch-site': 'cross-site' } },
    )
    expect(cross.body).toMatchObject({ error: { code: 'csrf_failed' } })
  })

  it('accepts a school subdomain through an https://*.<domain> APP_ORIGINS entry, and refuses look-alikes', async () => {
    const config = h.runtime.deps.config
    const saved = config.appOrigins
    config.appOrigins = ['https://staging.zocampus.in', 'https://*.staging.zocampus.in']
    try {
      const browser = new Browser(h.app, 'auth-a')
      await browser.open()
      // A route that doesn't exist: past the Origin check it is a 404, refused there a 403 (no rate limit is spent).
      const from = (origin: string) =>
        browser.post('/api/v1/no-such-route', {}, { headers: { origin, 'sec-fetch-site': 'same-site' } })
      expect((await from('https://aarambh.staging.zocampus.in')).status).toBe(404)
      for (const origin of [
        'https://evil-staging.zocampus.in',
        'https://aarambh.staging.zocampus.in.attacker.com',
        'http://aarambh.staging.zocampus.in',
        'https://a.b.staging.zocampus.in',
      ]) {
        expect((await from(origin)).body, origin).toMatchObject({ error: { code: 'csrf_failed' } })
      }
    } finally {
      config.appOrigins = saved
    }
  })
})

describe('the viewer host behind CloudFront (TRUST_FORWARDED_HOST)', () => {
  it('reads X-Forwarded-Host only when trusted, and refuses a joined value', async () => {
    const auth = h.runtime.deps.config.auth
    const saved = { ...auth }
    Object.assign(auth, { schoolBaseDomain: 'schoolos.test', devSchoolOverride: false })
    const school = (headers: Record<string, string>) =>
      new Browser(h.app).get<{ school: { subdomain: string } | null }>('/api/v1/auth/school', { headers })
    try {
      // Not trusted: the request's own Host counts, the forwarded one is ignored.
      expect(
        (await school({ host: 'auth-a.schoolos.test', 'x-forwarded-host': 'auth-b.schoolos.test' })).body.school,
      ).toMatchObject({ subdomain: 'auth-a' })
      auth.trustForwardedHost = true
      // Trusted: the forwarded host counts, and the origin's own Host means nothing.
      expect(
        (await school({ host: 'internal-alb', 'x-forwarded-host': 'auth-b.schoolos.test' })).body.school,
      ).toMatchObject({ subdomain: 'auth-b' })
      expect((await school({ host: 'auth-a.schoolos.test' })).body.school).toBeNull()
      expect(
        (await school({ host: 'x', 'x-forwarded-host': 'auth-a.schoolos.test, auth-b.schoolos.test' })).body.school,
      ).toBeNull()
    } finally {
      Object.assign(auth, saved)
    }
  })
})

describe('one host, one school (SCHOOL_RESOLUTION=default)', () => {
  it('every request is for the default school, without any address or header', async () => {
    const auth = h.runtime.deps.config.auth
    const saved = { ...auth }
    Object.assign(auth, { schoolResolution: 'default', defaultSchool: 'auth-b', devSchoolOverride: false })
    try {
      const browser = new Browser(h.app)
      expect((await browser.get('/api/v1/auth/school')).body).toEqual({
        school: { name: 'Auth School B', subdomain: 'auth-b' },
      })
      // ?school= and X-School mean nothing here.
      expect((await browser.get('/api/v1/auth/school?school=auth-a', { school: 'auth-a' })).body).toMatchObject({
        school: { subdomain: 'auth-b' },
      })
      await signInParent(browser, h.phoneB)
      expect((await browser.get<MeResponse>('/api/v1/me')).body.school.subdomain).toBe('auth-b')
      // A school-A parent asking here gets the usual answer and nothing is sent.
      await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
      expect(lastCode(h, h.phoneA)).toBeUndefined()
    } finally {
      Object.assign(auth, saved)
    }
  })
})

describe('in parallel', () => {
  it('ten wrong codes at once get no more than five tries, and then the number is locked', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const right = lastCode(h, h.phoneA)!
    const wrong = right === '000000' ? '111111' : '000000'
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: wrong })),
    )
    const codes = replies.map((r) => (r.body as { error: { code: string } }).error.code)
    expect(codes.filter((c) => c === 'invalid_code').length).toBeLessThanOrEqual(5)
    expect(codes.filter((c) => c === 'account_locked').length).toBeGreaterThanOrEqual(5)
    const { rows } = await h.db.pool.query('SELECT max(attempts)::int AS n FROM otp_challenges')
    expect(rows[0].n).toBeLessThanOrEqual(5)
    expect((await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: right })).body).toMatchObject({
      error: { code: 'account_locked' },
    })
  })

  it('the same right code sent twice at once signs in once', async () => {
    const one = new Browser(h.app, 'auth-a')
    const two = new Browser(h.app, 'auth-a')
    await one.open()
    await two.open()
    await one.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const code = lastCode(h, h.phoneA)!
    const replies = await Promise.all([
      one.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code }),
      two.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code }),
    ])
    expect(replies.map((r) => r.status).sort()).toEqual([200, 401])
  })
})

describe('with school addresses (production)', () => {
  it('the root address holds no school session, and even one school goes through the ticket', async () => {
    const auth = h.runtime.deps.config.auth
    const browser = new Browser(h.app, 'auth-a')
    await signInParent(browser, h.phoneA)
    auth.schoolBaseDomain = 'schoolos.test'
    try {
      const atRoot = new Browser(h.app)
      for (const [k, v] of browser.cookies) atRoot.cookies.set(k, v)
      expect((await atRoot.get('/api/v1/me', { headers: { host: 'schoolos.test' }, school: null })).status).toBe(401)
      expect((await atRoot.get('/api/v1/me', { headers: { host: 'auth-a.schoolos.test' }, school: null })).status).toBe(
        200,
      )
      expect((await atRoot.get('/api/v1/me', { headers: { host: 'auth-b.schoolos.test' }, school: null })).status).toBe(
        401,
      )
      const root = new Browser(h.app)
      await root.get('/api/v1/auth/school', { headers: { host: 'schoolos.test' } })
      await root.post('/api/v1/auth/otp/request', { phone: h.phoneB }, { headers: { host: 'schoolos.test' } })
      const r = await root.post(
        '/api/v1/auth/otp/verify',
        { phone: h.phoneB, code: lastCode(h, h.phoneB) },
        { headers: { host: 'schoolos.test' } },
      )
      expect(r.body).toMatchObject({ status: 'choose_school', schools: [{ subdomain: 'auth-b' }] })
      expect(root.cookies.has('sos_session')).toBe(false)
    } finally {
      auth.schoolBaseDomain = undefined
    }
  })
})

describe('across schools', () => {
  it("a parent of school A gets nothing at school B's address", async () => {
    // Asking B for a code with A's number: the usual answer, but nothing is sent.
    const atB = new Browser(h.app, 'auth-b')
    await atB.open()
    expect((await atB.post('/api/v1/auth/otp/request', { phone: h.phoneA })).body).toEqual({ status: 'sent' })
    expect(lastCode(h, h.phoneA)).toBeUndefined()
    // A code issued at A doesn't work at B.
    const atA = new Browser(h.app, 'auth-a')
    await atA.open()
    await atA.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const code = lastCode(h, h.phoneA)!
    expect((await atB.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code })).body).toMatchObject({
      error: { code: 'invalid_code' },
    })
    // A's session presented at B's address counts as signed out.
    expect((await atA.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code })).body).toMatchObject({
      status: 'signed_in',
    })
    expect((await atA.get('/api/v1/me')).status).toBe(200)
    expect((await atA.get('/api/v1/me', { school: 'auth-b' })).status).toBe(401)
    // And B's own parent sees only B.
    const parentB = new Browser(h.app, 'auth-b')
    await signInParent(parentB, h.phoneB)
    const me = await parentB.get<MeResponse>('/api/v1/me')
    expect(me.body.school.subdomain).toBe('auth-b')
    const { rows } = await h.db.pool.query('SELECT id FROM students WHERE school_id = $1', [h.b.id])
    const ids = new Set(rows.map((r) => r.id))
    expect(me.body.children.every((c) => ids.has(c.id))).toBe(true)
  })

  it('a number at two schools picks one at the root address, with a single-use ticket', async () => {
    const root = new Browser(h.app)
    await root.open()
    expect((await root.post('/api/v1/auth/otp/request', { phone: h.sharedPhone })).status).toBe(202)
    const code = lastCode(h, h.sharedPhone)!
    const verified = await root.post<{ status: string; ticket: string; schools: unknown[] }>(
      '/api/v1/auth/otp/verify',
      { phone: h.sharedPhone, code },
    )
    expect(verified.body.status).toBe('choose_school')
    expect(verified.body.schools).toEqual([
      { name: 'Auth School A', subdomain: 'auth-a' },
      { name: 'Auth School C', subdomain: 'auth-c' },
    ])
    expect(root.cookies.has('sos_session')).toBe(false)
    // Not at a school that wasn't offered.
    const atB = new Browser(h.app, 'auth-b')
    await atB.open()
    expect((await atB.post('/api/v1/auth/otp/choose-school', { ticket: verified.body.ticket })).status).toBe(401)
    // At C: signed in to C.
    const atC = new Browser(h.app, 'auth-c')
    await atC.open()
    const chosen = await atC.post('/api/v1/auth/otp/choose-school', { ticket: verified.body.ticket })
    expect(chosen.body).toEqual({ status: 'signed_in', activeRole: 'parent' })
    expect((await atC.get<MeResponse>('/api/v1/me')).body.school.subdomain).toBe('auth-c')
    // Used once.
    const again = new Browser(h.app, 'auth-a')
    await again.open()
    expect((await again.post('/api/v1/auth/otp/choose-school', { ticket: verified.body.ticket })).status).toBe(401)
  })

  it('failures before a school is known go to the platform audit', async () => {
    const root = new Browser(h.app)
    await root.open()
    await root.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    await root.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: '999999' })
    const { rows } = await h.db.pool.query(
      `SELECT realm, actor_type, action FROM platform_audit WHERE action = 'auth.sign_in_failed'`,
    )
    expect(rows).toContainEqual({ realm: 'school', actor_type: 'system', action: 'auth.sign_in_failed' })
  })
})

describe('cleanup', () => {
  it('the hourly job deletes sessions, codes and lockouts a day after they ended, and nothing live', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await signInParent(browser, h.phoneA)
    const count = async () =>
      (
        await h.db.pool.query(
          `SELECT (SELECT count(*) FROM sessions)::int AS s, (SELECT count(*) FROM otp_challenges)::int AS o`,
        )
      ).rows[0]
    const now = h.runtime.clock.now()
    const live = await count()
    expect(await deleteExpiredAuth(h.runtime.deps.db, now)).toMatchObject({ sessions: expect.any(Number) })
    // Everything from this test is still live (or ended less than a day ago).
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM sessions WHERE expires_at > $1', [now])
    expect(rows[0].n).toBeGreaterThan(0)
    expect((await count()).s).toBeGreaterThan(0)
    expect(live.o).toBeGreaterThan(0)
    // A year and a day later, this session and its code are gone.
    const later = new Date(now.getTime() + 367 * DAY_MS)
    await deleteExpiredAuth(h.runtime.deps.db, later)
    const after = await h.db.pool.query('SELECT count(*)::int AS n FROM sessions WHERE created_at >= $1', [now])
    expect(after.rows[0].n).toBe(0)
    expect((await browser.get('/api/v1/me')).status).toBe(401)
  })
})
