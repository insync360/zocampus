// Suspended schools are read-only (Prompt 7; PLAT-3) and v1.1 modules stay off outside the demo school (PLAT-9), end to
// end. Every write route the app mounts under /api/v1 is enumerated from the route table: a new one is covered
// automatically, and an exemption must be added to SUSPENDED_ALLOWED_WRITES (pinned below).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SchoolStatus } from '@shared/platform'
import { isAppOnlyPath } from '../../auth/middleware'
import { routeRegistrations } from '../../http/route-gates'
import { SUSPENDED_ALLOWED_WRITES } from '../../http/read-only'
import { seedSchoolUsers } from '../../db/seed/users'
import { Browser, createAuthHarness, lastCode, type Harness } from './auth-harness'

let h: Harness
const PASSWORD = 'correct horse battery'
const admins: Record<'a' | 'b' | 'c', string> = { a: '', b: '', c: '' }
let owner: string

beforeAll(async () => {
  h = await createAuthHarness()
  for (const k of ['a', 'b', 'c'] as const) {
    const school = h[k]
    const { rows } = await h.db.pool.query(
      `SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = 'N-001'`,
      [school.id],
    )
    const s = rows[0] as { id: string; name: string; phone: string; email: string }
    await seedSchoolUsers(
      h.appDb,
      school.id,
      [{ name: s.name, email: s.email, phone: s.phone, roles: ['admin'], staffId: s.id, password: PASSWORD }],
      { hasher: h.runtime.deps.auth.hasher },
    )
    admins[k] = s.email
  }
  // School C is the demo school (the seed marks Aarambh; here a fixture does).
  await h.db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [h.c.id])
  owner = (
    await h.db.pool.query(
      `INSERT INTO platform_users (id, email, name, role, password_hash, totp_secret)
       VALUES (gen_random_uuid(), 'owner@schoolos.test', 'Owner', 'owner', '$scrypt$test', 'v1:test') RETURNING id`,
    )
  ).rows[0].id
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

async function signIn(k: 'a' | 'b' | 'c') {
  const browser = new Browser(h.app, h[k].subdomain)
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', { identifier: admins[k], password: PASSWORD })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return browser
}

const move = (schoolId: string, from: string, to: string, reason: string | null = 'Test') =>
  h.db.platformPool.query('SELECT * FROM transition_school($1, $2, $3, $4, $5, null, now())', [
    schoolId,
    from,
    to,
    owner,
    reason,
  ])

let keys = 0
const key = () => `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}`

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
/** Every write registration under /api/v1, from the real app's route table. */
const writeRoutes = () => [
  ...new Set(
    routeRegistrations(h.app.routes)
      // The native app's own routes are served on the API host only (404 on a school's address).
      .filter((r) => WRITE.has(r.method) && r.path.startsWith('/api/v1/') && !isAppOnlyPath(r.path))
      .map((r) => `${r.method} ${r.path}`),
  ),
]

describe('a suspended school is read-only', { timeout: 60_000 }, () => {
  it('the exemptions are the sign-in, session and support-access-ending routes only (a reviewed list)', () => {
    expect([...SUSPENDED_ALLOWED_WRITES].sort()).toEqual(
      [
        'POST /api/v1/auth/otp/request',
        'POST /api/v1/auth/otp/verify',
        'POST /api/v1/auth/otp/choose-school',
        'POST /api/v1/auth/password/sign-in',
        'POST /api/v1/auth/password/forgot',
        'POST /api/v1/auth/password/reset',
        'POST /api/v1/auth/totp/setup',
        'POST /api/v1/auth/totp/verify',
        'POST /api/v1/auth/invites/preview',
        'POST /api/v1/auth/switch-role',
        'POST /api/v1/auth/sign-out',
        // Prompt 33: a support view starts and ends like a session; ending or declining an access always works.
        'POST /api/v1/auth/support/enter',
        'POST /api/v1/auth/support/exit',
        'POST /api/v1/support/access/revoke',
        'POST /api/v1/support/access/decline',
      ].sort(),
    )
    for (const route of SUSPENDED_ALLOWED_WRITES) expect(writeRoutes(), route).toContain(route)
  })

  it('every other write route answers 423 school_suspended; reads still work; resuming restores writes', async () => {
    const admin = await signIn('a')
    await move(h.a.id, 'live', 'suspended', 'Unpaid invoice')
    const refused = writeRoutes().filter((r) => !SUSPENDED_ALLOWED_WRITES.has(r))
    expect(refused).toEqual(
      expect.arrayContaining([
        'PUT /api/v1/settings/permissions',
        'POST /api/v1/auth/invites',
        'PUT /api/v1/settings/modules',
        'PUT /api/v1/settings/menus',
        // Prompt 9's people writes.
        'POST /api/v1/students',
        'PATCH /api/v1/students/:id',
        'PUT /api/v1/students/:id/enrolment',
        'PATCH /api/v1/guardians/:id',
        'POST /api/v1/students/:id/notes',
        'PUT /api/v1/students/:id/health',
        'POST /api/v1/students/:id/documents',
        'POST /api/v1/students/:id/documents/:docId/complete',
        'POST /api/v1/staff',
        'PATCH /api/v1/staff/:id',
        'POST /api/v1/staff/:id/documents',
      ]),
    )
    for (const route of refused) {
      const [method, path] = route.split(' ') as [string, string]
      const url = path.replaceAll(/:[a-zA-Z]+/g, '00000000-0000-4000-8000-000000000001')
      const r = await admin.request(method, url, {}, { headers: { 'idempotency-key': key() } })
      expect([r.status, (r.body as { error?: { code?: string } }).error?.code], route).toEqual([
        423,
        'school_suspended',
      ])
    }
    // Reads work, and the school's status says read-only.
    expect((await admin.get('/api/v1/me')).status).toBe(200)
    expect((await admin.get('/api/v1/settings/permissions')).status).toBe(200)
    const status = await admin.get<SchoolStatus>('/api/v1/school')
    expect(status.body).toMatchObject({ lifecycleState: 'suspended', readOnly: true })
    // Another school is untouched.
    const other = await signIn('b')
    const ok = await other.request(
      'PUT',
      '/api/v1/settings/permissions',
      { fields: { fee_dues: { teacher: true } } },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(ok.status).toBe(200)

    await move(h.a.id, 'suspended', 'live', null)
    const after = await admin.request(
      'PUT',
      '/api/v1/settings/permissions',
      { fields: { fee_dues: { teacher: true } } },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(after.status).toBe(200)
  })

  it('people can still sign in to a suspended school (read-only) and sign out', async () => {
    await move(h.b.id, 'live', 'suspended', 'On request')
    try {
      // The school directory caches a school for a minute; a new request sees it within that time at the latest.
      const browser = await signIn('b')
      expect((await browser.get<SchoolStatus>('/api/v1/school')).body.readOnly).toBe(true)
      expect((await browser.post('/api/v1/auth/sign-out')).status).toBe(200)
      expect((await browser.get('/api/v1/me')).status).toBe(401)
    } finally {
      await move(h.b.id, 'suspended', 'live', null)
    }
  })
})

describe('parents at a suspended school', { timeout: 60_000 }, () => {
  async function parentSignIn(subdomain: string, phone: string) {
    const browser = new Browser(h.app, subdomain)
    await browser.open()
    expect((await browser.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
    const r = await browser.post('/api/v1/auth/otp/verify', { phone, code: lastCode(h, phone)! })
    return { browser, r }
  }

  it('a returning parent signs in by code, read-only; one who never signed in is told the school is unavailable', async () => {
    const first = await parentSignIn('auth-a', h.phoneA)
    expect(first.r.status, JSON.stringify(first.r.body)).toBe(200)
    await move(h.a.id, 'live', 'suspended', 'Parent test')
    try {
      const again = await parentSignIn('auth-a', h.phoneA)
      expect(again.r.status, JSON.stringify(again.r.body)).toBe(200)
      expect((await again.browser.get<SchoolStatus>('/api/v1/school')).body.readOnly).toBe(true)
      // A parent at the same school who has never signed in has no role row yet, and none can be written now.
      const { rows } = await h.db.pool.query<{ phone: string }>(
        'SELECT phone FROM guardians WHERE school_id = $1 AND phone <> $2 ORDER BY phone DESC LIMIT 1',
        [h.a.id, h.phoneA],
      )
      const newcomer = await parentSignIn('auth-a', rows[0]!.phone)
      expect([newcomer.r.status, (newcomer.r.body as { error?: { code?: string } }).error?.code]).toEqual([
        403,
        'school_unavailable',
      ])
    } finally {
      await move(h.a.id, 'suspended', 'live', null)
    }
  })
})

describe('modules (v1.1 only in the demo school)', { timeout: 60_000 }, () => {
  it('a real school: v1.1 modules show as unavailable and off, and switching one on is refused with a typed code', async () => {
    const admin = await signIn('b')
    const status = await admin.get<SchoolStatus>('/api/v1/school')
    expect(status.body).toMatchObject({
      isDemo: false,
      readOnly: false,
      // Admissions (Phase 4) is available but off until switched on.
      modules: { adm: false, ops: false, ai: false, fin: true },
      available: { adm: true, ops: false, ai: false, fin: true },
    })
    const put = (body: unknown) =>
      admin.request<SchoolStatus & { error?: { code: string; details?: unknown } }>(
        'PUT',
        '/api/v1/settings/modules',
        body,
        {
          headers: { 'idempotency-key': key() },
        },
      )
    const refused = await put({ modules: { ops: true } })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatchObject({ code: 'module_unavailable', details: { modules: ['ops'] } })
    const off = await put({ modules: { fin: false } })
    expect(off.status).toBe(200)
    expect(off.body.modules).toMatchObject({ fin: false, stu: true })
    const back = await put({ modules: { fin: true, ai: false } })
    expect(back.body.modules.fin).toBe(true)
    const { rows } = await h.db.pool.query(
      `SELECT action, before, after FROM audit_log WHERE school_id = $1 AND action = 'settings.modules_changed' ORDER BY occurred_at, id`,
      [h.b.id],
    )
    expect(rows.map((r) => [r.before, r.after])).toEqual([
      [{ fin: true }, { fin: false }],
      [{ fin: false }, { fin: true }],
    ])
    // Admissions (Phase 4): a real school's admin may switch it on, and off again.
    const admissions = await put({ modules: { adm: true } })
    expect(admissions.status).toBe(200)
    expect(admissions.body.modules.adm).toBe(true)
    expect((await put({ modules: { adm: false } })).body.modules.adm).toBe(false)
  })

  it('the demo school can switch v1.1 modules on and off', async () => {
    const admin = await signIn('c')
    const status = await admin.get<SchoolStatus>('/api/v1/school')
    expect(status.body).toMatchObject({ isDemo: true, available: { adm: true, ops: true, ai: true } })
    const off = await admin.request<SchoolStatus>(
      'PUT',
      '/api/v1/settings/modules',
      { modules: { ai: false } },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(off.body.modules.ai).toBe(false)
    const on = await admin.request<SchoolStatus>(
      'PUT',
      '/api/v1/settings/modules',
      { modules: { ai: true } },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(on.body.modules.ai).toBe(true)
  })

  it('menus: a role gets a module, with View when it had none; refusals change nothing; schools stay apart', async () => {
    const admin = await signIn('b')
    const put = (who: typeof admin, menus: unknown) =>
      who.request<SchoolStatus & { error?: { code: string; details?: unknown } }>(
        'PUT',
        '/api/v1/settings/menus',
        { menus },
        { headers: { 'idempotency-key': key() } },
      )
    expect((await admin.get<SchoolStatus>('/api/v1/school')).body.menus).toEqual({})
    const viewOf = async (schoolId: string) =>
      (
        await h.db.pool.query(
          `SELECT level, allowed FROM role_permissions
            WHERE school_id = $1 AND role = 'accountant' AND module = 'com' AND allowed ORDER BY level`,
          [schoolId],
        )
      ).rows
    const elsewhere = await viewOf(h.a.id)

    const on = await put(admin, { com: { accountant: true }, rep: { accountant: false } })
    expect(on.status).toBe(200)
    expect(on.body.menus).toEqual({ com: { accountant: true }, rep: { accountant: false } })
    expect(await viewOf(h.b.id)).toEqual([{ level: 'view', allowed: true }])
    // Taking the menu away keeps the permission: that is the table's to change.
    const off = await put(admin, { com: { accountant: false } })
    expect(off.body.menus.com).toEqual({ accountant: false })
    expect(await viewOf(h.b.id)).toEqual([{ level: 'view', allowed: true }])

    const teacher = await put(admin, { fin: { teacher: true }, com: { accountant: true } })
    expect(teacher.status).toBe(400)
    expect(teacher.body.error).toMatchObject({ code: 'validation_failed', details: { menus: ['fin.teacher'] } })
    const later = await put(admin, { ops: { accountant: true } })
    expect(later.body.error).toMatchObject({ code: 'module_unavailable', details: { modules: ['ops'] } })
    expect((await put(admin, { zzz: { admin: true } })).status).toBe(400)
    expect((await put(admin, { fin: { owner: true } })).status).toBe(400)
    expect((await admin.get<SchoolStatus>('/api/v1/school')).body.menus).toEqual({
      com: { accountant: false },
      rep: { accountant: false },
    })

    // Another school saw none of it.
    const other = await signIn('c')
    expect((await other.get<SchoolStatus>('/api/v1/school')).body.menus).toEqual({})
    expect(await viewOf(h.a.id)).toEqual(elsewhere)

    const { rows } = await h.db.pool.query(
      `SELECT before, after FROM audit_log WHERE school_id = $1 AND action = 'settings.menus_changed' ORDER BY occurred_at, id`,
      [h.b.id],
    )
    expect(rows.map((r) => r.after)).toEqual([
      { 'com.accountant': true, 'rep.accountant': false },
      { 'com.accountant': false },
    ])
  })

  it('only admin and principal may change modules; everyone signed in may read the status', async () => {
    const { rows } = await h.db.pool.query(
      `SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = 'T-001'`,
      [h.b.id],
    )
    const t = rows[0] as { id: string; name: string; phone: string; email: string }
    await seedSchoolUsers(
      h.appDb,
      h.b.id,
      [{ name: t.name, email: t.email, phone: t.phone, roles: ['teacher'], staffId: t.id, password: PASSWORD }],
      { hasher: h.runtime.deps.auth.hasher },
    )
    const teacher = new Browser(h.app, 'auth-b')
    await teacher.open()
    await teacher.post('/api/v1/auth/password/sign-in', { identifier: t.email, password: PASSWORD })
    expect((await teacher.get('/api/v1/school')).status).toBe(200)
    const r = await teacher.request(
      'PUT',
      '/api/v1/settings/modules',
      { modules: { fin: false } },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(r.status).toBe(403)
    const menus = await teacher.request(
      'PUT',
      '/api/v1/settings/menus',
      { menus: { stu: { accountant: true } } },
      { headers: { 'idempotency-key': key() } },
    )
    expect(menus.status).toBe(403)
    expect((await new Browser(h.app, 'auth-b').get('/api/v1/school')).status).toBe(401)
  })
})
