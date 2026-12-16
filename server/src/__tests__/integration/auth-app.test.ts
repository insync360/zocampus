// The native app's sign-in, refresh and sign-out (/api/v1/auth/app/*), end to end on the API host.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AppTokens } from '@shared/app-auth'
import { seedSchoolUsers } from '../../db/seed/users'
import { TEST_NOW } from '../helpers'
import { API_HOST, appCall } from './app-client'
import { auditActions, Browser, createAuthHarness, DAY_MS, lastCode, type Harness } from './auth-harness'

let h: Harness
const PASSWORD = 'correct horse battery'
const SALES_EMAIL = 'sales.person@app.example'
const WARDEN_EMAIL = 'night.warden@app.example'
const emails: Record<'teacherAdmin' | 'adminOnly' | 'teacherAccountant', string> = {
  teacherAdmin: '',
  adminOnly: '',
  teacherAccountant: '',
}

beforeAll(async () => {
  h = await createAuthHarness({ env: { APP_API_HOST: API_HOST } })
  const staffRow = async (employeeId: string) => {
    const { rows } = await h.db.pool.query(
      'SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = $2',
      [h.a.id, employeeId],
    )
    return rows[0] as { id: string; name: string; phone: string; email: string }
  }
  const [t1, t2, n1] = [await staffRow('T-001'), await staffRow('T-002'), await staffRow('N-001')]
  emails.teacherAdmin = t1.email
  emails.teacherAccountant = t2.email
  emails.adminOnly = n1.email
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [
      {
        name: t1.name,
        email: t1.email,
        phone: t1.phone,
        roles: ['teacher', 'admin'],
        staffId: t1.id,
        password: PASSWORD,
      },
      {
        name: t2.name,
        email: t2.email,
        phone: t2.phone,
        roles: ['teacher', 'accountant'],
        staffId: t2.id,
        password: PASSWORD,
      },
      { name: n1.name, email: n1.email, phone: n1.phone, roles: ['admin'], staffId: n1.id, password: PASSWORD },
    ],
    { hasher: h.runtime.deps.auth.hasher },
  )
  // Phase 4: a sales executive (an app role), with a staff record of their own.
  const salesId = randomUUID()
  await h.db.pool.query(
    `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
     VALUES ($1, $2, 'SE-001', 'Sales Person', 'non_teaching', '2026-06-01')`,
    [salesId, h.a.id],
  )
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: 'Sales Person', email: SALES_EMAIL, roles: ['sales_executive'], staffId: salesId, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
  // Hostel (Dec 2026): a warden (an app role, scope own_hostel), with a staff record of their own.
  const wardenId = randomUUID()
  await h.db.pool.query(
    `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
     VALUES ($1, $2, 'HW-001', 'Night Warden', 'non_teaching', '2026-06-01')`,
    [wardenId, h.a.id],
  )
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: 'Night Warden', email: WARDEN_EMAIL, roles: ['warden'], staffId: wardenId, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

// Every test in its own era: fresh rate-limit windows and lockouts.
let era = 0
beforeEach(() => {
  era += 1
  h.runtime.clock.set(Date.parse(TEST_NOW) + era * 1000 * DAY_MS)
  h.runtime.deps.auth.outbox?.clear()
})

const school = () => h.a.subdomain

async function parentTokens(phone = h.phoneA, deviceId?: string) {
  expect(
    (await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', { school: school(), deviceId, body: { phone } }))
      .status,
  ).toBe(202)
  const code = lastCode(h, phone)!
  return appCall(h.app, 'POST', '/api/v1/auth/app/otp/verify', { school: school(), deviceId, body: { phone, code } })
}

async function staffTokens(identifier: string) {
  return appCall(h.app, 'POST', '/api/v1/auth/app/password/sign-in', {
    school: school(),
    body: { identifier, password: PASSWORD },
  })
}

describe('parents', () => {
  it('parent OTP sign-in returns AppTokens with role parent', async () => {
    const res = await parentTokens()
    expect(res.status).toBe(200)
    const tokens = AppTokens.parse(res.body)
    expect(tokens.role).toBe('parent')
    expect(tokens.roles).toEqual(['parent'])
    expect(Date.parse(tokens.accessExpiresAt) - h.runtime.clock.now().getTime()).toBe(900_000)
    expect(res.headers.getSetCookie()).toEqual([])
    const me = await appCall<{ activeRole: string; children: unknown[] }>(h.app, 'GET', '/api/v1/me', {
      token: tokens.accessToken,
      school: school(),
    })
    expect(me.status).toBe(200)
    expect(me.body.activeRole).toBe('parent')
    expect(me.body.children.length).toBeGreaterThan(0)
    const { rows } = await h.db.pool.query(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'auth.sign_in' ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [h.a.id],
    )
    expect(rows[0].after).toMatchObject({ method: 'otp', client: 'app' })
  })

  it("a number no guardian at this school has gets invalid_code, as on the web (B's parent at A)", async () => {
    const asked = await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', {
      school: school(),
      body: { phone: h.phoneB },
    })
    // The same answer as for a parent of A, and nothing is sent.
    expect(asked.status).toBe(202)
    expect(asked.body).toEqual({ status: 'sent' })
    expect(lastCode(h, h.phoneB)).toBeUndefined()
    const res = await appCall(h.app, 'POST', '/api/v1/auth/app/otp/verify', {
      school: school(),
      body: { phone: h.phoneB, code: '123456' },
    })
    expect(res.status).toBe(401)
    expect(res.body).toMatchObject({ error: { code: 'invalid_code' } })
  })

  it('a wrong code is invalid_code', async () => {
    await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', { school: school(), body: { phone: h.phoneA } })
    const right = lastCode(h, h.phoneA)!
    const wrong = right === '000000' ? '111111' : '000000'
    const res = await appCall(h.app, 'POST', '/api/v1/auth/app/otp/verify', {
      school: school(),
      body: { phone: h.phoneA, code: wrong },
    })
    expect(res.body).toMatchObject({ error: { code: 'invalid_code' } })
  })

  it('needs X-School and X-Device-Id', async () => {
    expect(
      (await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', { body: { phone: h.phoneA } })).body,
    ).toMatchObject({ error: { code: 'school_required' } })
    const noDevice = await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', {
      school: school(),
      deviceId: null,
      body: { phone: h.phoneA },
    })
    expect(noDevice.status).toBe(400)
    const badDevice = await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', {
      school: school(),
      deviceId: 'not-a-uuid',
      body: { phone: h.phoneA },
    })
    expect(badDevice.status).toBe(400)
  })
})

describe('staff', () => {
  it('teacher+admin gets role teacher and cannot call an admin endpoint', async () => {
    const res = await staffTokens(emails.teacherAdmin)
    expect(res.status).toBe(200)
    const tokens = AppTokens.parse(res.body)
    expect(tokens.role).toBe('teacher')
    expect(tokens.roles).toEqual(['teacher'])
    const admin = await appCall(h.app, 'PUT', '/api/v1/settings/permissions', {
      token: tokens.accessToken,
      school: school(),
      idempotent: true,
      body: { changes: [] },
    })
    expect(admin.status).toBe(403)
    // The teacher's own reads work.
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token: tokens.accessToken, school: school() })).status).toBe(
      200,
    )
  })

  it('a sales executive (Phase 4) gets an app session with role sales_executive', async () => {
    const res = await staffTokens(SALES_EMAIL)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const tokens = AppTokens.parse(res.body)
    expect(tokens.role).toBe('sales_executive')
    const me = await appCall(h.app, 'GET', '/api/v1/me', { token: tokens.accessToken, school: school() })
    expect(me.status).toBe(200)
    // Admissions is off by default in a real school, so no Admissions tab yet.
    expect(me.body).toMatchObject({ activeRole: 'sales_executive', admissionsField: false })
  })

  it('a warden (Hostel) gets an app session with role warden', async () => {
    const res = await staffTokens(WARDEN_EMAIL)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(AppTokens.parse(res.body).role).toBe('warden')
    const { rows } = await h.db.pool.query(
      `SELECT ur.scope FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE u.email = $1`,
      [WARDEN_EMAIL],
    )
    expect(rows).toEqual([{ scope: 'own_hostel' }])
  })

  it('admin-only person gets 403 desk_role_only', async () => {
    const res = await staffTokens(emails.adminOnly)
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ error: { code: 'desk_role_only' } })
    expect(await auditActions(h, h.a.id)).toContain('auth.sign_in_failed')
  })

  it('a wrong password is invalid_credentials, never desk_role_only (even for an admin)', async () => {
    const res = await appCall(h.app, 'POST', '/api/v1/auth/app/password/sign-in', {
      school: school(),
      body: { identifier: emails.adminOnly, password: 'wrong password here' },
    })
    expect(res.body).toMatchObject({ error: { code: 'invalid_credentials' } })
  })

  it('school with TOTP required still signs a teacher+accountant into the app without TOTP, and the session cannot reach accountant routes', async () => {
    await h.db.pool.query(
      `UPDATE schools SET settings = jsonb_set(settings, '{auth}', '{"requireTotpForAdminAndAccountant": true}') WHERE id = $1`,
      [h.a.id],
    )
    h.runtime.deps.auth.schools.forget(school())
    try {
      const res = await staffTokens(emails.teacherAccountant)
      expect(res.status).toBe(200)
      const tokens = AppTokens.parse(res.body)
      expect(tokens.role).toBe('teacher')
      expect(tokens.roles).toEqual(['teacher'])
      const fees = await appCall(h.app, 'GET', '/api/v1/fees/concessions', {
        token: tokens.accessToken,
        school: school(),
      })
      expect(fees.status).toBe(403)
      expect((await appCall(h.app, 'GET', '/api/v1/me', { token: tokens.accessToken, school: school() })).status).toBe(
        200,
      )
    } finally {
      await h.db.pool.query(`UPDATE schools SET settings = settings - 'auth' WHERE id = $1`, [h.a.id])
    }
  })
})

describe('refresh and sign-out', () => {
  it('refresh returns new tokens', async () => {
    const first = AppTokens.parse((await staffTokens(emails.teacherAdmin)).body)
    const res = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', { body: { refreshToken: first.refreshToken } })
    expect(res.status).toBe(200)
    const next = AppTokens.parse(res.body)
    expect(next.accessToken).not.toBe(first.accessToken)
    expect(next.role).toBe('teacher')
    expect(next.roles).toEqual(['teacher'])
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token: first.accessToken, school: school() })).status).toBe(401)
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token: next.accessToken, school: school() })).status).toBe(200)
  })

  it('a reused refresh token answers refresh_reused, ends the session and is audited', async () => {
    const first = AppTokens.parse((await parentTokens()).body)
    const ok = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', { body: { refreshToken: first.refreshToken } })
    const second = AppTokens.parse(ok.body)
    const again = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', {
      body: { refreshToken: first.refreshToken },
    })
    expect(again.status).toBe(401)
    expect(again.body).toMatchObject({ error: { code: 'refresh_reused' } })
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token: second.accessToken, school: school() })).status).toBe(
      401,
    )
    const after = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', {
      body: { refreshToken: second.refreshToken },
    })
    expect(after.body).toMatchObject({ error: { code: 'refresh_invalid' } })
    expect(await auditActions(h, h.a.id)).toContain('auth.refresh_reused')
  })

  it('a refresh from another device is refresh_invalid', async () => {
    const first = AppTokens.parse((await parentTokens()).body)
    const res = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', {
      deviceId: randomUUID(),
      body: { refreshToken: first.refreshToken },
    })
    expect(res.body).toMatchObject({ error: { code: 'refresh_invalid' } })
  })

  it('a refresh after the role was removed signs out instead of looping', async () => {
    const first = AppTokens.parse((await staffTokens(emails.teacherAccountant)).body)
    const { rows } = await h.db.pool.query(
      `DELETE FROM user_roles WHERE school_id = $1 AND role = 'teacher'
         AND user_id = (SELECT id FROM users WHERE email = $2) RETURNING id, user_id`,
      [h.a.id, emails.teacherAccountant],
    )
    try {
      expect((await appCall(h.app, 'GET', '/api/v1/me', { token: first.accessToken, school: school() })).status).toBe(
        401,
      )
      const res = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', {
        body: { refreshToken: first.refreshToken },
      })
      expect(res.body).toMatchObject({ error: { code: 'refresh_invalid' } })
    } finally {
      await h.db.pool.query(
        `INSERT INTO user_roles (id, school_id, user_id, role, scope) VALUES ($1, $2, $3, 'teacher', 'own_sections')`,
        [rows[0].id, h.a.id, rows[0].user_id],
      )
    }
  })

  it('sign-out revokes', async () => {
    const tokens = AppTokens.parse((await parentTokens()).body)
    const out = await appCall(h.app, 'POST', '/api/v1/auth/app/sign-out', { token: tokens.accessToken })
    expect(out.status).toBe(204)
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token: tokens.accessToken, school: school() })).status).toBe(
      401,
    )
    const refresh = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', {
      body: { refreshToken: tokens.refreshToken },
    })
    expect(refresh.body).toMatchObject({ error: { code: 'refresh_invalid' } })
    expect(await auditActions(h, h.a.id)).toContain('auth.sign_out')
  })

  it("sign-out removes the phone's push registration", async () => {
    const tokens = AppTokens.parse((await parentTokens()).body)
    const fcmToken = `fcm-${randomUUID()}`
    const put = await appCall(h.app, 'PUT', '/api/v1/push/devices', {
      token: tokens.accessToken,
      school: school(),
      body: { fcmToken, platform: 'android', variant: 'staging' },
    })
    expect(put.status).toBe(204)
    const count = async () =>
      Number(
        (await h.db.pool.query(`SELECT count(*) AS n FROM push_devices WHERE fcm_token = $1`, [fcmToken])).rows[0].n,
      )
    expect(await count()).toBe(1)
    const out = await appCall(h.app, 'POST', '/api/v1/auth/app/sign-out', { token: tokens.accessToken })
    expect(out.status).toBe(204)
    expect(await count()).toBe(0)
  })

  it("sign-out with another school's X-School ends nothing", async () => {
    const tokens = AppTokens.parse((await parentTokens()).body)
    const out = await appCall(h.app, 'POST', '/api/v1/auth/app/sign-out', {
      token: tokens.accessToken,
      school: h.b.subdomain,
    })
    expect(out.status).toBe(401)
    expect((await appCall(h.app, 'GET', '/api/v1/me', { token: tokens.accessToken, school: school() })).status).toBe(
      200,
    )
  })

  it('sign-out without a session is 401', async () => {
    expect((await appCall(h.app, 'POST', '/api/v1/auth/app/sign-out', {})).status).toBe(401)
  })
})

describe('limits', () => {
  it('OTP limit is per device as well as per IP', async () => {
    const request = (deviceId: string, n: number) =>
      appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', {
        school: school(),
        deviceId,
        // A different number each time: the per-number limit is not what this tests.
        body: { phone: `+9198${String(era).padStart(3, '0')}${String(n).padStart(5, '0')}` },
      })
    const [d1, d2, d3, d4] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    let n = 0
    for (let i = 0; i < 6; i++) expect((await request(d1, n++)).status).toBe(202)
    expect((await request(d1, n++)).status).toBe(429) // device 1's allowance is used up …
    for (let i = 0; i < 6; i++) expect((await request(d2, n++)).status).toBe(202) // … device 2 has its own
    for (let i = 0; i < 6; i++) expect((await request(d3, n++)).status).toBe(202)
    // 19 hits on this IP so far (d1's refused one counted against the IP too): one more fits under the IP's 20, and
    // then the IP ceiling refuses every device.
    expect((await request(d4, n++)).status).toBe(202)
    expect((await request(d4, n++)).status).toBe(429)
  })
})

describe('fix round 1', () => {
  it('refresh is rate limited per IP (60 a minute)', async () => {
    for (let i = 0; i < 60; i++) {
      const res = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', { body: { refreshToken: 'x'.repeat(43) } })
      expect(res.status).toBe(401)
    }
    const limited = await appCall(h.app, 'POST', '/api/v1/auth/app/refresh', { body: { refreshToken: 'x'.repeat(43) } })
    expect(limited.status).toBe(429)
  }, 60_000)

  it("failed app sign-ins are audited with client 'app', and the web's still without it", async () => {
    const latestFailure = async () => {
      const { rows } = await h.db.pool.query(
        `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'auth.sign_in_failed'
          ORDER BY occurred_at DESC, id DESC LIMIT 1`,
        [h.a.id],
      )
      return rows[0].after as Record<string, unknown>
    }
    await appCall(h.app, 'POST', '/api/v1/auth/app/password/sign-in', {
      school: school(),
      body: { identifier: emails.teacherAdmin, password: 'wrong password here' },
    })
    expect(await latestFailure()).toMatchObject({ method: 'password', reason: 'wrong_password', client: 'app' })
    await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', { school: school(), body: { phone: h.phoneA } })
    const right = lastCode(h, h.phoneA)!
    await appCall(h.app, 'POST', '/api/v1/auth/app/otp/verify', {
      school: school(),
      body: { phone: h.phoneA, code: right === '000000' ? '111111' : '000000' },
    })
    expect(await latestFailure()).toMatchObject({ method: 'otp', reason: 'wrong_code', client: 'app' })
    const browser = new Browser(h.app, school())
    await browser.open()
    await browser.post('/api/v1/auth/password/sign-in', {
      identifier: emails.teacherAdmin,
      password: 'wrong again here',
    })
    const web = await latestFailure()
    expect(web).toMatchObject({ method: 'password', reason: 'wrong_password' })
    expect(web).not.toHaveProperty('client')
  })
})

describe('where they are served', () => {
  it('routes refuse off the api host', async () => {
    for (const path of ['otp/request', 'otp/verify', 'password/sign-in', 'refresh', 'sign-out']) {
      const res = await appCall(h.app, 'POST', `/api/v1/auth/app/${path}`, {
        host: 'auth-a.localhost',
        school: school(),
        body: {},
      })
      expect(res.status, path).toBe(404)
    }
    // A browser on a school's address doesn't reach them either.
    const browser = new Browser(h.app, school())
    await browser.open()
    expect((await browser.post('/api/v1/auth/app/otp/request', { phone: h.phoneA })).status).toBe(404)
  })
})

describe('parent side by code only (owner, 9 Dec 2026)', () => {
  it('an app password sign-in never carries the parent role; a parent-only account has no password sign-in', async () => {
    await seedSchoolUsers(
      h.appDb,
      h.a.id,
      [
        {
          name: 'Teacher Parent',
          email: 'teacher.parent@app.example',
          roles: ['parent', 'teacher'],
          password: PASSWORD,
        },
        { name: 'Only Parent', email: 'only.parent@app.example', roles: ['parent'], password: PASSWORD },
      ],
      { hasher: h.runtime.deps.auth.hasher },
    )
    const both = await appCall(h.app, 'POST', '/api/v1/auth/app/password/sign-in', {
      school: school(),
      body: { identifier: 'teacher.parent@app.example', password: PASSWORD },
    })
    expect(both.status).toBe(200)
    expect(both.body).toMatchObject({ role: 'teacher', roles: ['teacher'] })
    const parentOnly = await appCall(h.app, 'POST', '/api/v1/auth/app/password/sign-in', {
      school: school(),
      body: { identifier: 'only.parent@app.example', password: PASSWORD },
    })
    expect(parentOnly.status).toBe(401)
  })
})
