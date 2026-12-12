// The platform console copies the first admin's invite link (Dec 2026; migration 0050), the platform side of a
// school's "Copy invite link" (auth-invite-link.test.ts): owner only, nothing sent, the link returned once (no-store,
// no idempotency body), only the token's sha256 stored, single use, 7 days, the earlier pending invite revoked, the
// audit row says "link" with the address masked and never the token. Works for Live, Setup and the demo school;
// Draft is refused as for a sent invite. A copied link onto an existing account with no password needs a code first.
// And "Invite admin" (send) refuses when nothing here can deliver (channel_not_configured), writing nothing and
// releasing its idempotency key; onboarding then creates the school without an invite (inviteNotSent); both admin
// invite routes are rate-limited per platform user.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OnboardSchoolRequest } from '@shared/onboarding'
import { hashToken } from '../../auth/crypto'
import { fixedWindow, rateLimitKey } from '../../http/rate-limit'
import { ADMIN_INVITES_PER_PLATFORM_USER } from '../../routes/platform-onboarding'
import { Browser, createAuthHarness, DAY_MS, lastCode, type Harness } from './auth-harness'
import { idem, platformPeople, setState, type PlatformPeople } from './platform-harness'

let h: Harness
let people: PlatformPeople

beforeAll(async () => {
  h = await createAuthHarness()
  people = await platformPeople(h)
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

interface LinkReply {
  staffId: string
  channel: 'email' | 'phone'
  expiresAt: string
  name: string
  link: string
  error?: { code: string }
}

const copy = (schoolId: string, body: unknown, browser?: Browser, options = idem()) =>
  (browser ?? people.owner).request<LinkReply>(
    'POST',
    `/api/platform/schools/${schoolId}/admin-invite/link`,
    body,
    options,
  )

const send = (schoolId: string, body: unknown) =>
  people.owner.request<{ error?: { code: string; message: string } }>(
    'POST',
    `/api/platform/schools/${schoolId}/admin-invite`,
    body,
    idem(),
  )

const tokenOf = (link: string) => link.split('#token=')[1]!

async function accept(school: string, token: string, password: string, code?: string) {
  const b = new Browser(h.app, school)
  await b.open()
  return b.post('/api/v1/auth/invites/accept', { token, password, ...(code ? { code } : {}) })
}

const invitesOf = async (schoolId: string) =>
  (
    await h.db.pool.query(
      `SELECT id, delivery, channel, encode(token_hash, 'hex') AS hash, revoked_at IS NOT NULL AS revoked,
              accepted_at IS NOT NULL AS accepted, created_by_platform
         FROM staff_invites WHERE school_id = $1 AND created_by_platform IS NOT NULL ORDER BY created_at, id`,
      [schoolId],
    )
  ).rows

describe('POST /api/platform/schools/:id/admin-invite/link', () => {
  const admin = { name: 'Asha Rao', channel: 'email', email: 'asha@first.example' }

  it('a school session gets 401 and support gets 403; nothing is written', async () => {
    const anon = new Browser(h.app)
    await anon.get('/api/platform/me')
    expect((await copy(h.a.id, admin, anon)).status).toBe(401)
    expect((await copy(h.a.id, admin, people.support)).status).toBe(403)
    expect(await invitesOf(h.a.id)).toEqual([])
  })

  let firstToken: string
  it('returns the link once to the owner (Live school), sends nothing, stores only the hash, audits "link" masked', async () => {
    const options = idem()
    const logsBefore = h.runtime.logs.length
    const r = await copy(h.a.id, admin, people.owner, options)
    expect(r.status).toBe(201)
    expect(r.headers.get('cache-control')).toContain('no-store')
    expect(r.body).toMatchObject({ name: 'Asha Rao', channel: 'email' })
    expect(r.body.link).toMatch(/\/sign-in\/invite\?school=auth-a#token=[A-Za-z0-9_-]{43}$/)
    expect(Date.parse(r.body.expiresAt) - h.runtime.clock.now().getTime()).toBe(7 * DAY_MS)
    const token = tokenOf(r.body.link)
    firstToken = token

    // Nothing reached the SMS or email adapters.
    expect(h.runtime.deps.auth.outbox!.list()).toEqual([])
    // Stored as its sha256 only, marked as a copied link, made by the owner.
    const invites = await invitesOf(h.a.id)
    expect(invites).toEqual([
      expect.objectContaining({
        delivery: 'link',
        channel: 'email',
        hash: hashToken(token).toString('hex'),
        revoked: false,
        created_by_platform: people.ownerId,
      }),
    ])
    expect(JSON.stringify(invites)).not.toContain(token)
    // The idempotency key keeps no body; the audit says how it went out, to whom (masked), and never the token.
    const { rows: keys } = await h.db.pool.query('SELECT * FROM idempotency_keys WHERE key = $1', [
      options.headers['idempotency-key'],
    ])
    expect(keys).toHaveLength(1)
    expect(JSON.stringify(keys)).not.toContain(token)
    const { rows: audit } = await h.db.pool.query(
      `SELECT actor_id, after FROM platform_audit WHERE school_id = $1 AND action = 'school.admin_invited'`,
      [h.a.id],
    )
    expect(audit).toEqual([
      {
        actor_id: people.ownerId,
        after: expect.objectContaining({ delivery: 'link', channel: 'email', recipient: 'a***@first.example' }),
      },
    ])
    expect(JSON.stringify(audit)).not.toContain(token)
    expect(JSON.stringify(audit)).not.toContain('asha@')
    // Never logged.
    expect(JSON.stringify(h.runtime.logs.slice(logsBefore))).not.toContain(token)

    // Never returned again: a replay of the key gets no body, and the settings view doesn't carry it.
    const replay = await copy(h.a.id, admin, people.owner, options)
    expect(replay.status).toBe(409)
    expect(JSON.stringify(replay.body)).not.toContain(token)
    const view = await people.owner.get(`/api/platform/schools/${h.a.id}/settings`)
    expect(view.body.adminInvite).toMatchObject({ name: 'Asha Rao', delivery: 'link', status: 'pending' })
    expect(JSON.stringify(view.body)).not.toContain(token)
  })

  it('copying again revokes the earlier link; the new one works once and makes the admin', async () => {
    h.runtime.clock.advance(1000)
    const r = await copy(h.a.id, admin)
    expect(r.status).toBe(201)
    const token = tokenOf(r.body.link)
    expect((await invitesOf(h.a.id)).map((i) => i.revoked)).toEqual([true, false])
    expect((await accept('auth-a', firstToken, 'harbour lights 2026')).status).toBe(401)

    const accepted = await accept('auth-a', token, 'harbour lights 2026')
    expect(accepted.status).toBe(200)
    expect(accepted.body).toMatchObject({ status: 'signed_in', activeRole: 'admin' })
    expect((await accept('auth-a', token, 'another password 42')).status).toBe(401)
    // The school has its admin now: refused as for a sent invite.
    expect((await copy(h.a.id, { ...admin, email: 'someone@first.example' })).status).toBe(409)
  })

  it('a Draft school is refused (409), as today; the same school in Setup works', async () => {
    await setState(h, h.c.id, 'draft')
    const early = await copy(h.c.id, { name: 'Ravi', channel: 'phone', phone: '98450 11111' })
    expect(early.status).toBe(409)
    expect(await invitesOf(h.c.id)).toEqual([])
    await setState(h, h.c.id, 'setup')
    const r = await copy(h.c.id, { name: 'Ravi', channel: 'phone', phone: '98450 11111' })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ channel: 'phone', name: 'Ravi' })
    const { rows } = await h.db.pool.query(
      `SELECT after FROM platform_audit WHERE school_id = $1 AND action = 'school.admin_invited'`,
      [h.c.id],
    )
    // The phone is masked in the audit: never the whole number.
    expect(JSON.stringify(rows)).not.toContain('9845011111')
    expect(rows[0].after.recipient).toMatch(/\*/)
  })

  it('works at the demo school too (is_demo): the same invite, nothing sent', async () => {
    await setState(h, h.c.id, 'live')
    await h.db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [h.c.id])
    try {
      h.runtime.clock.advance(1000)
      const r = await copy(h.c.id, { name: 'Ravi', channel: 'phone', phone: '98450 11111' })
      expect(r.status).toBe(201)
      expect(r.body.link).toMatch(/school=auth-c#token=/)
      expect(h.runtime.deps.auth.outbox!.list().filter((m) => m.purpose === 'invite')).toEqual([])
      expect((await invitesOf(h.c.id)).map((i) => [i.delivery, i.revoked])).toEqual([
        ['link', true],
        ['link', false],
      ])
    } finally {
      await h.db.pool.query('UPDATE schools SET is_demo = false WHERE id = $1', [h.c.id])
    }
  })

  it("onto an existing account with no password (a parent's), the holder must prove the address with a code", async () => {
    // B's parent signs in by code once, so their account exists with no password.
    const parent = new Browser(h.app, 'auth-b')
    await parent.open()
    expect((await parent.post('/api/v1/auth/otp/request', { phone: h.phoneB })).status).toBe(202)
    expect(
      (await parent.post('/api/v1/auth/otp/verify', { phone: h.phoneB, code: lastCode(h, h.phoneB)! })).body,
    ).toMatchObject({ status: 'signed_in' })
    const { rows: users } = await h.db.pool.query('SELECT id FROM users WHERE phone = $1', [h.phoneB])
    const parentId = users[0].id as string

    const r = await copy(h.b.id, { name: 'Parent Admin', channel: 'phone', phone: h.phoneB })
    expect(r.status).toBe(201)
    h.runtime.deps.auth.outbox!.clear()
    const first = await accept('auth-b', tokenOf(r.body.link), 'link holder chose this 1')
    expect(first.body).toEqual({ status: 'code_required', channel: 'phone', sentTo: expect.stringMatching(/\*/) })
    const { rows: creds } = await h.db.pool.query('SELECT password_hash FROM user_credentials WHERE user_id = $1', [
      parentId,
    ])
    expect(creds[0]?.password_hash ?? null).toBeNull()
    const { rows: roles } = await h.db.pool.query(
      `SELECT role FROM user_roles WHERE user_id = $1 AND school_id = $2 AND role = 'admin'`,
      [parentId, h.b.id],
    )
    expect(roles).toEqual([])
  })
})

describe('POST /api/platform/schools/:id/admin-invite (send) is honest', () => {
  it('refuses with channel_not_configured when nothing can deliver here, writing nothing; copy still works', async () => {
    const auth = h.runtime.deps.config.auth as { logCodes: boolean }
    const was = auth.logCodes
    auth.logCodes = false // production: no provider wired and no logged codes
    try {
      const before = await invitesOf(h.b.id)
      for (const body of [
        { name: 'Office', channel: 'email', email: 'office@second.example' },
        { name: 'Office', channel: 'phone', phone: '98450 22222' },
      ]) {
        const r = await send(h.b.id, body)
        expect(r.status).toBe(409)
        expect(r.body.error).toMatchObject({ code: 'channel_not_configured' })
        expect(r.body.error!.message).toMatch(/Copy a link/)
      }
      expect(await invitesOf(h.b.id)).toEqual(before)
      h.runtime.clock.advance(1000)
      expect((await copy(h.b.id, { name: 'Office', channel: 'email', email: 'office@second.example' })).status).toBe(
        201,
      )
    } finally {
      auth.logCodes = was
    }
  })

  it('with a way to deliver (tests: the outbox), sending works as before and is marked "sent"', async () => {
    h.runtime.clock.advance(1000)
    const r = await send(h.b.id, { name: 'Office', channel: 'email', email: 'office@second.example' })
    expect(r.status).toBe(201)
    const invites = await invitesOf(h.b.id)
    expect(invites.at(-1)).toMatchObject({ delivery: 'sent', revoked: false })
    expect(invites.slice(0, -1).every((i) => i.revoked)).toBe(true)
  })
})

/** Runs `fn` as production with no provider wired and no logged codes (the logging stub drops every message). */
async function asProductionWithoutProvider<T>(fn: () => Promise<T>): Promise<T> {
  const auth = h.runtime.deps.config.auth as { logCodes: boolean }
  const was = auth.logCodes
  auth.logCodes = false
  try {
    return await fn()
  } finally {
    auth.logCodes = was
  }
}

describe('honest sending: idempotency and onboarding', () => {
  it('a refused send releases its idempotency key: the same key works once delivery is possible', async () => {
    const options = idem()
    const body = { name: 'Office', channel: 'email', email: 'office@second.example' }
    const refused = await asProductionWithoutProvider(() =>
      people.owner.request<{ error?: { code: string } }>(
        'POST',
        `/api/platform/schools/${h.b.id}/admin-invite`,
        body,
        options,
      ),
    )
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatchObject({ code: 'channel_not_configured' })
    const { rows: keys } = await h.db.pool.query('SELECT 1 FROM idempotency_keys WHERE key = $1', [
      options.headers['idempotency-key'],
    ])
    expect(keys).toEqual([])
    h.runtime.clock.advance(1000)
    // Same key, same request: runs (no stale 409), because the failed attempt released the key.
    const again = await people.owner.request('POST', `/api/platform/schools/${h.b.id}/admin-invite`, body, options)
    expect(again.status).toBe(201)
  })

  it('onboarding with nothing to deliver: the school is created and in Setup, no invite is written, inviteNotSent says so', async () => {
    const request: OnboardSchoolRequest = {
      schoolId: '0192f000-0000-7000-8000-0000000a0001',
      name: 'Honest School',
      board: 'cbse',
      city: 'Bengaluru',
      state: 'Karnataka',
      address: '1 Test Road, Bengaluru 560001',
      contactPhone: '98412 34500',
      contactEmail: 'office@honest.example',
      subdomain: 'honest-one',
      plan: 'monthly',
      monthlyPricePaise: 1_000_000,
      annualDiscountPct: 0,
      modulesOff: [],
      classTemplate: 'nursery-10-2',
      admin: { name: 'Hema', channel: 'email', email: 'hema@honest.example' },
      startSetup: true,
    }
    const r = await asProductionWithoutProvider(() =>
      people.owner.request<{ lifecycleState: string; invite: unknown; inviteNotSent?: string }>(
        'POST',
        '/api/platform/schools',
        request,
        idem(),
      ),
    )
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ lifecycleState: 'setup', invite: null, inviteNotSent: 'channel_not_configured' })
    expect(await invitesOf(request.schoolId)).toEqual([])
    const { rows: staff } = await h.db.pool.query('SELECT 1 FROM staff WHERE school_id = $1', [request.schoolId])
    expect(staff).toEqual([])
    expect(h.runtime.deps.auth.outbox!.list().filter((m) => m.to === 'hema@honest.example')).toEqual([])
    // The owner then copies the link from Settings.
    const copied = await copy(request.schoolId, request.admin)
    expect(copied.status).toBe(201)
    expect(copied.body.link).toMatch(/school=honest-one#token=/)
  })
})

describe("rate limit (runs last: it uses up the owner's window)", () => {
  it('both admin invite routes refuse with 429 past 60 per 15 minutes per platform user; another user is unaffected', async () => {
    const window = fixedWindow(h.runtime.clock.now().getTime(), ADMIN_INVITES_PER_PLATFORM_USER.windowSeconds)
    const key = rateLimitKey(h.runtime.deps.config.ipHashSecret, ADMIN_INVITES_PER_PLATFORM_USER, people.ownerId)
    for (let i = 0; i < ADMIN_INVITES_PER_PLATFORM_USER.limit; i++) {
      await h.runtime.deps.stores.rateLimit.hit(key, window.start, window.end)
    }
    const body = { name: 'Office', channel: 'email', email: 'office@second.example' }
    const before = await invitesOf(h.b.id)
    const copied = await copy(h.b.id, body)
    expect(copied.status).toBe(429)
    expect(copied.body.error).toMatchObject({ code: 'rate_limited' })
    expect((await send(h.b.id, body)).status).toBe(429)
    expect(await invitesOf(h.b.id)).toEqual(before)
    // Support is refused for its role (403), not counted against the owner's limit.
    expect((await copy(h.b.id, body, people.support)).status).toBe(403)
  })
})
