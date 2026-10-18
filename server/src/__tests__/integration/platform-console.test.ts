// The platform console API (Prompt 7; PLAT-2, PLAT-3): /api/platform/schools, /schools/:id, /schools/:id/transitions
// and /audit, end to end against Postgres. Only a platform session gets in; a school session is a stranger here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PlatformAuditPage, PlatformSchoolDetail, PlatformSchoolList, TransitionResponse } from '@shared/platform'
import { base32Decode, newTotpSecret, totpAt, TOTP_STEP_SECONDS } from '../../auth/crypto'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { seedPlatformUser, seedSchoolUsers } from '../../db/seed/users'
import { Browser, createAuthHarness, type Harness } from './auth-harness'

let h: Harness
const PASSWORD = 'correct horse battery'
const secret = newTotpSecret()
let owner: Browser
let ownerId: string
let draftId: string
let adminEmail: string

const code = () => totpAt(base32Decode(secret), Math.floor(h.runtime.clock.now().getTime() / 1000 / TOTP_STEP_SECONDS))

beforeAll(async () => {
  h = await createAuthHarness()
  ownerId = await seedPlatformUser(
    h.platformDb,
    { email: 'owner@schoolos.test', name: 'Platform Owner', role: 'owner', password: PASSWORD, totpSecret: secret },
    { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets },
  )
  const draft = syntheticSchool({ key: 'pc-draft', name: 'Draft School', students: 3, lifecycleState: 'draft' })
  draftId = (
    await loadSchool(h.appDb, h.platformDb, {
      ...draft,
      school: { ...draft.school, plan: 'monthly', monthlyPricePaise: 1_000_000 },
    })
  ).schoolId
  // An admin at school A, so its users list has someone and a school session exists to try the platform API with.
  const { rows } = await h.db.pool.query(
    `SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = 'N-001'`,
    [h.a.id],
  )
  const s = rows[0] as { id: string; name: string; phone: string; email: string }
  adminEmail = s.email
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: s.name, email: s.email, phone: s.phone, roles: ['admin'], staffId: s.id, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
  owner = new Browser(h.app)
  await owner.get('/api/platform/me')
  expect(
    (await owner.post('/api/platform/auth/sign-in', { email: 'owner@schoolos.test', password: PASSWORD })).status,
  ).toBe(200)
  expect((await owner.post('/api/platform/auth/totp', { code: code() })).status).toBe(200)
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

let keys = 0
const key = () => `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}`
const transition = (schoolId: string, body: unknown, idempotencyKey = key(), browser = owner) =>
  browser.request<TransitionResponse & { error?: { code: string; details?: { reasons?: string[] } } }>(
    'POST',
    `/api/platform/schools/${schoolId}/transitions`,
    body,
    { headers: { 'idempotency-key': idempotencyKey } },
  )

describe('who may use it', () => {
  it('nobody signed in, and a school session, get 401 on every console route', async () => {
    const anonymous = new Browser(h.app)
    await anonymous.get('/api/platform/me')
    const staff = new Browser(h.app, 'auth-a')
    await staff.open()
    expect(
      (await staff.post('/api/v1/auth/password/sign-in', { identifier: adminEmail, password: PASSWORD })).status,
    ).toBe(200)
    for (const browser of [anonymous, staff]) {
      expect((await browser.get('/api/platform/schools')).status).toBe(401)
      expect((await browser.get(`/api/platform/schools/${h.a.id}`)).status).toBe(401)
      expect((await browser.get('/api/platform/audit')).status).toBe(401)
      expect((await transition(h.a.id, { to: 'suspended', reason: 'x' }, key(), browser)).status).toBe(401)
    }
    // The platform session is no school session either.
    expect((await owner.get('/api/v1/me', { school: 'auth-a' })).status).toBe(401)
  })
})

describe('GET /api/platform/schools', () => {
  it('lists every school with state, plan, students, activity and go-live date', async () => {
    const r = await owner.get<PlatformSchoolList>('/api/platform/schools')
    expect(r.status).toBe(200)
    expect(r.body.total).toBe(4)
    const draft = r.body.schools.find((s) => s.id === draftId)!
    expect(draft).toMatchObject({
      name: 'Draft School',
      subdomain: 'pc-draft',
      lifecycleState: 'draft',
      plan: 'monthly',
      monthlyPricePaise: 1_000_000,
      students: 3,
      activeUsers7d: 0,
      lastActivityAt: null,
      goLiveOn: null,
      isDemo: false,
    })
    const a = r.body.schools.find((s) => s.id === h.a.id)!
    expect(a.students).toBe(4)
    expect(a.activeUsers7d).toBe(1) // the admin signed in above
    expect(a.lastActivityAt).not.toBeNull()
    expect(r.body.stateCounts).toMatchObject({ draft: 1, live: 3 })
  })

  it('prices are integer paise in the API (₹10,000 a month is 1,000,000), never rupees', async () => {
    const r = await owner.get<PlatformSchoolList>('/api/platform/schools?q=pc-draft')
    const price = r.body.schools[0]!.monthlyPricePaise
    expect(price).toBe(1_000_000)
    expect(Number.isInteger(price)).toBe(true)
    const detail = await owner.get<PlatformSchoolDetail>(`/api/platform/schools/${draftId}`)
    expect(detail.body.school.monthlyPricePaise).toBe(1_000_000)
  })

  it('filters by state, searches name and subdomain, and pages', async () => {
    const drafts = await owner.get<PlatformSchoolList>('/api/platform/schools?state=draft')
    expect(drafts.body.schools.map((s) => s.id)).toEqual([draftId])
    expect(drafts.body.stateCounts.live).toBe(3) // counts ignore the state filter
    const search = await owner.get<PlatformSchoolList>('/api/platform/schools?q=auth-b')
    expect(search.body.schools.map((s) => s.subdomain)).toEqual(['auth-b'])
    const byName = await owner.get<PlatformSchoolList>('/api/platform/schools?q=draft%20sch')
    expect(byName.body.schools.map((s) => s.id)).toEqual([draftId])
    const page2 = await owner.get<PlatformSchoolList>('/api/platform/schools?pageSize=3&page=2')
    expect(page2.body).toMatchObject({ total: 4, page: 2, pageSize: 3 })
    expect(page2.body.schools).toHaveLength(1)
    // A search with LIKE wildcards matches them literally.
    expect((await owner.get<PlatformSchoolList>('/api/platform/schools?q=%25')).body.total).toBe(0)
    expect((await owner.get('/api/platform/schools?state=archived')).status).toBe(400)
  })
})

describe('GET /api/platform/schools/:id', () => {
  it('gives the overview, facts, transitions with their reasons, settings and users', async () => {
    const r = await owner.get<PlatformSchoolDetail>(`/api/platform/schools/${h.a.id}`)
    expect(r.status).toBe(200)
    expect(r.body.school).toMatchObject({ id: h.a.id, lifecycleState: 'live', city: 'Mysuru', region: 'Karnataka' })
    expect(r.body.facts).toEqual({
      planRecorded: false,
      adminUsers: 1,
      activeStudents: 4,
      handoverSignedAt: null,
      isDemo: false,
      isTraining: false,
    })
    // Prompt 11: a live school sends and charges for real; nothing signed (it was seeded live), no sandbox.
    expect(r.body.testMode).toBeNull()
    expect(r.body.payment).toEqual({ configured: 'test', effective: 'test' })
    expect(r.body.training).toEqual({ parent: null, sandbox: null })
    expect(r.body.handover).toMatchObject({ state: 'live', complete: false, signedAt: null })
    expect(r.body.transitions.map((t) => [t.to, t.allowed])).toEqual([
      ['suspended', true],
      ['offboarded', true],
    ])
    expect(r.body.users).toEqual([expect.objectContaining({ roles: ['admin'], disabled: false })])
    expect(r.body.settings.modules).toMatchObject({ adm: false, fin: true })
  })

  it('404 for an unknown school, 400 for a malformed id', async () => {
    expect((await owner.get('/api/platform/schools/00000000-0000-4000-8000-000000000000')).status).toBe(404)
    expect((await owner.get('/api/platform/schools/nope')).status).toBe(400)
  })
})

describe('POST /api/platform/schools/:id/transitions', () => {
  it('moves Draft → Setup, records it on the timeline and in the platform audit', async () => {
    const r = await transition(draftId, { to: 'setup', reason: 'Contract signed' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ changed: true, school: { id: draftId, lifecycleState: 'setup' } })
    const detail = await owner.get<PlatformSchoolDetail>(`/api/platform/schools/${draftId}`)
    expect(detail.body.timeline[0]).toMatchObject({
      from: 'draft',
      to: 'setup',
      reason: 'Contract signed',
      actor: { id: ownerId, name: 'Platform Owner' },
    })
  })

  it('is blocked from Setup → UAT with the reasons (no admin yet), and changes nothing', async () => {
    const r = await transition(draftId, { to: 'uat' })
    expect(r.status).toBe(409)
    expect(r.body.error).toMatchObject({
      code: 'transition_blocked',
      details: { reasons: ['UAT needs at least one school admin who can sign in.'] },
    })
    const detail = await owner.get<PlatformSchoolDetail>(`/api/platform/schools/${draftId}`)
    expect(detail.body.school.lifecycleState).toBe('setup')
    expect(detail.body.transitions.find((t) => t.to === 'uat')).toMatchObject({
      allowed: false,
      reasons: ['UAT needs at least one school admin who can sign in.'],
    })
  })

  it('refuses a transition the state machine does not have', async () => {
    const r = await transition(draftId, { to: 'live' })
    expect(r.status).toBe(409)
    expect(r.body.error?.code).toBe('transition_not_allowed')
  })

  it('is idempotent: a repeated key replays, and asking for the current state again changes nothing', async () => {
    const k = key()
    const first = await transition(draftId, { to: 'uat' }, k)
    expect(first.status).toBe(409) // still blocked
    const school = syntheticSchool({ key: 'pc-idem', name: 'Idem School', students: 1, lifecycleState: 'draft' })
    const { schoolId } = await loadSchool(h.appDb, h.platformDb, {
      ...school,
      school: { ...school.school, plan: 'annual', monthlyPricePaise: 900_000 },
    })
    const once = key()
    const a = await transition(schoolId, { to: 'setup' }, once)
    const b = await transition(schoolId, { to: 'setup' }, once)
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(b.headers.get('idempotent-replayed')).toBe('true')
    const again = await transition(schoolId, { to: 'setup' })
    expect(again.body).toMatchObject({ changed: false, school: { lifecycleState: 'setup' } })
    const { rows } = await h.db.pool.query(
      `SELECT count(*)::int AS n FROM platform_audit WHERE school_id = $1 AND action = 'school.lifecycle_changed'`,
      [schoolId],
    )
    expect(rows[0].n).toBe(1)
    expect((await owner.request('POST', `/api/platform/schools/${schoolId}/transitions`, { to: 'uat' })).status).toBe(
      400, // no Idempotency-Key
    )
  })

  it('suspending needs a reason; offboarding needs the subdomain typed again', async () => {
    const school = syntheticSchool({ key: 'pc-off', name: 'Off School', students: 1, lifecycleState: 'live' })
    const { schoolId } = await loadSchool(h.appDb, h.platformDb, school)
    expect((await transition(schoolId, { to: 'suspended' })).body.error?.code).toBe('validation_failed')
    expect((await transition(schoolId, { to: 'suspended', reason: '   ' })).body.error?.code).toBe('validation_failed')
    expect((await transition(schoolId, { to: 'offboarded', reason: 'Left' })).body.error?.code).toBe(
      'validation_failed',
    )
    expect((await transition(schoolId, { to: 'offboarded', reason: 'Left', confirm: 'wrong' })).body.error?.code).toBe(
      'validation_failed',
    )
    const ok = await transition(schoolId, { to: 'offboarded', reason: 'Left', confirm: 'pc-off' })
    expect(ok.body).toMatchObject({ changed: true, school: { lifecycleState: 'offboarded' } })
    // Offboarded: nobody signs in any more.
    const b = new Browser(h.app, 'pc-off')
    await b.open()
    expect((await b.post('/api/v1/auth/password/sign-in', { identifier: 'x@y.z', password: 'whatever' })).status).toBe(
      403,
    )
  })

  it('404 for an unknown school', async () => {
    expect((await transition('00000000-0000-4000-8000-000000000000', { to: 'setup' })).status).toBe(404)
  })
})

describe('who may change what', () => {
  async function signInPlatform(email: string, totpSecret: string) {
    const b = new Browser(h.app)
    await b.get('/api/platform/me')
    expect((await b.post('/api/platform/auth/sign-in', { email, password: PASSWORD })).status).toBe(200)
    const step = Math.floor(h.runtime.clock.now().getTime() / 1000 / TOTP_STEP_SECONDS)
    expect((await b.post('/api/platform/auth/totp', { code: totpAt(base32Decode(totpSecret), step) })).status).toBe(200)
    return b
  }

  it('the support role reads the console but cannot move a school (403)', async () => {
    const supportSecret = newTotpSecret()
    await seedPlatformUser(
      h.platformDb,
      {
        email: 'support@schoolos.test',
        name: 'Support',
        role: 'support',
        password: PASSWORD,
        totpSecret: supportSecret,
      },
      { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets },
    )
    const support = await signInPlatform('support@schoolos.test', supportSecret)
    expect((await support.get('/api/platform/schools')).status).toBe(200)
    const r = await transition(h.b.id, { to: 'suspended', reason: 'x' }, key(), support)
    expect([r.status, r.body.error?.code]).toEqual([403, 'forbidden'])
    expect((await owner.get<PlatformSchoolDetail>(`/api/platform/schools/${h.b.id}`)).body.school.lifecycleState).toBe(
      'live',
    )
  })

  it('the demo school can never be offboarded', async () => {
    await h.db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [h.c.id])
    try {
      const r = await transition(h.c.id, { to: 'offboarded', reason: 'x', confirm: 'auth-c' })
      expect(r.status).toBe(409)
      expect(r.body.error).toMatchObject({ code: 'transition_blocked' })
      const detail = await owner.get<PlatformSchoolDetail>(`/api/platform/schools/${h.c.id}`)
      expect(detail.body.transitions.map((t) => [t.to, t.allowed])).toEqual([
        ['suspended', true],
        ['offboarded', false],
      ])
    } finally {
      await h.db.pool.query('UPDATE schools SET is_demo = false WHERE id = $1', [h.c.id])
    }
  })

  it('signing in again in the same browser ends the session it had (Prompt 36)', async () => {
    const secret3 = newTotpSecret()
    await seedPlatformUser(
      h.platformDb,
      { email: 'again@schoolos.test', name: 'Again', role: 'owner', password: PASSWORD, totpSecret: secret3 },
      { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets },
    )
    const first = await signInPlatform('again@schoolos.test', secret3)
    const old = new Browser(h.app)
    for (const [k, v] of first.cookies) old.cookies.set(k, v)
    expect((await old.get('/api/platform/schools')).status).toBe(200)
    // The same browser signs in again (the next authenticator step, so the code isn't a replay).
    h.runtime.clock.advance(30_000)
    expect(
      (await first.post('/api/platform/auth/sign-in', { email: 'again@schoolos.test', password: PASSWORD })).status,
    ).toBe(200)
    expect((await old.get('/api/platform/schools')).status).toBe(401)
  })

  it('a disabled platform user’s open session stops working at once', async () => {
    const secret2 = newTotpSecret()
    const id = await seedPlatformUser(
      h.platformDb,
      { email: 'leaver@schoolos.test', name: 'Leaver', role: 'owner', password: PASSWORD, totpSecret: secret2 },
      { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets },
    )
    const leaver = await signInPlatform('leaver@schoolos.test', secret2)
    expect((await leaver.get('/api/platform/schools')).status).toBe(200)
    await h.db.pool.query('UPDATE platform_users SET disabled_at = now() WHERE id = $1', [id])
    expect((await leaver.get('/api/platform/schools')).status).toBe(401)
    expect((await transition(h.b.id, { to: 'suspended', reason: 'x' }, key(), leaver)).status).toBe(401)
  })
})

describe('GET /api/platform/audit', () => {
  it('lists every platform action newest first, filterable by school and action, with names', async () => {
    const all = await owner.get<PlatformAuditPage>('/api/platform/audit')
    expect(all.status).toBe(200)
    expect(all.body.entries.some((e) => e.action === 'auth.sign_in' && e.realm === 'platform')).toBe(true)
    const times = all.body.entries.map((e) => e.occurredAt)
    expect([...times].sort().reverse()).toEqual(times)
    const forDraft = await owner.get<PlatformAuditPage>(`/api/platform/audit?school=${draftId}`)
    expect(forDraft.body.entries).toEqual([
      expect.objectContaining({
        action: 'school.lifecycle_changed',
        school: { id: draftId, name: 'Draft School' },
        actor: { type: 'platform', id: ownerId, name: 'Platform Owner' },
        before: { state: 'draft' },
        after: { state: 'setup' },
        reason: 'Contract signed',
      }),
    ])
    const lifecycle = await owner.get<PlatformAuditPage>('/api/platform/audit?action=school.*')
    expect(lifecycle.body.entries.every((e) => e.action.startsWith('school.'))).toBe(true)
    const paged = await owner.get<PlatformAuditPage>('/api/platform/audit?limit=1')
    expect(paged.body.entries).toHaveLength(1)
    const next = await owner.get<PlatformAuditPage>(`/api/platform/audit?limit=1&cursor=${paged.body.nextCursor}`)
    expect(next.body.entries[0]!.id).not.toBe(paged.body.entries[0]!.id)
    expect((await owner.get('/api/platform/audit?cursor=garbage')).status).toBe(400)
  })
})
