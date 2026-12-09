// "Copy invite link" (launch fix, 9 Dec 2026): the office takes a staff member's one-time sign-in link to share by
// hand (WhatsApp), since production has no SMS provider yet and SES is in its sandbox. The same invite as a sent one
// (same permission, roles, expiry, single use, audit), except: nothing goes to the SMS or email adapters, and the plain
// link comes back once, in the response that created it. It is never stored (only the token's sha256, as always; the
// idempotency key keeps no body), never logged, never in the audit, and a new link or invite kills the old one.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { seedSchoolUsers } from '../../db/seed/users'
import { TEST_NOW } from '../helpers'
import { Browser, createAuthHarness, DAY_MS, lastCode, lastLink, staffIdByEmployee, type Harness } from './auth-harness'

let h: Harness
const PASSWORD = 'correct horse battery'
let principalEmail: string
let officeEmail: string
let bOfficeEmail: string

beforeAll(async () => {
  h = await createAuthHarness()
  const hasher = h.runtime.deps.auth.hasher
  const staffRow = async (schoolId: string, employeeId: string) => {
    const { rows } = await h.db.pool.query(
      'SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = $2',
      [schoolId, employeeId],
    )
    return rows[0] as { id: string; name: string; phone: string; email: string }
  }
  const principal = await staffRow(h.a.id, 'P-001')
  const office = await staffRow(h.a.id, 'N-001')
  const bOffice = await staffRow(h.b.id, 'N-001')
  principalEmail = principal.email
  officeEmail = office.email
  bOfficeEmail = bOffice.email
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [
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
  await seedSchoolUsers(
    h.appDb,
    h.b.id,
    [
      {
        name: bOffice.name,
        email: bOffice.email,
        phone: bOffice.phone,
        roles: ['admin'],
        staffId: bOffice.id,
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

let keys = 0
const newKey = () => `0192f3a4-5b6c-7d8e-9f01-${(0x500000000000 + (keys += 1)).toString(16).padStart(12, '0')}`

async function signedIn(school: string, identifier: string) {
  const b = new Browser(h.app, school)
  await b.open()
  const r = await b.post('/api/v1/auth/password/sign-in', { identifier, password: PASSWORD })
  expect(r.body).toMatchObject({ status: 'signed_in' })
  return b
}

interface LinkReply {
  inviteId: string
  expiresAt: string
  link: string
  name: string
  channel: 'phone' | 'email'
}

const copyLink = (b: Browser, staffId: string, roles: string[] = ['teacher'], key = newKey()) =>
  b.post<LinkReply>('/api/v1/auth/invites/link', { staffId, roles }, { headers: { 'idempotency-key': key } })

const tokenOf = (link: string) => link.split('#token=')[1]!

async function preview(token: string) {
  const b = new Browser(h.app, 'auth-a')
  await b.open()
  return b.post('/api/v1/auth/invites/preview', { token })
}

describe('copy invite link', () => {
  it('returns the link once, sends nothing, stores and logs no token, and audits delivery "link"', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-002')
    const key = newKey()
    const logsBefore = h.runtime.logs.length
    const r = await copyLink(admin, staffId, ['teacher'], key)
    expect(r.status).toBe(201)
    expect(r.headers.get('cache-control')).toContain('no-store')
    expect(r.body).toMatchObject({ name: 'Teacher Two', channel: 'phone' })
    expect(r.body.link).toMatch(/\/sign-in\/invite\?school=auth-a#token=[A-Za-z0-9_-]{43}$/)
    // Same 7 days as a sent invite.
    expect(Date.parse(r.body.expiresAt) - h.runtime.clock.now().getTime()).toBe(7 * DAY_MS)
    const token = tokenOf(r.body.link)

    // Nothing reached the SMS or email adapters.
    expect(h.runtime.deps.auth.outbox!.list()).toEqual([])

    // Not stored anywhere: the invite keeps only the hash, the idempotency key keeps no body, the audit has no token.
    const { rows: invites } = await h.db.pool.query(
      `SELECT channel, encode(token_hash, 'hex') AS hash, sent_to_hash FROM staff_invites WHERE id = $1`,
      [r.body.inviteId],
    )
    expect(invites).toHaveLength(1)
    expect(JSON.stringify(invites)).not.toContain(token)
    const { rows: idem } = await h.db.pool.query('SELECT * FROM idempotency_keys WHERE key = $1', [key])
    expect(idem).toHaveLength(1)
    expect(JSON.stringify(idem)).not.toContain(token)
    const { rows: audit } = await h.db.pool.query(
      `SELECT actor_id, after FROM audit_log WHERE school_id = $1 AND action = 'auth.invite_created' ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [h.a.id],
    )
    expect(audit[0].after).toMatchObject({ staffId, roles: ['teacher'], channel: 'phone', delivery: 'link' })
    expect(JSON.stringify(audit)).not.toContain(token)
    // Not logged either.
    expect(JSON.stringify(h.runtime.logs.slice(logsBefore))).not.toContain(token)

    // Never returned again: a replay of the same key gets no body, and later reads don't carry it.
    const replay = await copyLink(admin, staffId, ['teacher'], key)
    expect(replay.status).toBe(409)
    expect(replay.body).toMatchObject({ error: { code: 'idempotency_already_processed' } })
    expect(JSON.stringify(replay.body)).not.toContain(token)
    for (const path of [`/api/v1/staff/${staffId}`, '/api/v1/staff', '/api/v1/me']) {
      const read = await admin.get(path)
      expect(read.status, path).toBe(200)
      expect(JSON.stringify(read.body), path).not.toContain(token)
    }

    // The link works like a sent one: preview, accept, signed in, then single use.
    expect((await preview(token)).body).toMatchObject({ name: 'Teacher Two', roles: ['teacher'], hasPassword: false })
    const teacher = new Browser(h.app, 'auth-a')
    await teacher.open()
    expect(
      (await teacher.post('/api/v1/auth/invites/accept', { token, password: 'a copied link password' })).body,
    ).toEqual({
      status: 'signed_in',
      activeRole: 'teacher',
    })
    const again = new Browser(h.app, 'auth-a')
    await again.open()
    expect((await again.post('/api/v1/auth/invites/accept', { token, password: 'another password 42' })).status).toBe(
      401,
    )
  })

  it('copying again (or sending) issues a fresh token and the old link dies', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-001')
    const first = tokenOf((await copyLink(admin, staffId)).body.link)
    expect((await preview(first)).status).toBe(200)
    const second = tokenOf((await copyLink(admin, staffId)).body.link)
    expect(second).not.toBe(first)
    expect((await preview(first)).status).toBe(401)
    expect((await preview(second)).status).toBe(200)

    // A sent invite replaces a copied link too, and the other way round.
    const { rows } = await h.db.pool.query('SELECT email FROM staff WHERE id = $1', [staffId])
    const sent = await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': newKey() } },
    )
    expect(sent.status).toBe(201)
    expect((await preview(second)).status).toBe(401)
    const emailed = tokenOf(lastLink(h, rows[0].email)!)
    expect((await preview(emailed)).status).toBe(200)
    const third = tokenOf((await copyLink(admin, staffId)).body.link)
    expect((await preview(emailed)).status).toBe(401)
    expect((await preview(third)).status).toBe(200)
  })

  it('an expired link is refused', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-001')
    const token = tokenOf((await copyLink(admin, staffId)).body.link)
    h.runtime.clock.advance(7 * DAY_MS + 1_000)
    expect((await preview(token)).status).toBe(401)
    const late = new Browser(h.app, 'auth-a')
    await late.open()
    expect((await late.post('/api/v1/auth/invites/accept', { token, password: 'too late password 1' })).status).toBe(
      401,
    )
  })

  it("school A can't copy a link for school B's staff, and A's link doesn't work at B", async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const bStaff = await staffIdByEmployee(h, h.b.id, 'T-001')
    const cross = await copyLink(admin, bStaff)
    expect(cross.status).toBe(404)
    expect(JSON.stringify(cross.body)).not.toContain('#token=')
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM staff_invites WHERE staff_id = $1', [bStaff])
    expect(rows[0].n).toBe(0)

    const token = tokenOf((await copyLink(admin, await staffIdByEmployee(h, h.a.id, 'T-002'))).body.link)
    const atB = new Browser(h.app, 'auth-b')
    await atB.open()
    expect((await atB.post('/api/v1/auth/invites/preview', { token })).status).toBe(401)
    // B's own admin can't reach A's staff either.
    const bAdmin = await signedIn('auth-b', bOfficeEmail)
    expect((await copyLink(bAdmin, await staffIdByEmployee(h, h.a.id, 'T-002'))).status).toBe(404)
  })

  it('only the office: a teacher gets 403, and a principal still may not hand out admin', async () => {
    const principal = await signedIn('auth-a', principalEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-001')
    expect((await copyLink(principal, staffId, ['admin'])).status).toBe(403)
    expect((await copyLink(principal, staffId, ['teacher'])).status).toBe(201)
    await principal.post('/api/v1/auth/switch-role', { role: 'teacher' })
    const refused = await copyLink(principal, staffId, ['teacher'])
    expect(refused.status).toBe(403)
    expect(JSON.stringify(refused.body)).not.toContain('#token=')
    expect(h.runtime.deps.auth.outbox!.list()).toEqual([])
  })

  it('needs a phone or an email to sign in with, and uses the email when there is no phone', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const { rows } = await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, email, joining_date)
       VALUES (gen_random_uuid(), $1, 'T-097', 'Email Only', 'teaching', 'email.only@auth-a.example.com', '2026-06-01')
       RETURNING id`,
      [h.a.id],
    )
    const r = await copyLink(admin, rows[0].id)
    expect(r.status).toBe(201)
    expect(r.body.channel).toBe('email')
    await h.db.pool.query('UPDATE staff SET email = NULL WHERE id = $1', [rows[0].id])
    const none = await copyLink(admin, rows[0].id)
    expect(none.status).toBe(400)
    expect(none.body).toMatchObject({ error: { code: 'validation_failed' } })
  })

  it('is rate-limited per person, like sending invites', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-001')
    let status = 0
    let made = 0
    for (let i = 0; i < 100 && status !== 429; i += 1) {
      status = (await copyLink(admin, staffId)).status
      if (status === 201) made += 1
    }
    expect(status).toBe(429)
    expect(made).toBe(60)
    // Sending shares the same allowance.
    const sent = await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': newKey() } },
    )
    expect(sent.status).toBe(429)
  }, 60_000)
})

describe('opening invite links on one school Wi-Fi (onboarding day)', () => {
  const randomToken = () => randomBytes(32).toString('base64url')

  it('has its own per-address allowance: 40 staff open links where 30 code checks would be refused', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-002')
    const token = tokenOf((await copyLink(admin, staffId)).body.link)
    // Use up the shared code/password check allowance (30 per address, the sign-in above took one): invite links
    // don't share it.
    for (let i = 0; i < 30; i += 1) {
      const parent = new Browser(h.app, 'auth-a')
      await parent.open()
      await parent.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: '000000' })
    }
    for (let i = 0; i < 40; i += 1) {
      const r = await preview(randomToken())
      expect(r.status, `link ${i + 1}`).toBe(401)
    }
    const parent = new Browser(h.app, 'auth-a')
    await parent.open()
    expect((await parent.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: '000000' })).status).toBe(429)
    // A real link still opens.
    expect((await preview(token)).status).toBe(200)
  }, 60_000)

  it('one link gets 20 checks per 15 minutes; others are unaffected; the 429 says how long to wait', async () => {
    const token = randomToken()
    for (let i = 0; i < 20; i += 1) expect((await preview(token)).status).toBe(401)
    const refused = await preview(token)
    expect(refused.status).toBe(429)
    expect(refused.body).toMatchObject({ error: { code: 'rate_limited' } })
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    const accept = new Browser(h.app, 'auth-a')
    await accept.open()
    expect((await accept.post('/api/v1/auth/invites/accept', { token, password: 'some password 123' })).status).toBe(
      429,
    )
    expect((await preview(randomToken())).status).toBe(401)
  })

  it('the address ceiling is 200 checks per 15 minutes', async () => {
    let status = 0
    let allowed = 0
    for (let i = 0; i < 260 && status !== 429; i += 1) {
      status = (await preview(randomToken())).status
      if (status === 401) allowed += 1
    }
    expect(status).toBe(429)
    expect(allowed).toBe(200)
  }, 120_000)
})

describe("a copied link onto someone's existing account (review fix, 9 Dec 2026)", () => {
  let staffSeq = 0
  /** A new staff record at A whose phone is `phone` (a wrong or hostile record, say). */
  async function staffWithPhone(phone: string, name = 'Linked Person') {
    staffSeq += 1
    const { rows } = await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, phone, joining_date)
       VALUES (gen_random_uuid(), $1, $2, $3, 'teaching', $4, '2026-06-01') RETURNING id`,
      [h.a.id, `T-L${staffSeq}`, name, phone],
    )
    return rows[0].id as string
  }

  /** The parent at school B signs in by code once, so their account exists (no password) with the parent role. */
  async function parentAtB(): Promise<string> {
    const parent = new Browser(h.app, 'auth-b')
    await parent.open()
    expect((await parent.post('/api/v1/auth/otp/request', { phone: h.phoneB })).status).toBe(202)
    const code = lastCode(h, h.phoneB)!
    expect((await parent.post('/api/v1/auth/otp/verify', { phone: h.phoneB, code })).body).toMatchObject({
      status: 'signed_in',
    })
    const { rows } = await h.db.pool.query('SELECT id FROM users WHERE phone = $1', [h.phoneB])
    return rows[0].id as string
  }

  const passwordOf = async (userId: string) =>
    (await h.db.pool.query('SELECT password_hash FROM user_credentials WHERE user_id = $1', [userId])).rows[0]
      ?.password_hash ?? null

  async function accept(token: string, password: string, code?: string) {
    const b = new Browser(h.app, 'auth-a')
    await b.open()
    return b.post('/api/v1/auth/invites/accept', { token, password, ...(code ? { code } : {}) })
  }

  async function signInAt(school: string, identifier: string, password: string) {
    const b = new Browser(h.app, school)
    await b.open()
    return b.post('/api/v1/auth/password/sign-in', { identifier, password })
  }

  it("B's parent: no password and no link without the code; the wrong or an expired code is refused", async () => {
    const parentId = await parentAtB()
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffWithPhone(h.phoneB)
    const token = tokenOf((await copyLink(admin, staffId)).body.link)
    h.runtime.deps.auth.outbox!.clear()

    // The holder sets a password: nothing changes, a code goes to the address instead.
    const first = await accept(token, 'attacker chosen pw 1')
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ status: 'code_required', channel: 'phone', sentTo: expect.stringMatching(/\*/) })
    expect(lastCode(h, h.phoneB)).toMatch(/^\d{6}$/)
    expect(await passwordOf(parentId)).toBeNull()
    const linked = await h.db.pool.query('SELECT user_id FROM staff WHERE id = $1', [staffId])
    expect(linked.rows[0].user_id).toBeNull()
    expect((await signInAt('auth-b', h.phoneB, 'attacker chosen pw 1')).status).toBe(401)

    // A wrong code: refused, still nothing set.
    const wrong = await accept(token, 'attacker chosen pw 1', lastCode(h, h.phoneB) === '000000' ? '111111' : '000000')
    expect(wrong.status).toBe(401)
    expect(wrong.body).toMatchObject({ error: { code: 'invalid_code' } })
    expect(await passwordOf(parentId)).toBeNull()

    // An expired code: refused.
    const stale = lastCode(h, h.phoneB)!
    h.runtime.clock.advance(5 * 60_000 + 1_000)
    expect((await accept(token, 'attacker chosen pw 1', stale)).status).toBe(401)
    expect(await passwordOf(parentId)).toBeNull()
    // Neither the code nor the attempt left a password that signs in at B.
    expect((await signInAt('auth-b', h.phoneB, 'attacker chosen pw 1')).status).toBe(401)
    // The link itself is still open (nothing was claimed).
    expect((await preview(token)).status).toBe(200)
  })

  it('asking for codes is limited like sign-in codes (3 per number per 15 minutes)', async () => {
    await h.db.pool.query(
      `INSERT INTO users (id, name, phone) VALUES (gen_random_uuid(), 'A Parent', $1)
      ON CONFLICT (phone) DO NOTHING`,
      [h.phoneA],
    )
    const admin = await signedIn('auth-a', officeEmail)
    const token = tokenOf((await copyLink(admin, await staffWithPhone(h.phoneA))).body.link)
    for (let i = 0; i < 3; i += 1) expect((await accept(token, 'a good long password 7')).status).toBe(200)
    const limited = await accept(token, 'a good long password 7')
    expect(limited.status).toBe(429)
    expect(limited.body).toMatchObject({ error: { code: 'rate_limited' } })
  })

  it('with the right code from the address, the person sets the password and joins', async () => {
    const parentId = await parentAtB()
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffWithPhone(h.phoneB, 'Parent Turned Teacher')
    const token = tokenOf((await copyLink(admin, staffId)).body.link)
    expect((await accept(token, 'my own new password 9')).body).toMatchObject({ status: 'code_required' })
    const accepted = await accept(token, 'my own new password 9', lastCode(h, h.phoneB)!)
    expect(accepted.body).toEqual({ status: 'signed_in', activeRole: 'teacher' })
    expect(await passwordOf(parentId)).not.toBeNull()
    const linked = await h.db.pool.query('SELECT user_id FROM staff WHERE id = $1', [staffId])
    expect(linked.rows[0].user_id).toBe(parentId)
    expect((await signInAt('auth-a', h.phoneB, 'my own new password 9')).body).toMatchObject({ status: 'signed_in' })
    // Used once.
    expect((await accept(token, 'my own new password 9', lastCode(h, h.phoneB)!)).status).toBe(401)
  })

  it('the preview is the same for a new address and an account with no password', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    await h.db.pool.query(
      `INSERT INTO users (id, name, phone) VALUES (gen_random_uuid(), 'A Parent', $1)
      ON CONFLICT (phone) DO NOTHING`,
      [h.phoneA],
    )
    const existing = tokenOf((await copyLink(admin, await staffWithPhone(h.phoneA, 'Same Name'))).body.link)
    const fresh = tokenOf((await copyLink(admin, await staffWithPhone('+919800011122', 'Same Name'))).body.link)
    const a = await preview(existing)
    const b = await preview(fresh)
    expect(a.status).toBe(200)
    expect(a.body).toEqual(b.body)
    expect(a.body).toMatchObject({ hasPassword: false })
  })

  it('an account with a password proves it by password, as before (no code)', async () => {
    const { rows } = await h.db.pool.query('SELECT phone FROM users WHERE email = $1', [bOfficeEmail])
    const admin = await signedIn('auth-a', officeEmail)
    const token = tokenOf((await copyLink(admin, await staffWithPhone(rows[0].phone))).body.link)
    h.runtime.deps.auth.outbox!.clear()
    expect((await preview(token)).body).toMatchObject({ hasPassword: true })
    expect((await accept(token, 'not their password 1')).status).toBe(401)
    expect((await accept(token, PASSWORD)).body).toMatchObject({ status: 'signed_in' })
    expect(h.runtime.deps.auth.outbox!.list()).toEqual([])
  })

  it('a sent (SMS) invite onto an account with no password works as before, with no code', async () => {
    await h.db.pool.query(
      `INSERT INTO users (id, name, phone) VALUES (gen_random_uuid(), 'A Parent', $1)
      ON CONFLICT (phone) DO NOTHING`,
      [h.phoneA],
    )
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffWithPhone(h.phoneA)
    await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'phone' },
      { headers: { 'idempotency-key': newKey() } },
    )
    const token = tokenOf(lastLink(h, h.phoneA)!)
    expect((await accept(token, 'sms invite password 3')).body).toMatchObject({ status: 'signed_in' })
  })

  it('two invites issued at once leave one live link', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffWithPhone('+919800011133')
    const [x, y] = await Promise.all([copyLink(admin, staffId), copyLink(admin, staffId)])
    expect([x.status, y.status]).toEqual([201, 201])
    const { rows } = await h.db.pool.query(
      'SELECT count(*)::int AS n FROM staff_invites WHERE staff_id = $1 AND revoked_at IS NULL AND accepted_at IS NULL',
      [staffId],
    )
    expect(rows[0].n).toBe(1)
    const { rows: kinds } = await h.db.pool.query('SELECT DISTINCT delivery FROM staff_invites WHERE staff_id = $1', [
      staffId,
    ])
    expect(kinds).toEqual([{ delivery: 'link' }])
  })
})

describe('parent side by code only (owner, 9 Dec 2026)', () => {
  /** A guardian at `schoolId` with this phone (linked to one of its students), with no account yet. */
  async function guardianWithPhone(schoolId: string, phone: string) {
    await h.db.pool.query(
      `WITH g AS (
         INSERT INTO guardians (id, school_id, name, phone, language)
         VALUES (gen_random_uuid(), $1, 'Fresh Guardian', $2, 'en') RETURNING id, school_id)
       INSERT INTO student_guardians (school_id, student_id, guardian_id, relation)
       SELECT g.school_id, (SELECT id FROM students WHERE school_id = $1 LIMIT 1), g.id, 'father' FROM g`,
      [schoolId, phone],
    )
  }
  async function staffAtA(phone: string) {
    const { rows } = await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, phone, joining_date)
       VALUES (gen_random_uuid(), $1, $2, 'Copied Link Person', 'teaching', $3, '2026-06-01') RETURNING id`,
      [h.a.id, `T-P${phone.slice(-4)}`, phone],
    )
    return rows[0].id as string
  }
  async function codeSignIn(school: string, phone: string) {
    const b = new Browser(h.app, school)
    await b.open()
    expect((await b.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
    const r = await b.post('/api/v1/auth/otp/verify', { phone, code: lastCode(h, phone)! })
    return { browser: b, body: r.body }
  }
  async function passwordSignIn(school: string, identifier: string, password: string) {
    const b = new Browser(h.app, school)
    await b.open()
    const r = await b.post('/api/v1/auth/password/sign-in', { identifier, password })
    return { browser: b, status: r.status, body: r.body }
  }

  it("the attack: a copied link for a fresh phone, then the real parent signs in by code at B: the link's password opens no parent role", async () => {
    const phone = '+919811100011'
    await guardianWithPhone(h.b.id, phone)
    // School A copies a link for a staff record with that phone; whoever holds it sets a password (no account yet).
    const admin = await signedIn('auth-a', officeEmail)
    const token = tokenOf((await copyLink(admin, await staffAtA(phone))).body.link)
    const holder = new Browser(h.app, 'auth-a')
    await holder.open()
    expect(
      (await holder.post('/api/v1/auth/invites/accept', { token, password: 'holder chosen pw 77' })).body,
    ).toMatchObject({ status: 'signed_in', activeRole: 'teacher' })
    // The real parent signs in at B by code, which joins the same account (same phone).
    const parent = await codeSignIn('auth-b', phone)
    expect(parent.body).toMatchObject({ status: 'signed_in', activeRole: 'parent' })
    // The holder's password at B: refused, exactly like an unknown name.
    const atB = await passwordSignIn('auth-b', phone, 'holder chosen pw 77')
    expect(atB.status).toBe(401)
    expect(atB.body).toMatchObject({ error: { code: 'invalid_credentials' } })
    // At A the password opens the staff side only.
    const atA = await passwordSignIn('auth-a', phone, 'holder chosen pw 77')
    expect(atA.body).toMatchObject({ status: 'signed_in', activeRole: 'teacher' })
    // The app's password sign-in goes through the same check (checkStaffPassword): auth-app.test.ts covers it.
  })

  it('a teacher who is also a parent at the same school: the password gives the staff side, the code the parent side', async () => {
    const phone = '+919811100022'
    await guardianWithPhone(h.a.id, phone)
    const admin = await signedIn('auth-a', officeEmail)
    const staffId = await staffAtA(phone)
    await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'phone' },
      { headers: { 'idempotency-key': newKey() } },
    )
    const invitee = new Browser(h.app, 'auth-a')
    await invitee.open()
    expect(
      (
        await invitee.post('/api/v1/auth/invites/accept', {
          token: tokenOf(lastLink(h, phone)!),
          password: 'teacher parent pw 5',
        })
      ).body,
    ).toMatchObject({ status: 'signed_in', activeRole: 'teacher' })
    // The parent side, by code: the account now holds both roles here.
    const byCode = await codeSignIn('auth-a', phone)
    expect(byCode.body).toMatchObject({ status: 'signed_in', activeRole: 'parent' })
    const codeMe = await byCode.browser.get<{ roles: { role: string }[] }>('/api/v1/me')
    expect(codeMe.body.roles.map((r) => r.role)).toEqual(['parent'])
    // By password: staff only; switching into parent needs the code sign-in.
    const byPassword = await passwordSignIn('auth-a', phone, 'teacher parent pw 5')
    expect(byPassword.body).toMatchObject({ status: 'signed_in', activeRole: 'teacher' })
    const me = await byPassword.browser.get<{ roles: { role: string }[] }>('/api/v1/me')
    expect(me.body.roles.map((r) => r.role)).toEqual(['teacher'])
    expect((await byPassword.browser.post('/api/v1/auth/switch-role', { role: 'parent' })).status).toBe(403)
  })

  it('a password session already on the parent role (from before this rule) is signed out', async () => {
    const phone = '+919811100033'
    await guardianWithPhone(h.a.id, phone)
    const byCode = await codeSignIn('auth-a', phone)
    expect(byCode.body).toMatchObject({ activeRole: 'parent' })
    expect((await byCode.browser.get('/api/v1/me')).status).toBe(200)
    // Turn that session into a password one, as an older release could have made.
    await h.db.pool.query(
      `UPDATE sessions SET method = 'password' WHERE user_id = (SELECT id FROM users WHERE phone = $1)`,
      [phone],
    )
    expect((await byCode.browser.get('/api/v1/me')).status).toBe(401)
  })

  it('a server without the copy-link route answers 404 (what the old release does with the new button)', async () => {
    const admin = await signedIn('auth-a', officeEmail)
    const r = await admin.post(
      '/api/v1/auth/invites/not-a-route',
      { staffId: await staffIdByEmployee(h, h.a.id, 'T-001'), roles: ['teacher'] },
      { headers: { 'idempotency-key': newKey() } },
    )
    expect(r.status).toBe(404)
  })
})
