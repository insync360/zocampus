// ACCOUNT ENUMERATION (Prompt 36, ASVS 2.2.x / 3.x): every way in that takes a phone, an email, a code or a token
// before anyone is signed in answers a person who exists exactly like one who doesn't: the same status, the same body
// and the same headers (apart from the request id), for parents, staff, the platform team and a support hand-off.
// Each pair is sent from a fresh browser at the same moment of the fixed clock, so the only difference is the subject.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { newTotpSecret } from '../../auth/crypto'
import { seedPlatformUser, seedSchoolUsers } from '../../db/seed/users'
import { Browser, createAuthHarness, DAY_MS, type Harness } from './auth-harness'
import { TEST_NOW } from '../helpers'

let h: Harness
const PASSWORD = 'correct horse battery'
let staffEmail: string
let staffPhone: string

beforeAll(async () => {
  h = await createAuthHarness()
  const { rows } = await h.db.pool.query<{ id: string; name: string; phone: string; email: string }>(
    `SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = 'N-001'`,
    [h.a.id],
  )
  const s = rows[0]!
  staffEmail = s.email
  staffPhone = s.phone
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: s.name, email: s.email, phone: s.phone, roles: ['admin'], staffId: s.id, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
  await seedPlatformUser(
    h.platformDb,
    { email: 'owner@enum.test', name: 'Owner', role: 'owner', password: PASSWORD, totpSecret: newTotpSecret() },
    { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets },
  )
}, 90_000)

afterAll(() => h?.close(), 30_000)

let era = 0
/** A fresh moment and fresh browsers for each comparison, so no limit or lock carries from one to the next. */
function fresh() {
  era += 1
  h.runtime.clock.set(Date.parse(TEST_NOW) + era * 30 * DAY_MS)
  return [new Browser(h.app, h.a.subdomain), new Browser(h.app, h.a.subdomain)] as const
}

const IGNORED = new Set(['x-request-id', 'date', 'set-cookie', 'content-length'])
const shape = (r: { status: number; body: unknown; headers: Headers }) => ({
  status: r.status,
  body: r.body,
  headers: [...r.headers.entries()].filter(([k]) => !IGNORED.has(k)).sort(),
  // A cookie being set (a session) would be a difference too; its value never is the same.
  cookies: r.headers
    .getSetCookie()
    .map((c) => c.split('=')[0])
    .sort(),
})

async function same(path: string, known: unknown, unknown: unknown, platform = false) {
  const [a, b] = fresh()
  await (platform ? a.get('/api/platform/me') : a.open())
  await (platform ? b.get('/api/platform/me') : b.open())
  const ra = await a.post(path, known)
  const rb = await b.post(path, unknown)
  expect(shape(ra), `${path}: a person who exists`).toEqual(shape(rb))
  return ra
}

describe('nobody can tell from an answer whether a person exists', { timeout: 120_000 }, () => {
  it('a parent asking for a code', async () => {
    const r = await same('/api/v1/auth/otp/request', { phone: h.phoneA }, { phone: '+919000000123' })
    expect(r.status).toBe(202)
  })

  it('a parent typing a wrong code', async () => {
    const [a, b] = fresh()
    for (const x of [a, b]) await x.open()
    await a.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    await b.post('/api/v1/auth/otp/request', { phone: '+919000000123' })
    const ra = await a.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: '000000' })
    const rb = await b.post('/api/v1/auth/otp/verify', { phone: '+919000000123', code: '000000' })
    expect(shape(ra)).toEqual(shape(rb))
    expect(ra.status).toBe(401)
  })

  it('a parent at another school’s address (the phone is school B’s)', async () => {
    await same('/api/v1/auth/otp/request', { phone: h.phoneB }, { phone: '+919000000124' })
  })

  it('staff with a wrong password, by email and by phone', async () => {
    const r = await same(
      '/api/v1/auth/password/sign-in',
      { identifier: staffEmail, password: 'wrong password!' },
      { identifier: 'nobody@enum.test', password: 'wrong password!' },
    )
    expect(r.status).toBe(401)
    await same(
      '/api/v1/auth/password/sign-in',
      { identifier: staffPhone, password: 'wrong password!' },
      { identifier: '+919000000125', password: 'wrong password!' },
    )
  })

  it('staff whose account is locked, through its other sign-in name', async () => {
    const [a, b] = fresh()
    for (const x of [a, b]) await x.open()
    for (let i = 0; i < 5; i++) {
      await a.post('/api/v1/auth/password/sign-in', { identifier: staffEmail, password: 'wrong password!' })
    }
    await a.post('/api/v1/auth/password/sign-in', { identifier: staffPhone, password: 'wrong password!' })
    const ra = await a.post('/api/v1/auth/password/sign-in', { identifier: staffPhone, password: 'wrong password!' })
    const rb = await b.post('/api/v1/auth/password/sign-in', {
      identifier: '+919000000126',
      password: 'wrong password!',
    })
    expect(shape(ra)).toEqual(shape(rb))
  })

  it('staff asking to reset a password, and typing a wrong reset code', async () => {
    const r = await same('/api/v1/auth/password/forgot', { identifier: staffEmail }, { identifier: 'nobody@enum.test' })
    expect(r.status).toBe(202)
    await same(
      '/api/v1/auth/password/reset',
      { identifier: staffEmail, code: '000000', password: 'a brand new password' },
      { identifier: 'nobody@enum.test', code: '000000', password: 'a brand new password' },
    )
  })

  it('an invite link that is not real', async () => {
    const fake = 'A'.repeat(43)
    await same('/api/v1/auth/invites/preview', { token: fake }, { token: 'B'.repeat(43) })
    await same(
      '/api/v1/auth/invites/accept',
      { token: fake, password: 'a brand new password' },
      { token: 'B'.repeat(43), password: 'a brand new password' },
    )
  })

  it('the platform team with a wrong password', async () => {
    const r = await same(
      '/api/platform/auth/sign-in',
      { email: 'owner@enum.test', password: 'wrong password!' },
      { email: 'nobody@enum.test', password: 'wrong password!' },
      true,
    )
    expect(r.status).toBe(401)
  })

  it('a support hand-off code that is not real', async () => {
    await same('/api/v1/auth/support/enter', { code: 'A'.repeat(43) }, { code: 'B'.repeat(43) })
  })
})
