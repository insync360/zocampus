// Onboarding a school and its settings (Prompt 8; PLAT-4, PLAT-5, CORE-7), end to end against Postgres: the platform
// owner onboards a school (seeded for its board and state, Draft, audited, idempotent), the first admin's invite is
// accepted and they sign in, the school's setup wizard persists, and the per-school settings validate and audit.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  OnboardSchoolRequest,
  OnboardSchoolResponse,
  PlatformSchoolSettingsView,
  SchoolProfileData,
  SetupProgress,
  SubdomainAvailability,
} from '@shared/onboarding'
import type { PlatformSchoolDetail } from '@shared/platform'
import { base32Decode, newTotpSecret, totpAt, TOTP_STEP_SECONDS } from '../../auth/crypto'
import { seedPlatformUser, seedSchoolUsers } from '../../db/seed/users'
import { Browser, createAuthHarness, lastLink, type Harness } from './auth-harness'

let h: Harness
const PASSWORD = 'correct horse battery'
const ownerSecret = newTotpSecret()
const supportSecret = newTotpSecret()
let owner: Browser
let support: Browser
let ownerId: string
let adminAEmail: string

const code = (secret: string) =>
  totpAt(base32Decode(secret), Math.floor(h.runtime.clock.now().getTime() / 1000 / TOTP_STEP_SECONDS))

async function platformSignIn(email: string, secret: string): Promise<Browser> {
  const b = new Browser(h.app)
  await b.get('/api/platform/me')
  expect((await b.post('/api/platform/auth/sign-in', { email, password: PASSWORD })).status).toBe(200)
  expect((await b.post('/api/platform/auth/totp', { code: code(secret) })).status).toBe(200)
  // The next TOTP code must come from a later step.
  h.runtime.clock.advance(TOTP_STEP_SECONDS * 1000)
  return b
}

beforeAll(async () => {
  h = await createAuthHarness()
  const deps = { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets }
  ownerId = await seedPlatformUser(
    h.platformDb,
    {
      email: 'owner@schoolos.test',
      name: 'Platform Owner',
      role: 'owner',
      password: PASSWORD,
      totpSecret: ownerSecret,
    },
    deps,
  )
  await seedPlatformUser(
    h.platformDb,
    { email: 'help@schoolos.test', name: 'Support', role: 'support', password: PASSWORD, totpSecret: supportSecret },
    deps,
  )
  owner = await platformSignIn('owner@schoolos.test', ownerSecret)
  support = await platformSignIn('help@schoolos.test', supportSecret)
  const { rows } = await h.db.pool.query(
    `SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = 'N-001'`,
    [h.a.id],
  )
  const s = rows[0] as { id: string; name: string; phone: string; email: string }
  adminAEmail = s.email
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: s.name, email: s.email, phone: s.phone, roles: ['admin'], staffId: s.id, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

let keys = 0
const key = () => `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}`
let ids = 0
const schoolId = () => `0192f000-0000-7000-8000-${String(++ids).padStart(12, '0')}`

function request(overrides: Partial<OnboardSchoolRequest> = {}): OnboardSchoolRequest {
  return {
    schoolId: schoolId(),
    name: 'Pilot School One',
    board: 'cbse',
    city: 'Bengaluru',
    state: 'Karnataka',
    address: '12 MG Road, Bengaluru 560001',
    gstin: '29AAGCB7383J1Z4',
    contactPhone: '98412 34567',
    contactEmail: 'Office@PilotOne.in',
    subdomain: 'pilot-one',
    plan: 'monthly',
    monthlyPricePaise: 1_000_000,
    annualDiscountPct: 0,
    modulesOff: ['hr'],
    classTemplate: 'nursery-10-2',
    admin: { name: 'Anil Kumar', channel: 'email', email: 'anil@pilotone.in' },
    startSetup: false,
    ...overrides,
  }
}

const onboard = (body: unknown, browser = owner, idempotencyKey = key()) =>
  browser.request<OnboardSchoolResponse & { error?: { code: string; details?: { path: string }[] } }>(
    'POST',
    '/api/platform/schools',
    body,
    { headers: { 'idempotency-key': idempotencyKey } },
  )

const count = async (table: string, school: string) =>
  (await h.db.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE school_id = $1`, [school]))
    .rows[0]!.n

const platformActions = async (school: string) =>
  (
    await h.db.pool.query<{ action: string }>(
      `SELECT action FROM platform_audit WHERE school_id = $1 ORDER BY occurred_at, id`,
      [school],
    )
  ).rows.map((r) => r.action)

let pilot: OnboardSchoolRequest
/** The first admin's invite token, from the link the outbox received. */
let pilotToken: string

describe('subdomain availability', () => {
  it('checks the format, reserved words and schools that exist', async () => {
    const check = async (name: string) =>
      (await owner.get<SubdomainAvailability>(`/api/platform/subdomain-availability?name=${encodeURIComponent(name)}`))
        .body
    expect(await check('pilot-one')).toEqual({ subdomain: 'pilot-one', available: true, problem: null })
    expect(await check('auth-a')).toMatchObject({
      available: false,
      problem: expect.stringContaining('Another school'),
    })
    expect(await check('www')).toMatchObject({ available: false, problem: 'That name is reserved. Choose another.' })
    expect(await check('platform')).toMatchObject({ available: false })
    expect(await check('Bad_Name')).toMatchObject({ available: false })
  })
})

describe('POST /api/platform/schools (CBSE, Karnataka, Nursery–10 × 2)', () => {
  let res: Awaited<ReturnType<typeof onboard>>

  beforeAll(async () => {
    pilot = request()
    res = await onboard(pilot)
  })

  it('creates the school in Draft, never the demo school, with the plan in paise', async () => {
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      schoolId: pilot.schoolId,
      subdomain: 'pilot-one',
      lifecycleState: 'draft',
      created: true,
      seeded: { classes: 13, sections: 26, subjects: 10, holidays: 11, templates: 6, numberSeries: 3 },
      // Left in Draft: nobody can sign in yet, so no invite goes out.
      invite: null,
    })
    expect(await count('staff_invites', pilot.schoolId)).toBe(0)
    const { rows } = await h.db.pool.query(
      `SELECT lifecycle_state, is_demo, board, state, gstin, plan, monthly_price_paise, grading_scheme, settings
         FROM schools WHERE id = $1`,
      [pilot.schoolId],
    )
    expect(rows[0]).toMatchObject({
      lifecycle_state: 'draft',
      is_demo: false,
      board: 'CBSE',
      state: 'Karnataka',
      gstin: '29AAGCB7383J1Z4',
      plan: 'monthly',
      monthly_price_paise: 1_000_000,
      grading_scheme: 'cbse',
    })
    expect(rows[0].settings).toMatchObject({
      modules: { hr: false, adm: false, ops: false, ai: false },
      profile: { phone: '+919841234567', email: 'office@pilotone.in' },
    })
  })

  it('seeds 2026-27 (April–March), classes and sections from the template', async () => {
    const { rows: years } = await h.db.pool.query(
      `SELECT label, starts_on::text, ends_on::text, is_current FROM academic_years WHERE school_id = $1`,
      [pilot.schoolId],
    )
    expect(years).toEqual([{ label: '2026-27', starts_on: '2026-04-01', ends_on: '2027-03-31', is_current: true }])
    expect(await count('classes', pilot.schoolId)).toBe(13)
    expect(await count('sections', pilot.schoolId)).toBe(26)
    const { rows } = await h.db.pool.query(
      `SELECT c.name, array_agg(s.name ORDER BY s.name) AS sections FROM classes c
         JOIN sections s ON s.school_id = c.school_id AND s.class_id = c.id
        WHERE c.school_id = $1 GROUP BY c.name, c.sort_order ORDER BY c.sort_order LIMIT 2`,
      [pilot.schoolId],
    )
    expect(rows).toEqual([
      { name: 'Nursery', sections: ['A', 'B'] },
      { name: 'LKG', sections: ['A', 'B'] },
    ])
  })

  it("seeds the board's subjects with the state's language, and Karnataka's holidays", async () => {
    const { rows: subjects } = await h.db.pool.query(`SELECT code FROM subjects WHERE school_id = $1 ORDER BY code`, [
      pilot.schoolId,
    ])
    expect(subjects.map((s) => s.code)).toEqual(['ART', 'CS', 'ENG', 'EVS', 'HIN', 'KAN', 'MAT', 'PE', 'SCI', 'SST'])
    const { rows: holidays } = await h.db.pool.query(
      `SELECT starts_on::text AS date, name, kind FROM holidays WHERE school_id = $1 ORDER BY starts_on`,
      [pilot.schoolId],
    )
    expect(holidays).toHaveLength(11)
    expect(holidays).toContainEqual({ date: '2026-11-01', name: 'Kannada Rajyotsava', kind: 'state' })
    expect(holidays[0]).toEqual({ date: '2026-04-14', name: 'Ambedkar Jayanti', kind: 'national' })
  })

  it('seeds the EN/HI/KN/TE templates, the number series, and the default permission table', async () => {
    const { rows: templates } = await h.db.pool.query(
      `SELECT key, bodies FROM message_templates WHERE school_id = $1 ORDER BY key`,
      [pilot.schoolId],
    )
    expect(templates).toHaveLength(6)
    const absent = templates.find((t) => t.key === 'tpl-absent')!
    expect(Object.keys(absent.bodies).sort()).toEqual(['en', 'hi', 'kn', 'te'])
    expect(absent.bodies.te).toContain('{student_name}')
    expect(absent.bodies.hi).toContain('{student_name}')
    const { rows: series } = await h.db.pool.query(
      `SELECT kind, financial_year, next_value::int FROM number_series WHERE school_id = $1 ORDER BY kind`,
      [pilot.schoolId],
    )
    expect(series).toEqual([
      { kind: 'invoice', financial_year: '2026-27', next_value: 1 },
      { kind: 'receipt', financial_year: '2026-27', next_value: 1 },
      { kind: 'tc', financial_year: '2026-27', next_value: 1 },
    ])
    expect(await count('role_permissions', pilot.schoolId)).toBe(198) // 11 modules (Hostel added Dec 2026) × 6 roles × 3
    expect(await count('field_permissions', pilot.schoolId)).toBe(24)
  })

  it('invites the first admin by email once the school is in Setup (the link goes to the outbox; on staging, the log)', async () => {
    const invite = (body: unknown) =>
      owner.request<{ error?: { code: string } }>(
        'POST',
        `/api/platform/schools/${pilot.schoolId}/admin-invite`,
        body,
        {
          headers: { 'idempotency-key': key() },
        },
      )
    const admin = { name: 'Anil Kumar', channel: 'email', email: 'anil@pilotone.in' }
    // In Draft the link couldn't work: refused.
    const early = await invite(admin)
    expect(early.status).toBe(409)
    expect(lastLink(h, 'anil@pilotone.in')).toBeUndefined()
    const moved = await owner.request(
      'POST',
      `/api/platform/schools/${pilot.schoolId}/transitions`,
      { to: 'setup' },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(moved.status).toBe(200)
    // Support can't invite; an owner can, and a second invite replaces the first (one staff record, reused).
    const bySupport = await support.request('POST', `/api/platform/schools/${pilot.schoolId}/admin-invite`, admin, {
      headers: { 'idempotency-key': key() },
    })
    expect(bySupport.status).toBe(403)
    expect((await invite({ ...admin, email: 'anil.k@pilotone.in' })).status).toBe(201)
    h.runtime.clock.advance(1000) // the second invite is the newer one
    expect((await invite(admin)).status).toBe(201)
    const { rows: all } = await h.db.pool.query(
      `SELECT revoked_at IS NOT NULL AS revoked FROM staff_invites WHERE school_id = $1 ORDER BY created_at, id`,
      [pilot.schoolId],
    )
    expect(all.map((r) => r.revoked)).toEqual([true, false])
    expect(await count('staff', pilot.schoolId)).toBe(1)
    const { rows } = await h.db.pool.query(
      `SELECT i.roles, i.channel, i.created_by, i.created_by_platform, st.name, st.email, st.employee_id
         FROM staff_invites i JOIN staff st ON st.school_id = i.school_id AND st.id = i.staff_id
        WHERE i.school_id = $1 AND i.revoked_at IS NULL`,
      [pilot.schoolId],
    )
    expect(rows).toEqual([
      {
        roles: ['admin'],
        channel: 'email',
        created_by: null,
        created_by_platform: ownerId,
        name: 'Anil Kumar',
        email: 'anil@pilotone.in',
        employee_id: expect.stringMatching(/^ADM-[0-9A-F]{6}$/),
      },
    ])
    const link = lastLink(h, 'anil@pilotone.in')!
    expect(link).toMatch(/\/sign-in\/invite\?school=pilot-one#token=/)
    pilotToken = link.split('#token=')[1]!
  })

  it('audits every step in platform_audit (no personal data)', async () => {
    // One transaction: every row has the same time, so compare them as a set.
    const actions = (await platformActions(pilot.schoolId)).sort()
    expect(actions).toEqual(
      [
        'school.created',
        'school.seeded.academic_year',
        'school.seeded.classes',
        'school.seeded.subjects',
        'school.seeded.grading',
        'school.seeded.holidays',
        'school.seeded.templates',
        'school.seeded.permissions',
        'school.seeded.number_series',
        'school.lifecycle_changed',
        'school.admin_invited',
        'school.admin_invited',
      ].sort(),
    )
    const { rows } = await h.db.pool.query(`SELECT after::text FROM platform_audit WHERE school_id = $1`, [
      pilot.schoolId,
    ])
    for (const r of rows) expect(r.after).not.toMatch(/anil@|pilotone\.in|98412/)
  })

  it('a retry with the same school id changes nothing and sends no second invite', async () => {
    const again = await onboard(pilot)
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ created: false, lifecycleState: 'setup', invite: null })
    expect(again.body.seeded).toEqual(res.body.seeded)
    expect(await count('classes', pilot.schoolId)).toBe(13)
    expect(await count('staff_invites', pilot.schoolId)).toBe(2)
    // The same Idempotency-Key replays the stored response.
    const k = key()
    const first = await onboard(
      request({
        subdomain: 'replay-one',
        name: 'Replay',
        admin: { name: 'R', channel: 'email', email: 'r@replay.in' },
      }),
      owner,
      k,
    )
    const replay = await owner.request('POST', '/api/platform/schools', undefined, {
      headers: { 'idempotency-key': k },
    })
    expect(first.status).toBe(201)
    expect(replay.status).toBe(422) // a different (empty) body under the same key
  })

  it('a duplicate subdomain is refused with a friendly error, and by the database', async () => {
    const dup = await onboard(request({ name: 'Another Pilot' }))
    expect(dup.status).toBe(409)
    expect(dup.body.error).toMatchObject({ code: 'subdomain_taken', details: [{ path: 'subdomain' }] })
    await expect(
      h.db.pool.query(`INSERT INTO schools (id, name, subdomain) VALUES (gen_random_uuid(), 'X', 'pilot-one')`),
    ).rejects.toMatchObject({ code: '23505' })
    const { rows } = await h.db.pool.query(`SELECT count(*)::int AS n FROM schools WHERE name = 'Another Pilot'`)
    expect(rows[0].n).toBe(0) // nothing half-made
  })
})

describe('other boards and states', () => {
  it('ICSE in Tamil Nadu, 1–12 × 3, moved to Setup straight away', async () => {
    const r = request({
      name: 'Chennai Senior',
      subdomain: 'chennai-senior',
      board: 'icse',
      state: 'Tamil Nadu',
      city: 'Chennai',
      gstin: '33AAACH7409R1Z8',
      classTemplate: '1-12-3',
      plan: 'annual',
      annualDiscountPct: 10,
      startSetup: true,
      admin: { name: 'Lakshmi', channel: 'phone', phone: '98400 11223' },
    })
    const res = await onboard(r)
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ lifecycleState: 'setup', seeded: { classes: 12, sections: 36, holidays: 5 } })
    const { rows: subjects } = await h.db.pool.query(`SELECT code FROM subjects WHERE school_id = $1`, [r.schoolId])
    expect(subjects.map((s) => s.code)).toEqual(
      expect.arrayContaining(['TAM', 'PHY', 'CHE', 'BIO', 'HCG', 'GEO', 'CA', 'ACC', 'ECO']),
    )
    expect(subjects.map((s) => s.code)).not.toContain('KAN')
    const { rows } = await h.db.pool.query(
      `SELECT lifecycle_state, grading_scheme, plan, annual_discount_pct FROM schools WHERE id = $1`,
      [r.schoolId],
    )
    expect(rows[0]).toEqual({
      lifecycle_state: 'setup',
      grading_scheme: 'icse',
      plan: 'annual',
      annual_discount_pct: 10,
    })
    // Created as Draft, then moved through transition_school (the timeline shows it).
    const detail = await owner.get<PlatformSchoolDetail>(`/api/platform/schools/${r.schoolId}`)
    expect(detail.body.timeline.map((e) => [e.from, e.to])).toEqual([['draft', 'setup']])
    expect(lastLink(h, '+919840011223')).toMatch(/school=chennai-senior/)
  })

  it('state board in Maharashtra: Marathi first, the state grading, national days plus Maharashtra Day', async () => {
    const r = request({
      name: 'Pune Vidyalaya',
      subdomain: 'pune-vidyalaya',
      board: 'state',
      state: 'Maharashtra',
      city: 'Pune',
      gstin: '27AAPFU0939F1ZV',
      classTemplate: '1-10-2',
      admin: { name: 'Pune Admin', channel: 'email', email: 'admin@pune.in' },
    })
    expect((await onboard(r)).status).toBe(201)
    const { rows } = await h.db.pool.query(
      `SELECT s.grading_scheme, (SELECT array_agg(code ORDER BY code) FROM subjects WHERE school_id = s.id) AS codes,
              (SELECT array_agg(name ORDER BY starts_on) FROM holidays WHERE school_id = s.id) AS holidays
         FROM schools s WHERE s.id = $1`,
      [r.schoolId],
    )
    expect(rows[0].grading_scheme).toBe('state')
    expect(rows[0].codes).toContain('MAR')
    expect(rows[0].holidays).toEqual([
      'Ambedkar Jayanti',
      'Maharashtra Day',
      'Independence Day',
      'Gandhi Jayanti',
      'Christmas',
      'Republic Day',
    ])
  })
})

describe('who may onboard, and validation', () => {
  it('a school session gets 401; the support role gets 403 and nothing is created', async () => {
    const staff = new Browser(h.app, 'auth-a')
    await staff.open()
    expect(
      (await staff.post('/api/v1/auth/password/sign-in', { identifier: adminAEmail, password: PASSWORD })).status,
    ).toBe(200)
    const r = request({ subdomain: 'not-made', name: 'Not Made' })
    expect((await onboard(r, staff)).status).toBe(401)
    expect((await staff.get('/api/platform/subdomain-availability?name=abc')).status).toBe(401)
    const bySupport = await onboard(r, support)
    expect(bySupport.status).toBe(403)
    expect((await support.get('/api/platform/subdomain-availability?name=abc')).status).toBe(200) // reading is fine
    const { rows } = await h.db.pool.query(`SELECT 1 FROM schools WHERE subdomain = 'not-made'`)
    expect(rows).toHaveLength(0)
  })

  it.each([
    ['a reserved subdomain', { subdomain: 'admin' }, 'subdomain'],
    ['a GSTIN from another state', { subdomain: 'gst-x', gstin: '27AAPFU0939F1ZV' }, 'gstin'],
    ['a GSTIN with a typo', { subdomain: 'gst-y', gstin: '29AAGCB7383J1Z5' }, 'gstin'],
    ['an unknown state', { subdomain: 'nowhere', state: 'Atlantis' }, 'state'],
    ['no admin address', { subdomain: 'no-admin', admin: { name: 'X', channel: 'phone' as const } }, 'admin.phone'],
    ['a bad contact email', { subdomain: 'bad-mail', contactEmail: 'office' }, 'contactEmail'],
  ])('refuses %s (400, the field named)', async (_, overrides, path) => {
    const res = await onboard(request(overrides))
    expect(res.status).toBe(400)
    expect(res.body.error).toMatchObject({ code: 'validation_failed', details: [{ path }] })
  })

  it('refuses a price in rupees by mistake (not an integer number of paise) and a discount over 50%', async () => {
    expect((await onboard({ ...request({ subdomain: 'price-one' }), monthlyPricePaise: 10_000.5 })).status).toBe(400)
    expect((await onboard({ ...request({ subdomain: 'disc-two' }), annualDiscountPct: 60 })).status).toBe(400)
  })
})

describe('the invited admin signs in and sets the school up', () => {
  let admin: Browser

  it('the replaced invite link no longer works', async () => {
    const replaced = lastLink(h, 'anil.k@pilotone.in')!.split('#token=')[1]!
    const b = new Browser(h.app, 'pilot-one')
    await b.open()
    const res = await b.post('/api/v1/auth/invites/accept', { token: replaced, password: 'harbour lights 2026' })
    expect(res.status).toBe(401)
  })

  it('the admin accepts the invite (the school is in Setup), sets a password and is signed in as admin', async () => {
    const token = pilotToken
    admin = new Browser(h.app, 'pilot-one')
    await admin.open()
    const accepted = await admin.post('/api/v1/auth/invites/accept', { token, password: 'harbour lights 2026' })
    expect(accepted.status).toBe(200)
    expect(accepted.body).toMatchObject({ status: 'signed_in', activeRole: 'admin' })
    // And can sign in again with the password.
    const again = new Browser(h.app, 'pilot-one')
    await again.open()
    const signIn = await again.post('/api/v1/auth/password/sign-in', {
      identifier: 'anil@pilotone.in',
      password: 'harbour lights 2026',
    })
    expect(signIn.status).toBe(200)
  })

  it('the platform can no longer invite a first admin once there is one', async () => {
    const res = await owner.request(
      'POST',
      `/api/platform/schools/${pilot.schoolId}/admin-invite`,
      { name: 'Someone', channel: 'email', email: 'someone@pilotone.in' },
      { headers: { 'idempotency-key': key() } },
    )
    expect(res.status).toBe(409)
  })

  it('GET /api/v1/setup: nothing done yet, with what the school was seeded with', async () => {
    const res = await admin.get<SetupProgress>('/api/v1/setup')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ done: 0, total: 7, steps: {} })
    expect(res.body.structure).toMatchObject({ board: 'CBSE', staff: 1, students: 0, channels: [], languages: ['en'] })
    expect(res.body.structure.classes).toHaveLength(13)
    expect(res.body.structure.classes[3]).toEqual({ name: '1', sections: ['A', 'B'] })
    expect(res.body.structure.subjects).toContain('Kannada')
  })

  it('steps go in order; a completed step persists across a reload and is audited', async () => {
    const put = (step: string, data: unknown) =>
      admin.request<SetupProgress & { error?: { code: string } }>(
        'PUT',
        `/api/v1/setup/steps/${step}`,
        { data },
        {
          headers: { 'idempotency-key': key() },
        },
      )
    const early = await put('year', {
      yearStart: '2026-04-01',
      yearEnd: '2027-03-31',
      terms: [{ name: 'Term I', from: '2026-04-01', to: '2027-03-31' }],
    })
    expect(early.status).toBe(409)
    expect(early.body.error?.code).toBe('conflict')
    const done = await put('profile', {})
    expect(done.status).toBe(200)
    expect(done.body.done).toBe(1)
    // A reload (a fresh GET) opens at the same place.
    const reload = await admin.get<SetupProgress>('/api/v1/setup')
    expect(reload.body.done).toBe(1)
    expect(reload.body.steps.profile).toBeDefined()
    // A term outside the year is refused; a good one saves.
    const bad = await put('year', {
      yearStart: '2026-04-01',
      yearEnd: '2027-03-31',
      terms: [{ name: 'Term I', from: '2026-03-01', to: '2026-09-30' }],
    })
    expect(bad.status).toBe(400)
    const year = await put('year', {
      yearStart: '2026-04-01',
      yearEnd: '2027-03-31',
      terms: [
        { name: 'Term I', from: '2026-04-01', to: '2026-09-30' },
        { name: 'Term II', from: '2026-10-01', to: '2027-03-31' },
      ],
    })
    expect(year.status).toBe(200)
    expect((await admin.get<SetupProgress>('/api/v1/setup')).body).toMatchObject({
      done: 2,
      steps: { year: { data: { terms: [{ name: 'Term I' }, { name: 'Term II' }] } } },
    })
    const { rows } = await h.db.pool.query(
      `SELECT action, entity_key FROM audit_log WHERE school_id = $1 AND action = 'setup.step_completed' ORDER BY occurred_at`,
      [pilot.schoolId],
    )
    expect(rows).toEqual([
      { action: 'setup.step_completed', entity_key: 'profile' },
      { action: 'setup.step_completed', entity_key: 'year' },
    ])
  })

  it('a step with data that does not fit is refused; channels must be ones the platform switched on', async () => {
    const put = (step: string, data: unknown) =>
      admin.request('PUT', `/api/v1/setup/steps/${step}`, { data }, { headers: { 'idempotency-key': key() } })
    expect((await put('classes', { classSubjects: { '1': ['English'] }, extra: true })).status).toBe(400)
    expect((await put('classes', { classSubjects: { '1': ['English'] } })).status).toBe(200)
    expect((await put('staff', { count: 1 })).status).toBe(200)
    expect((await put('students', { count: 0 })).status).toBe(200)
    expect((await put('fees', { skipped: true })).status).toBe(200)
    const sms = await put('messages', { channels: ['app', 'sms'], languages: ['English'], parentLanguage: 'English' })
    expect(sms.status).toBe(400)
    // Messages go out only in the languages the platform switched on (English only here).
    const hindi = await put('messages', { channels: ['app'], languages: ['English', 'Hindi'], parentLanguage: 'Hindi' })
    expect(hindi.status).toBe(400)
    const app = await put('messages', { channels: ['app'], languages: ['English'], parentLanguage: 'English' })
    expect(app.status).toBe(200)
    expect((await admin.get<SetupProgress>('/api/v1/setup')).body.done).toBe(7)
  })

  it('the profile saves to the API and is audited with the phone masked', async () => {
    const before = await admin.get<SchoolProfileData>('/api/v1/settings/profile')
    expect(before.body).toMatchObject({
      name: 'Pilot School One',
      board: 'CBSE',
      academicYear: '2026-27',
      academicYears: ['2026-27'],
      phone: '+919841234567',
      email: 'office@pilotone.in',
    })
    const saved = await admin.request<SchoolProfileData>(
      'PUT',
      '/api/v1/settings/profile',
      { name: 'Pilot School One (Main)', phone: '080 2663 4410', languages: ['English', 'Kannada'] },
      { headers: { 'idempotency-key': key() } },
    )
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({ name: 'Pilot School One (Main)', languages: ['English', 'Kannada'] })
    expect((await admin.get<SchoolProfileData>('/api/v1/settings/profile')).body.phone).toBe('080 2663 4410')
    const { rows } = await h.db.pool.query(
      `SELECT before, after FROM audit_log WHERE school_id = $1 AND action = 'settings.profile_changed'`,
      [pilot.schoolId],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].after.name).toBe('Pilot School One (Main)')
    expect(JSON.stringify(rows[0])).not.toContain('2663 4410')
    const bad = await admin.request(
      'PUT',
      '/api/v1/settings/profile',
      { email: 'nope' },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(bad.status).toBe(400)
  })

  it('a teacher can neither read nor save setup (settings.school.*: admin and principal)', async () => {
    const { rows } = await h.db.pool.query(
      `SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND staff_type = 'teaching' LIMIT 1`,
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
    expect(
      (await teacher.post('/api/v1/auth/password/sign-in', { identifier: t.email, password: PASSWORD })).status,
    ).toBe(200)
    expect((await teacher.get('/api/v1/setup')).status).toBe(403)
    expect((await teacher.get('/api/v1/settings/profile')).status).toBe(403)
    const put = await teacher.request(
      'PUT',
      '/api/v1/setup/steps/profile',
      { data: {} },
      {
        headers: { 'idempotency-key': key() },
      },
    )
    expect(put.status).toBe(403)
  })
})

describe('per-school settings (platform side)', () => {
  const put = (body: unknown, browser = owner) =>
    browser.request<PlatformSchoolSettingsView & { error?: { code: string; details?: { path: string }[] } }>(
      'PUT',
      `/api/platform/schools/${pilot.schoolId}/settings`,
      body,
      { headers: { 'idempotency-key': key() } },
    )

  it('reads the defaults and the first admin’s invite', async () => {
    const res = await owner.get<PlatformSchoolSettingsView>(`/api/platform/schools/${pilot.schoolId}/settings`)
    expect(res.status).toBe(200)
    expect(res.body.settings).toEqual({
      branding: { accent: 'admin', logoUrl: null },
      gradingScheme: 'cbse',
      numberFormats: { receipt: 'AY{YY}-{SEQ4}', tc: 'TC/{FY}/{SEQ3}', invoice: 'INV/{FY}/{SEQ4}' },
      languages: ['en'],
      channels: [],
      messagingCapPaise: 0,
      markupPct: 20,
      uatWhitelist: { phones: [], emails: [] },
      paymentMode: 'test',
    })
    expect(res.body).toMatchObject({ paymentModeEffective: 'test', isTraining: false })
    expect(res.body.adminInvite).toMatchObject({ name: 'Anil Kumar', channel: 'email', status: 'accepted' })
  })

  it('saves valid settings (phones normalised) and audits the change without the numbers', async () => {
    const res = await put({
      branding: { accent: 'teacher' },
      gradingScheme: 'state',
      numberFormats: { receipt: 'PS1/{FY}/{SEQ5}', tc: 'TC/{YYYY}/{SEQ3}', invoice: 'INV/{FY}/{SEQ4}' },
      languages: ['en', 'kn', 'te'],
      channels: ['sms'],
      messagingCapPaise: 500_000,
      markupPct: 25,
      uatWhitelist: { phones: ['98450 22187', '+919845022187'], emails: ['QA@PilotOne.in'] },
    })
    expect(res.status).toBe(200)
    expect(res.body.settings).toMatchObject({
      branding: { accent: 'teacher' },
      gradingScheme: 'state',
      channels: ['sms'],
      messagingCapPaise: 500_000,
      markupPct: 25,
      uatWhitelist: { phones: ['+919845022187'], emails: ['qa@pilotone.in'] },
    })
    const { rows } = await h.db.pool.query(
      `SELECT before, after FROM platform_audit WHERE school_id = $1 AND action = 'school.settings_changed'`,
      [pilot.schoolId],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].after).toMatchObject({ markupPct: 25, uatWhitelist: { phones: 1, emails: 1 } })
    expect(rows[0].before).toMatchObject({ markupPct: 20 })
    expect(JSON.stringify(rows[0])).not.toMatch(/22187|pilotone/)
    // The school now sees SMS in its setup step and may pick it.
    // (Its own row: app_user reads the platform's columns, never writes them.)
    await expect(
      h.db.appPool.query(`UPDATE schools SET messaging_markup_pct = 0 WHERE id = $1`, [pilot.schoolId]),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('a save that changes nothing writes no audit row', async () => {
    expect((await put({ markupPct: 25 })).status).toBe(200)
    const { rows } = await h.db.pool.query(
      `SELECT count(*)::int AS n FROM platform_audit WHERE school_id = $1 AND action = 'school.settings_changed'`,
      [pilot.schoolId],
    )
    expect(rows[0].n).toBe(1)
  })

  it.each([
    [
      'a number format without the running number',
      { numberFormats: { receipt: 'AY{YY}', tc: 'T{SEQ3}', invoice: 'I{SEQ3}' } },
      'numberFormats.receipt',
    ],
    ['languages without English', { languages: ['hi'] }, 'languages'],
    [
      'a whitelist number that is not a mobile',
      { uatWhitelist: { phones: ['12345'], emails: [] } },
      'uatWhitelist.phones.0',
    ],
    ['a whitelist email that is not one', { uatWhitelist: { phones: [], emails: ['qa'] } }, 'uatWhitelist.emails.0'],
  ])('refuses %s', async (_, body, path) => {
    const res = await put(body)
    expect(res.status).toBe(400)
    expect(res.body.error).toMatchObject({ code: 'validation_failed', details: [{ path }] })
  })

  it('refuses a colour outside the role accents, a negative cap and a markup over 100%', async () => {
    expect((await put({ branding: { accent: 'pink' } })).status).toBe(400)
    expect((await put({ messagingCapPaise: -1 })).status).toBe(400)
    expect((await put({ markupPct: 101 })).status).toBe(400)
  })

  it('support may read but not change settings', async () => {
    expect((await support.get(`/api/platform/schools/${pilot.schoolId}/settings`)).status).toBe(200)
    expect((await put({ markupPct: 30 }, support)).status).toBe(403)
  })
})

describe('the SECURITY DEFINER functions (what each lets a role reach)', () => {
  const minimalSeed = JSON.stringify({
    academic_year: { id: '0192f000-0000-7000-8000-00000000a001', label: '2026-27', starts_on: '2026-04-01' },
    classes: [],
    sections: [],
    subjects: [],
    holidays: [],
    templates: [],
    number_series: [],
  })
  const call = (
    pool: import('pg').Pool,
    platformUser: string,
    schoolJson: object,
    id = '0192f000-0000-7000-8000-00000000b001',
  ) =>
    pool.query('SELECT create_school($1, $2, $3, $4::jsonb, $5::jsonb) AS created', [
      id,
      platformUser,
      'req',
      JSON.stringify(schoolJson),
      minimalSeed,
    ])

  it('create_school always makes a Draft, non-demo school, whatever the payload says', async () => {
    const r = await call(h.db.platformPool, ownerId, {
      name: 'Sneaky',
      subdomain: 'sneaky-one',
      lifecycle_state: 'live',
      is_demo: true,
      plan: 'monthly',
      monthly_price_paise: 100,
    })
    expect(r.rows[0].created).toBe(true)
    const { rows } = await h.db.pool.query('SELECT lifecycle_state, is_demo FROM schools WHERE subdomain = $1', [
      'sneaky-one',
    ])
    expect(rows[0]).toEqual({ lifecycle_state: 'draft', is_demo: false })
    // The same id again with another subdomain is refused (OB001); with the same subdomain it is a no-op.
    await expect(call(h.db.platformPool, ownerId, { name: 'X', subdomain: 'other-one' })).rejects.toMatchObject({
      code: 'OB001',
    })
    expect((await call(h.db.platformPool, ownerId, { name: 'Sneaky', subdomain: 'sneaky-one' })).rows[0].created).toBe(
      false,
    )
  })

  it('only an enabled owner may call create_school and invite_school_admin; app_user may call neither', async () => {
    const { rows } = await h.db.pool.query("SELECT id FROM platform_users WHERE role = 'support'")
    await expect(
      call(
        h.db.platformPool,
        rows[0].id,
        { name: 'S', subdomain: 'by-support' },
        '0192f000-0000-7000-8000-00000000b002',
      ),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(call(h.db.appPool, ownerId, { name: 'S', subdomain: 'by-app' })).rejects.toMatchObject({
      code: '42501',
    })
    await expect(
      h.db.appPool.query(
        'SELECT invite_school_admin($1, $2, NULL, $3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, now(), now())',
        [h.a.id, ownerId, '0192f000-0000-7000-8000-00000000c001'],
      ),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('platform_user_enabled tells app_user a boolean only (an enabled owner); platform_app may not call it', async () => {
    const { rows: sup } = await h.db.pool.query("SELECT id FROM platform_users WHERE role = 'support'")
    const demoted = await h.db.appPool.query('SELECT platform_user_enabled($1) AS on', [sup[0].id])
    expect(demoted.rows[0].on).toBe(false)
    const r = await h.db.appPool.query(
      'SELECT platform_user_enabled($1) AS on, platform_user_enabled(gen_random_uuid()) AS off',
      [ownerId],
    )
    expect(r.rows[0]).toEqual({ on: true, off: false })
    await expect(h.db.platformPool.query('SELECT platform_user_enabled($1)', [ownerId])).rejects.toMatchObject({
      code: '42501',
    })
  })

  it("a school's own invite can never claim to be the platform's, and an invite's inviter and roles never change", async () => {
    const { rows } = await h.db.pool.query('SELECT id FROM staff WHERE school_id = $1 LIMIT 1', [h.a.id])
    const insert = (createdByPlatform: string | null) =>
      h.db.appPool.connect().then(async (client) => {
        try {
          await client.query('BEGIN')
          await client.query("SELECT set_config('app.school_id', $1, true)", [h.a.id])
          return await client.query(
            `INSERT INTO staff_invites (id, school_id, staff_id, roles, channel, sent_to_hash, token_hash, created_by,
                                        created_by_platform, created_at, expires_at)
             VALUES (gen_random_uuid(), $1, $2, '{admin}', 'email', repeat('a', 64), decode(repeat('ab', 32), 'hex'),
                     NULL, $3, now(), now() + interval '1 day')`,
            [h.a.id, rows[0].id, createdByPlatform],
          )
        } finally {
          await client.query('ROLLBACK')
          client.release()
        }
      })
    await expect(insert(ownerId)).rejects.toMatchObject({ code: '42501' })
    await expect(
      h.db.pool.query("UPDATE staff_invites SET roles = '{teacher}' WHERE school_id = $1", [pilot.schoolId]),
    ).rejects.toMatchObject({ code: '23001' })
    // A revoked (or used) link can't be revived or re-pointed, by anyone.
    for (const change of [
      'revoked_at = NULL',
      "expires_at = expires_at + interval '1 day'",
      "token_hash = decode(repeat('cd', 32), 'hex')",
      'accepted_at = NULL, accepted_user_id = NULL',
    ]) {
      await expect(
        h.db.pool.query(`UPDATE staff_invites SET ${change} WHERE school_id = $1`, [pilot.schoolId]),
      ).rejects.toMatchObject({ code: '23001' })
    }
  })
})

describe('the API creates schools only through create_school', () => {
  it('nothing in server/src outside the seed inserts into schools', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) {
          // The seeds: db/seed (the demo school) and ops/load (the load test's synthetic schools, Prompt 37): tooling
          // that never runs in the API.
          const dirPath = path.replace(/\\/g, '/')
          if (name !== '__tests__' && !dirPath.endsWith('db/seed') && !dirPath.endsWith('ops/load')) walk(path)
        } else if (name.endsWith('.ts')) {
          const text = readFileSync(path, 'utf8')
          if (/insert\(\s*(t\.)?schools\b|INSERT\s+INTO\s+schools\b/i.test(text)) offenders.push(path)
        }
      }
    }
    walk(root)
    expect(offenders).toEqual([])
  })
})
