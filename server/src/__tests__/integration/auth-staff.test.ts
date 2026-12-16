// Staff (AUTH-3, AUTH-4, AUTH-5) and the platform team (PLAT-1), end to end against Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import { base32Decode, newTotpSecret, totpAt, TOTP_STEP_SECONDS } from '../../auth/crypto'
import { deleteExpiredAuth } from '../../auth/cleanup'
import { PASSWORD_MAX_FAILURES } from '../../auth/lockout'
import { withSchool } from '../../db/school-scope'
import { seedPlatformUser, seedSchoolUsers } from '../../db/seed/users'
import { TEST_NOW } from '../helpers'
import {
  auditActions,
  Browser,
  createAuthHarness,
  DAY_MS,
  lastCode,
  lastLink,
  staffIdByEmployee,
  type Harness,
} from './auth-harness'
import { sql } from 'drizzle-orm'

let h: Harness
const PASSWORD = 'correct horse battery'
let principalEmail: string
let officeEmail: string
let teacherTwoEmail: string

beforeAll(async () => {
  h = await createAuthHarness()
  const hasher = h.runtime.deps.auth.hasher
  const staffRow = async (employeeId: string) => {
    const { rows } = await h.db.pool.query(
      'SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = $2',
      [h.a.id, employeeId],
    )
    return rows[0] as { id: string; name: string; phone: string; email: string }
  }
  const principal = await staffRow('P-001')
  const office = await staffRow('N-001')
  const teacherTwo = await staffRow('T-002')
  principalEmail = principal.email
  officeEmail = office.email
  teacherTwoEmail = teacherTwo.email
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [
      // Two real roles, so switching is possible.
      {
        name: principal.name,
        email: principal.email,
        phone: principal.phone,
        roles: ['principal', 'teacher'],
        staffId: principal.id,
        password: PASSWORD,
      },
      {
        name: office.name,
        email: office.email,
        phone: office.phone,
        roles: ['admin'],
        staffId: office.id,
        password: PASSWORD,
      },
    ],
    { hasher },
  )
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

let era = 0
beforeEach(() => {
  era += 1
  h.runtime.clock.set(Date.parse(TEST_NOW) + era * 1000 * DAY_MS)
  h.runtime.deps.auth.outbox?.clear()
})

async function signIn(browser: Browser, identifier: string, password = PASSWORD, extra: Record<string, unknown> = {}) {
  await browser.open()
  return browser.post('/api/v1/auth/password/sign-in', { identifier, password, ...extra })
}

function currentCode(secret: string, offsetSteps = 0) {
  const step = Math.floor(h.runtime.clock.now().getTime() / 1000 / TOTP_STEP_SECONDS) + offsetSteps
  return totpAt(base32Decode(secret), step)
}

describe('staff sign-in with a password', () => {
  it('signs in by email or phone, lands on the highest role, and /me shows the staff record', async () => {
    const browser = new Browser(h.app, 'auth-a')
    const r = await signIn(browser, principalEmail.toUpperCase())
    expect(r.body).toEqual({ status: 'signed_in', activeRole: 'principal' })
    const me = await browser.get<MeResponse>('/api/v1/me')
    expect(me.body.roles.map((x) => x.role)).toEqual(['principal', 'teacher'])
    expect(me.body.staff).toMatchObject({ employeeId: 'P-001' })
    expect(me.body.session.method).toBe('password')
    expect(me.body.children).toEqual([])
  })

  it('refuses a wrong password, an unknown person and a person with no role at this school, all alike', async () => {
    const browser = new Browser(h.app, 'auth-a')
    const wrong = await signIn(browser, principalEmail, 'not the password!')
    const unknown = await signIn(browser, 'nobody@nowhere.example', PASSWORD)
    const elsewhere = await signIn(new Browser(h.app, 'auth-b'), principalEmail)
    for (const r of [wrong, unknown, elsewhere]) {
      expect(r.status).toBe(401)
      expect(r.body).toMatchObject({ error: { code: 'invalid_credentials' } })
    }
    const actions = await auditActions(h, h.a.id)
    expect(actions).toContain('auth.sign_in_failed')
    expect(await auditActions(h, h.b.id)).toContain('auth.sign_in_failed')
  })

  it('needs a school address', async () => {
    const root = new Browser(h.app)
    const r = await signIn(root, principalEmail)
    expect(r.body).toMatchObject({ error: { code: 'school_required' } })
  })

  it('locks the sign-in name for 15 minutes after 10 wrong passwords', async () => {
    const browser = new Browser(h.app, 'auth-a')
    for (let i = 0; i < PASSWORD_MAX_FAILURES; i++)
      expect((await signIn(browser, officeEmail, 'wrong password!')).status).toBe(401)
    const locked = await signIn(browser, officeEmail)
    expect(locked.body).toMatchObject({ error: { code: 'account_locked' } })
    expect(await auditActions(h, h.a.id)).toContain('auth.lockout')
    h.runtime.clock.advance(15 * 60_000 + 1_000)
    expect((await signIn(browser, officeEmail)).body).toMatchObject({ status: 'signed_in' })
  })

  it('12 hours by default, on any device; 30 days idle only with "remember this device"; absolute limits hold', async () => {
    // The device the client reports never lengthens a session: a "phone" without remember gets 12 hours too.
    for (const device of ['desktop', 'phone']) {
      const browser = new Browser(h.app, 'auth-a')
      await signIn(browser, principalEmail, PASSWORD, { device })
      h.runtime.clock.advance(11 * 3600_000)
      expect((await browser.get('/api/v1/me')).status, device).toBe(200)
      h.runtime.clock.advance(1 * 3600_000 + 1_000)
      expect((await browser.get('/api/v1/me')).status, device).toBe(401) // 12 h absolute, even though just used
    }

    const remembered = new Browser(h.app, 'auth-a')
    await signIn(remembered, principalEmail, PASSWORD, { device: 'desktop', remember: true })
    for (let i = 0; i < 3; i++) {
      h.runtime.clock.advance(25 * DAY_MS)
      expect((await remembered.get('/api/v1/me')).status).toBe(200) // slides
    }
    h.runtime.clock.advance(20 * DAY_MS) // 95 days: past the 90-day absolute limit
    expect((await remembered.get('/api/v1/me')).status).toBe(401)

    const idle = new Browser(h.app, 'auth-a')
    await signIn(idle, principalEmail, PASSWORD, { remember: true })
    h.runtime.clock.advance(31 * DAY_MS)
    expect((await idle.get('/api/v1/me')).status).toBe(401)
  })
})

describe('sessions that stop being entitled', () => {
  it('twenty wrong passwords at once get no more than ten tries', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    const replies = await Promise.all(
      Array.from({ length: 2 * PASSWORD_MAX_FAILURES }, () =>
        browser.post('/api/v1/auth/password/sign-in', { identifier: officeEmail, password: 'wrong password!' }),
      ),
    )
    const codes = replies.map((r) => (r.body as { error: { code: string } }).error.code)
    expect(codes.filter((c) => c === 'invalid_credentials').length).toBeLessThanOrEqual(PASSWORD_MAX_FAILURES)
    expect((await signIn(browser, officeEmail)).body).toMatchObject({ error: { code: 'account_locked' } })
  })

  it('the email and the phone of one account share its 10 tries', async () => {
    const { rows } = await h.db.pool.query('SELECT phone FROM users WHERE email = $1', [officeEmail])
    const browser = new Browser(h.app, 'auth-a')
    for (let i = 0; i < 6; i++) await signIn(browser, officeEmail, 'wrong password!')
    for (let i = 0; i < 4; i++) await signIn(browser, rows[0].phone, 'wrong password!')
    // The account is locked now: even the right password through the phone doesn't sign in. It is answered like a
    // wrong password (Prompt 36), not "locked", so nobody can lock one sign-in name and then learn which other names
    // belong to the same person.
    const locked = await signIn(browser, rows[0].phone)
    expect(locked.status).toBe(401)
    expect(locked.body).toMatchObject({ error: { code: 'invalid_credentials' } })
  })

  it('a locked account answers its other sign-in names exactly like a name nobody has (Prompt 36)', async () => {
    const { rows } = await h.db.pool.query('SELECT phone FROM users WHERE email = $1', [principalEmail])
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    // Ten wrong through the email lock it; one more through the phone uses up the account's ten tries.
    for (let i = 0; i < PASSWORD_MAX_FAILURES; i++) await signIn(browser, principalEmail, 'wrong password!')
    await signIn(browser, rows[0].phone, 'wrong password!')
    const known = await signIn(browser, rows[0].phone, 'wrong password!')
    const unknown = await signIn(browser, '+919000000017', 'wrong password!')
    expect(known.status).toBe(unknown.status)
    expect(known.body).toEqual(unknown.body)
    expect(known.headers.get('retry-after')).toBe(unknown.headers.get('retry-after'))
  })

  it('a disabled person, or one whose role was removed, is signed out on the next request', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await signIn(browser, principalEmail)
    await browser.post('/api/v1/auth/switch-role', { role: 'teacher' })
    expect((await browser.get('/api/v1/me')).status).toBe(200)
    await h.db.pool.query(
      `DELETE FROM user_roles WHERE role = 'teacher' AND user_id = (SELECT id FROM users WHERE email = $1)`,
      [principalEmail],
    )
    expect((await browser.get('/api/v1/me')).status).toBe(401)
    await seedSchoolUsers(h.appDb, h.a.id, [{ name: 'x', email: principalEmail, roles: ['teacher'] }], {
      hasher: h.runtime.deps.auth.hasher,
    })
    const again = new Browser(h.app, 'auth-a')
    await signIn(again, principalEmail)
    await h.db.pool.query('UPDATE users SET disabled_at = now() WHERE email = $1', [principalEmail])
    try {
      expect((await again.get('/api/v1/me')).status).toBe(401)
      expect((await signIn(new Browser(h.app, 'auth-a'), principalEmail)).status).toBe(401)
    } finally {
      await h.db.pool.query('UPDATE users SET disabled_at = NULL WHERE email = $1', [principalEmail])
    }
  })

  it('when the school starts requiring TOTP, admin sessions without it stop, and switching into admin is refused', async () => {
    await seedSchoolUsers(h.appDb, h.a.id, [{ name: 'x', email: officeEmail, roles: ['teacher'] }], {
      hasher: h.runtime.deps.auth.hasher,
    })
    const admin = new Browser(h.app, 'auth-a')
    expect((await signIn(admin, officeEmail)).body).toMatchObject({ activeRole: 'admin' })
    const teacher = new Browser(h.app, 'auth-a')
    await signIn(teacher, officeEmail)
    await teacher.post('/api/v1/auth/switch-role', { role: 'teacher' })
    await withSchool(h.appDb, h.a.id, ({ tx }) =>
      tx.execute(sql`UPDATE schools SET settings = '{"auth":{"requireTotpForAdminAndAccountant":true}}'`),
    )
    try {
      expect((await admin.get('/api/v1/me')).status).toBe(401)
      expect((await teacher.get('/api/v1/me')).status).toBe(200)
      expect((await teacher.post('/api/v1/auth/switch-role', { role: 'admin' })).status).toBe(403)
    } finally {
      await withSchool(h.appDb, h.a.id, ({ tx }) => tx.execute(sql`UPDATE schools SET settings = '{}'`))
      await h.db.pool.query(
        `DELETE FROM user_roles WHERE role = 'teacher' AND user_id = (SELECT id FROM users WHERE email = $1)`,
        [officeEmail],
      )
    }
  })
})

describe('switching roles', () => {
  it('switches among the real roles only, with a new token each time', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await signIn(browser, principalEmail)
    const before = browser.cookies.get('sos_session')!
    const switched = await browser.post('/api/v1/auth/switch-role', { role: 'teacher' })
    expect(switched.body).toEqual({ status: 'signed_in', activeRole: 'teacher' })
    expect(browser.cookies.get('sos_session')).not.toBe(before)
    expect((await browser.get<MeResponse>('/api/v1/me')).body.activeRole).toBe('teacher')
    // The old token is worthless after the switch.
    const stale = new Browser(h.app, 'auth-a')
    stale.cookies.set('sos_session', before)
    expect((await stale.get('/api/v1/me')).status).toBe(401)
    expect((await browser.post('/api/v1/auth/switch-role', { role: 'accountant' })).status).toBe(403)
    expect(await auditActions(h, h.a.id)).toContain('auth.role_switch')
  })
})

describe('invites', () => {
  it('invite → link → set password → signed in; the link works once and for 7 days', async () => {
    const admin = new Browser(h.app, 'auth-a')
    await signIn(admin, officeEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-002')
    const key = '0192f3a4-5b6c-7d8e-9f01-23456789abc1'
    const created = await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': key } },
    )
    expect(created.status).toBe(201)
    // Idempotent, scoped to this person in this school.
    const replay = await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': key } },
    )
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    const { rows: keys } = await h.db.pool.query('SELECT scope, school_id FROM idempotency_keys WHERE key = $1', [key])
    expect(keys).toEqual([{ scope: expect.stringMatching(new RegExp(`^user:.+@${h.a.id}$`)), school_id: h.a.id }])

    const link = lastLink(h, teacherTwoEmail)!
    expect(link).toMatch(/\/sign-in\/invite\?school=auth-a#token=[A-Za-z0-9_-]{43}$/)
    const token = link.split('#token=')[1]!
    const { rows: stored } = await h.db.pool.query('SELECT encode(token_hash, $1) AS t FROM staff_invites', ['hex'])
    expect(JSON.stringify(stored)).not.toContain(token)

    const teacher = new Browser(h.app, 'auth-a')
    await teacher.open()
    expect((await teacher.post('/api/v1/auth/invites/preview', { token })).body).toMatchObject({
      name: 'Teacher Two',
      schoolName: 'Auth School A',
      roles: ['teacher'],
      hasPassword: false,
    })
    expect((await teacher.post('/api/v1/auth/invites/accept', { token, password: 'short' })).status).toBe(400)
    // A new password built on a common word or on the person's own name is refused on the password field (Prompt 36),
    // and leaves the link usable.
    for (const weak of ['Password@2026', 'TeacherTwo2026!']) {
      const refused = await teacher.post('/api/v1/auth/invites/accept', { token, password: weak })
      expect(refused.status, weak).toBe(400)
      expect(refused.body, weak).toMatchObject({
        error: { code: 'validation_failed', details: [{ path: 'password' }] },
      })
    }
    const accepted = await teacher.post('/api/v1/auth/invites/accept', { token, password: 'a brand new password' })
    expect(accepted.body).toEqual({ status: 'signed_in', activeRole: 'teacher' })
    expect((await teacher.get<MeResponse>('/api/v1/me')).body.staff).toMatchObject({ id: staffId })
    // Single use.
    const again = new Browser(h.app, 'auth-a')
    await again.open()
    expect((await again.post('/api/v1/auth/invites/accept', { token, password: 'another new password' })).status).toBe(
      401,
    )
    // The password works from now on.
    expect((await signIn(new Browser(h.app, 'auth-a'), teacherTwoEmail, 'a brand new password')).body).toMatchObject({
      status: 'signed_in',
    })
    // Expiry: a new invite, 7 days and a second later.
    await admin.post(
      '/api/v1/auth/invites',
      { staffId: await staffIdByEmployee(h, h.a.id, 'T-001'), roles: ['teacher'], channel: 'phone' },
      { headers: { 'idempotency-key': '0192f3a4-5b6c-7d8e-9f01-23456789abc2' } },
    )
    const phoneLink = h.runtime.deps.auth.outbox!.list().at(-1)!.link!
    h.runtime.clock.advance(7 * DAY_MS + 1_000)
    const late = new Browser(h.app, 'auth-a')
    await late.open()
    expect((await late.post('/api/v1/auth/invites/preview', { token: phoneLink.split('#token=')[1] })).status).toBe(401)
    expect(await auditActions(h, h.a.id)).toEqual(
      expect.arrayContaining(['auth.invite_created', 'auth.invite_accepted']),
    )
  })

  it('only the office invites, and an invite link is only good at its own school', async () => {
    const principalAsTeacher = new Browser(h.app, 'auth-a')
    await signIn(principalAsTeacher, principalEmail)
    await principalAsTeacher.post('/api/v1/auth/switch-role', { role: 'teacher' })
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-001')
    const refused = await principalAsTeacher.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['admin'], channel: 'email' },
      { headers: { 'idempotency-key': '0192f3a4-5b6c-7d8e-9f01-23456789abc3' } },
    )
    expect(refused.status).toBe(403)

    const admin = new Browser(h.app, 'auth-a')
    await signIn(admin, officeEmail)
    await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': '0192f3a4-5b6c-7d8e-9f01-23456789abc4' } },
    )
    const token = h.runtime.deps.auth.outbox!.list().at(-1)!.link!.split('#token=')[1]!
    const atB = new Browser(h.app, 'auth-b')
    await atB.open()
    expect((await atB.post('/api/v1/auth/invites/accept', { token, password: 'a brand new password' })).status).toBe(
      401,
    )
    // Nor can an admin at A invite B's staff.
    const { rows } = await h.db.pool.query('SELECT id FROM staff WHERE school_id = $1 LIMIT 1', [h.b.id])
    const cross = await admin.post(
      '/api/v1/auth/invites',
      { staffId: rows[0].id, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': '0192f3a4-5b6c-7d8e-9f01-23456789abc5' } },
    )
    expect(cross.status).toBe(404)
  })

  it('an emailed invite only reaches the account with that email, and dies if the record changes', async () => {
    const admin = new Browser(h.app, 'auth-a')
    await signIn(admin, officeEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-001')
    const { rows } = await h.db.pool.query('SELECT phone, email FROM staff WHERE id = $1', [staffId])
    const { phone, email } = rows[0] as { phone: string; email: string }
    // Someone else already owns the record's phone (a parent elsewhere, no password).
    await h.db.pool.query(`INSERT INTO users (id, name, phone) VALUES (gen_random_uuid(), 'Phone Owner', $1)`, [phone])
    const invite = async (key: string) => {
      await admin.post(
        '/api/v1/auth/invites',
        { staffId, roles: ['teacher'], channel: 'email' },
        { headers: { 'idempotency-key': key } },
      )
      return lastLink(h, email)!.split('#token=')[1]!
    }
    const token = await invite('0192f3a4-5b6c-7d8e-9f01-23456789abd1')
    const teacher = new Browser(h.app, 'auth-a')
    await teacher.open()
    expect((await teacher.post('/api/v1/auth/invites/preview', { token })).body).toMatchObject({ hasPassword: false })
    expect((await teacher.post('/api/v1/auth/invites/accept', { token, password: 'emailed invite pw' })).status).toBe(
      200,
    )
    const me = await teacher.get<MeResponse>('/api/v1/me')
    expect(me.body.user).toMatchObject({ email, phone: null })
    const owner = await h.db.pool.query(
      `SELECT u.name, c.password_hash FROM users u LEFT JOIN user_credentials c ON c.user_id = u.id WHERE u.phone = $1`,
      [phone],
    )
    expect(owner.rows).toEqual([{ name: 'Phone Owner', password_hash: null }])

    // A second invite, then the record's email is changed before it is used: the link no longer proves anything.
    const other = await staffIdByEmployee(h, h.a.id, 'P-001')
    await admin.post(
      '/api/v1/auth/invites',
      { staffId: other, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': '0192f3a4-5b6c-7d8e-9f01-23456789abd2' } },
    )
    const stale = lastLink(h, principalEmail)!.split('#token=')[1]!
    await h.db.pool.query(`UPDATE staff SET email = 'someone.else@example.com' WHERE id = $1`, [other])
    try {
      const late = new Browser(h.app, 'auth-a')
      await late.open()
      expect(
        (await late.post('/api/v1/auth/invites/accept', { token: stale, password: 'whatever pw 123' })).status,
      ).toBe(401)
    } finally {
      await h.db.pool.query(`UPDATE staff SET email = $2 WHERE id = $1`, [other, principalEmail])
    }
  })

  it("a principal can't hand out admin, principal or accountant; an admin can; and the inviter must still be entitled", async () => {
    const principal = new Browser(h.app, 'auth-a')
    await signIn(principal, principalEmail)
    // A staff member nobody has invited before.
    const { rows } = await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, email, joining_date)
       VALUES (gen_random_uuid(), $1, 'T-099', 'Fresh Teacher', 'teaching', 'fresh.teacher@auth-a.example.com', '2026-06-01')
       RETURNING id, email`,
      [h.a.id],
    )
    const staffId = rows[0].id as string
    const send = (b: Browser, roles: string[], key: string) =>
      b.post('/api/v1/auth/invites', { staffId, roles, channel: 'email' }, { headers: { 'idempotency-key': key } })
    for (const [roles, key] of [
      [['admin'], '0192f3a4-5b6c-7d8e-9f01-23456789ac01'],
      [['principal'], '0192f3a4-5b6c-7d8e-9f01-23456789ac02'],
      [['teacher', 'admin'], '0192f3a4-5b6c-7d8e-9f01-23456789ac03'],
      [['accountant'], '0192f3a4-5b6c-7d8e-9f01-23456789ac06'],
    ] as const) {
      expect((await send(principal, [...roles], key)).status, roles.join()).toBe(403)
    }
    const admin = new Browser(h.app, 'auth-a')
    await signIn(admin, officeEmail)
    // The admin's pending invite that hands out admin...
    expect((await send(admin, ['admin'], '0192f3a4-5b6c-7d8e-9f01-23456789ac05')).status).toBe(201)
    const adminLink = lastLink(h, rows[0].email)!
    // ...isn't cancelled by the principal's own invite for the same person.
    expect((await send(principal, ['teacher', 'counsellor'], '0192f3a4-5b6c-7d8e-9f01-23456789ac04')).status).toBe(201)
    const principalLink = lastLink(h, rows[0].email)!
    const { rows: pending } = await h.db.pool.query(
      'SELECT roles FROM staff_invites WHERE staff_id = $1 AND revoked_at IS NULL AND accepted_at IS NULL ORDER BY created_at',
      [staffId],
    )
    expect(pending.map((p) => p.roles)).toEqual([['admin'], ['teacher', 'counsellor']])

    // The principal loses the role before the link is used: it no longer works.
    await h.db.pool.query(
      `DELETE FROM user_roles WHERE role = 'principal' AND user_id = (SELECT id FROM users WHERE email = $1)`,
      [principalEmail],
    )
    try {
      const invitee = new Browser(h.app, 'auth-a')
      await invitee.open()
      const token = principalLink.split('#token=')[1]!
      expect(
        (await invitee.post('/api/v1/auth/invites/accept', { token, password: 'invitee password 1' })).status,
      ).toBe(401)
      // The admin's still does.
      const adminToken = adminLink.split('#token=')[1]!
      expect(
        (await invitee.post('/api/v1/auth/invites/accept', { token: adminToken, password: 'invitee password 1' })).body,
      ).toMatchObject({ status: 'signed_in', activeRole: 'admin' })
    } finally {
      await seedSchoolUsers(h.appDb, h.a.id, [{ name: 'x', email: principalEmail, roles: ['principal'] }], {
        hasher: h.runtime.deps.auth.hasher,
      })
    }
  })

  it('the admin and the principal can hand out the warden role; the warden signs in with the own_hostel scope', async () => {
    const { rows } = await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, email, joining_date)
       VALUES (gen_random_uuid(), $1, 'H-001', 'Night Warden', 'non_teaching', 'night.warden@auth-a.example.com', '2026-06-01')
       RETURNING id, email`,
      [h.a.id],
    )
    const staffId = rows[0].id as string
    const send = (b: Browser, key: string) =>
      b.post(
        '/api/v1/auth/invites',
        { staffId, roles: ['warden'], channel: 'email' },
        { headers: { 'idempotency-key': key } },
      )
    const principal = new Browser(h.app, 'auth-a')
    await signIn(principal, principalEmail)
    expect((await send(principal, '0192f3a4-5b6c-7d8e-9f01-23456789ad01')).status).toBe(201)
    const admin = new Browser(h.app, 'auth-a')
    await signIn(admin, officeEmail)
    expect((await send(admin, '0192f3a4-5b6c-7d8e-9f01-23456789ad02')).status).toBe(201)
    const token = lastLink(h, rows[0].email)!.split('#token=')[1]!
    const warden = new Browser(h.app, 'auth-a')
    await warden.open()
    expect(
      (await warden.post('/api/v1/auth/invites/accept', { token, password: 'a warden of the night' })).body,
    ).toEqual({
      status: 'signed_in',
      activeRole: 'warden',
    })
    const { rows: roles } = await h.db.pool.query(
      `SELECT ur.role, ur.scope FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE u.email = $1`,
      [rows[0].email],
    )
    expect(roles).toEqual([{ role: 'warden', scope: 'own_hostel' }])
  })

  it("a disabled inviter's links stop working", async () => {
    const admin = new Browser(h.app, 'auth-a')
    await signIn(admin, officeEmail)
    const { rows } = await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, email, joining_date)
       VALUES (gen_random_uuid(), $1, 'T-098', 'Second Fresh', 'teaching', 'second.fresh@auth-a.example.com', '2026-06-01')
       RETURNING id, email`,
      [h.a.id],
    )
    await admin.post(
      '/api/v1/auth/invites',
      { staffId: rows[0].id, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': '0192f3a4-5b6c-7d8e-9f01-23456789ac07' } },
    )
    const token = lastLink(h, rows[0].email)!.split('#token=')[1]!
    await h.db.pool.query('UPDATE users SET disabled_at = now() WHERE email = $1', [officeEmail])
    try {
      const invitee = new Browser(h.app, 'auth-a')
      await invitee.open()
      expect(
        (await invitee.post('/api/v1/auth/invites/accept', { token, password: 'invitee password 2' })).status,
      ).toBe(401)
    } finally {
      await h.db.pool.query('UPDATE users SET disabled_at = NULL WHERE email = $1', [officeEmail])
    }
    // Re-enabled, the same link works (nothing was consumed by the refusal).
    const invitee = new Browser(h.app, 'auth-a')
    await invitee.open()
    expect(
      (await invitee.post('/api/v1/auth/invites/accept', { token, password: 'invitee password 2' })).body,
    ).toMatchObject({
      status: 'signed_in',
    })
  })
})

describe('authenticator codes (TOTP)', () => {
  it('when the school requires it, admin sets one up after the password; the code works once', async () => {
    await withSchool(h.appDb, h.a.id, ({ tx }) =>
      tx.execute(sql`UPDATE schools SET settings = '{"auth":{"requireTotpForAdminAndAccountant":true}}'`),
    )
    try {
      const browser = new Browser(h.app, 'auth-a')
      const first = await signIn(browser, officeEmail)
      expect(first.body).toEqual({ status: 'totp_setup_required' })
      // Half signed in: nothing else works yet.
      expect((await browser.get('/api/v1/me')).status).toBe(401)
      const setup = await browser.post<{ secret: string; uri: string }>('/api/v1/auth/totp/setup')
      expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\/ZoCampus:/)
      const { rows } = await h.db.pool.query('SELECT totp_secret FROM user_credentials WHERE totp_secret IS NOT NULL')
      expect(JSON.stringify(rows)).not.toContain(setup.body.secret)
      const wrong = await browser.post('/api/v1/auth/totp/verify', { code: currentCode(newTotpSecret()) })
      expect(wrong.status).toBe(401)
      const pendingToken = browser.cookies.get('sos_session')
      const code = currentCode(setup.body.secret)
      const ok = await browser.post('/api/v1/auth/totp/verify', { code })
      expect(ok.body).toEqual({ status: 'signed_in', activeRole: 'admin' })
      expect(browser.cookies.get('sos_session')).not.toBe(pendingToken) // rotated
      expect((await browser.get('/api/v1/me')).status).toBe(200)

      // Next sign-in: the code just used is refused (same step); the next step's code works.
      const next = new Browser(h.app, 'auth-a')
      expect((await signIn(next, officeEmail)).body).toEqual({ status: 'totp_required' })
      expect((await next.post('/api/v1/auth/totp/setup')).status).toBe(409)
      expect((await next.post('/api/v1/auth/totp/verify', { code })).status).toBe(401)
      h.runtime.clock.advance(TOTP_STEP_SECONDS * 1000)
      expect(
        (await next.post('/api/v1/auth/totp/verify', { code: currentCode(setup.body.secret) })).body,
      ).toMatchObject({ status: 'signed_in' })
      expect(await auditActions(h, h.a.id)).toContain('auth.totp_enabled')
    } finally {
      await withSchool(h.appDb, h.a.id, ({ tx }) => tx.execute(sql`UPDATE schools SET settings = '{}'`))
    }
  })
})

describe('forgot password', () => {
  it('a code resets the password and ends every session', async () => {
    const existing = new Browser(h.app, 'auth-a')
    await signIn(existing, principalEmail)
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    expect((await browser.post('/api/v1/auth/password/forgot', { identifier: principalEmail })).body).toEqual({
      status: 'sent',
    })
    expect((await browser.post('/api/v1/auth/password/forgot', { identifier: 'ghost@nowhere.example' })).body).toEqual({
      status: 'sent',
    })
    const { rows } = await h.db.pool.query('SELECT phone FROM users WHERE email = $1', [principalEmail])
    const code = lastCode(h, rows[0].phone)!
    expect(code).toMatch(/^\d{6}$/)
    const reset = await browser.post('/api/v1/auth/password/reset', {
      identifier: principalEmail,
      code,
      password: 'the new password 2',
    })
    expect(reset.body).toEqual({ status: 'reset' })
    expect((await existing.get('/api/v1/me')).status).toBe(401)
    expect((await signIn(new Browser(h.app, 'auth-a'), principalEmail)).status).toBe(401)
    expect((await signIn(new Browser(h.app, 'auth-a'), principalEmail, 'the new password 2')).status).toBe(200)
    expect(await auditActions(h, h.a.id)).toContain('auth.password_reset')
    // Put it back for the other tests.
    await seedSchoolUsers(h.appDb, h.a.id, [{ name: 'x', email: principalEmail, roles: [], password: PASSWORD }], {
      hasher: h.runtime.deps.auth.hasher,
    })
  })
})

describe('the platform team', () => {
  const secret = newTotpSecret()
  beforeAll(async () => {
    await seedPlatformUser(
      h.platformDb,
      { email: 'owner@schoolos.test', name: 'Platform Owner', role: 'owner', password: PASSWORD, totpSecret: secret },
      { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets },
    )
  })

  it('email + password + code, 8-hour sessions, kept apart from school users', async () => {
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    const first = await browser.post('/api/platform/auth/sign-in', { email: 'OWNER@schoolos.test', password: PASSWORD })
    expect(first.body).toEqual({ status: 'totp_required' })
    expect((await browser.get('/api/platform/me')).status).toBe(401)
    expect((await browser.post('/api/platform/auth/totp', { code: currentCode(secret) })).body).toEqual({
      status: 'signed_in',
    })
    const me = await browser.get('/api/platform/me')
    expect(me.body).toMatchObject({ user: { email: 'owner@schoolos.test', role: 'owner' } })
    // A platform session is not a school session, and the reverse.
    expect((await browser.get('/api/v1/me', { school: 'auth-a' })).status).toBe(401)
    const staffBrowser = new Browser(h.app, 'auth-a')
    await signIn(staffBrowser, principalEmail)
    expect((await staffBrowser.get('/api/platform/me')).status).toBe(401)
    expect((await signIn(new Browser(h.app, 'auth-a'), 'owner@schoolos.test')).status).toBe(401)
    const schoolUserAtPlatform = new Browser(h.app)
    await schoolUserAtPlatform.get('/api/platform/me')
    expect(
      (await schoolUserAtPlatform.post('/api/platform/auth/sign-in', { email: principalEmail, password: PASSWORD }))
        .status,
    ).toBe(401)
    // 8 hours, used or not.
    h.runtime.clock.advance(7 * 3600_000)
    expect((await browser.get('/api/platform/me')).status).toBe(401) // idle 2 h passed
    const again = new Browser(h.app)
    await again.get('/api/platform/me')
    await again.post('/api/platform/auth/sign-in', { email: 'owner@schoolos.test', password: PASSWORD })
    await again.post('/api/platform/auth/totp', { code: currentCode(secret) })
    for (let i = 0; i < 7; i++) {
      h.runtime.clock.advance(3600_000)
      expect((await again.get('/api/platform/me')).status).toBe(200)
    }
    h.runtime.clock.advance(3600_000 + 1_000)
    expect((await again.get('/api/platform/me')).status).toBe(401)
    const { rows } = await h.db.pool.query(`SELECT realm, action FROM platform_audit WHERE realm = 'platform'`)
    expect(rows.map((r) => r.action)).toContain('auth.sign_in')
  })

  it('the cleanup job deletes platform sessions a day after they ended', async () => {
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    await browser.post('/api/platform/auth/sign-in', { email: 'owner@schoolos.test', password: PASSWORD })
    const count = async () => (await h.db.pool.query('SELECT count(*)::int AS n FROM platform_sessions')).rows[0].n
    expect(await count()).toBeGreaterThan(0)
    const later = new Date(h.runtime.clock.now().getTime() + 2 * DAY_MS)
    const result = await deleteExpiredAuth(h.runtime.deps.db, later, h.runtime.deps.platformDb)
    expect(result.platformSessions).toBeGreaterThan(0)
    expect(await count()).toBe(0)
  })

  it('a wrong code is refused and 5 lock the account', async () => {
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    await browser.post('/api/platform/auth/sign-in', { email: 'owner@schoolos.test', password: PASSWORD })
    const wrong = currentCode(secret, 5)
    for (let i = 0; i < 5; i++)
      expect((await browser.post('/api/platform/auth/totp', { code: wrong })).status).toBe(401)
    expect((await browser.post('/api/platform/auth/totp', { code: currentCode(secret) })).body).toMatchObject({
      error: { code: 'account_locked' },
    })
  })
})
