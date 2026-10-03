// AUTH_SECRET rotation: codes, lockouts and invites made under the old key keep working while it is kept as
// AUTH_SECRET_PREVIOUS; authenticator secrets are re-sealed under the new key when used; and a server missing a key
// that stored secrets need refuses to run.
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEV_AUTH_SECRET } from '../../auth/config'
import { AuthSecrets, base32Decode, keyIdOfSealed, totpAt, TOTP_STEP_SECONDS } from '../../auth/crypto'
import { checkTotpKeysInBackground, missingTotpKeys } from '../../auth/totp-keys'
import { withSchool } from '../../db/school-scope'
import { seedSchoolUsers } from '../../db/seed/users'
import { TEST_NOW } from '../helpers'
import { Browser, createAuthHarness, DAY_MS, lastCode, lastLink, staffIdByEmployee, type Harness } from './auth-harness'

const NEW_SECRET = 'n'.repeat(40)
const PASSWORD = 'correct horse battery'
let h: Harness
let officeEmail: string
let original: AuthSecrets

beforeAll(async () => {
  h = await createAuthHarness()
  original = h.runtime.deps.auth.secrets
  const { rows } = await h.db.pool.query(
    `SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = 'N-001'`,
    [h.a.id],
  )
  officeEmail = rows[0].email
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [
      {
        name: rows[0].name,
        email: rows[0].email,
        phone: rows[0].phone,
        roles: ['admin'],
        staffId: rows[0].id,
        password: PASSWORD,
      },
    ],
    { hasher: h.runtime.deps.auth.hasher },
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
  h.runtime.deps.auth.secrets = original
})
afterEach(() => {
  h.runtime.deps.auth.secrets = original
})

/** AUTH_SECRET is now NEW_SECRET, with the old one kept as AUTH_SECRET_PREVIOUS. */
const rotate = () => (h.runtime.deps.auth.secrets = new AuthSecrets(NEW_SECRET, [DEV_AUTH_SECRET]))
/** The old key dropped. */
const dropOld = () => (h.runtime.deps.auth.secrets = new AuthSecrets(NEW_SECRET))

describe('rotating AUTH_SECRET', () => {
  it('a code sent before the rotation still works after it', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const code = lastCode(h, h.phoneA)!
    rotate()
    expect((await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code })).body).toMatchObject({
      status: 'signed_in',
    })
  })

  it('a lockout from before the rotation still holds after it', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    const right = lastCode(h, h.phoneA)!
    const wrong = right === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: wrong })
    rotate()
    expect((await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: right })).body).toMatchObject({
      error: { code: 'account_locked' },
    })
    expect((await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })).body).toMatchObject({
      error: { code: 'account_locked' },
    })
  })

  it('an invite sent before the rotation can still be accepted', async () => {
    const admin = new Browser(h.app, 'auth-a')
    await admin.open()
    await admin.post('/api/v1/auth/password/sign-in', { identifier: officeEmail, password: PASSWORD })
    const staffId = await staffIdByEmployee(h, h.a.id, 'T-002')
    const { rows } = await h.db.pool.query('SELECT email FROM staff WHERE id = $1', [staffId])
    await admin.post(
      '/api/v1/auth/invites',
      { staffId, roles: ['teacher'], channel: 'email' },
      { headers: { 'idempotency-key': '0192f3a4-5b6c-7d8e-9f01-23456789ae01' } },
    )
    const token = lastLink(h, rows[0].email)!.split('#token=')[1]!
    rotate()
    const teacher = new Browser(h.app, 'auth-a')
    await teacher.open()
    expect(
      (await teacher.post('/api/v1/auth/invites/accept', { token, password: 'a new password 1' })).body,
    ).toMatchObject({
      status: 'signed_in',
    })
  })

  it('an authenticator enrolled under the old key works, is re-sealed under the new one, and survives dropping the old key', async () => {
    await withSchool(h.appDb, h.a.id, ({ tx }) =>
      tx.execute(sql`UPDATE schools SET settings = '{"auth":{"requireTotpForAdminAndAccountant":true}}'`),
    )
    try {
      const code = (secret: string) =>
        totpAt(base32Decode(secret), Math.floor(h.runtime.clock.now().getTime() / 1000 / TOTP_STEP_SECONDS))
      const first = new Browser(h.app, 'auth-a')
      await first.open()
      await first.post('/api/v1/auth/password/sign-in', { identifier: officeEmail, password: PASSWORD })
      const { secret } = (await first.post<{ secret: string }>('/api/v1/auth/totp/setup')).body
      expect((await first.post('/api/v1/auth/totp/verify', { code: code(secret) })).body).toMatchObject({
        status: 'signed_in',
      })
      const sealedKey = async () =>
        keyIdOfSealed(
          (
            await h.db.pool.query(
              'SELECT c.totp_secret FROM user_credentials c JOIN users u ON u.id = c.user_id WHERE u.email = $1',
              [officeEmail],
            )
          ).rows[0].totp_secret,
        )
      expect(await sealedKey()).toBe(original.keyId)

      // Dropping the old key now would strand this person: the check names it, the server reports itself unhealthy
      // (without exiting) and refuses authenticator sign-in.
      dropOld()
      expect(await missingTotpKeys(h.runtime.deps)).toContain(original.keyId)
      const check = checkTotpKeysInBackground({ deps: h.runtime.deps, log: h.runtime.deps.log, recheckMs: 3_600_000 })
      try {
        expect(await check.firstResult).toEqual([original.keyId])
      } finally {
        check.stop()
      }
      expect(h.runtime.logs.some((l) => l.level === 'error' && String(l.msg).includes(original.keyId))).toBe(true)
      const health = await h.app.request('/api/health')
      expect(health.status).toBe(503)
      expect(await health.json()).toMatchObject({ status: 'unavailable', reason: 'auth_key_missing' })
      const blocked = new Browser(h.app, 'auth-a')
      await blocked.open()
      await blocked.post('/api/v1/auth/password/sign-in', { identifier: officeEmail, password: PASSWORD })
      expect((await blocked.post('/api/v1/auth/totp/verify', { code: code(secret) })).status).toBe(503)

      // The old key back (as AUTH_SECRET_PREVIOUS): the next check recovers, with no restart.
      rotate()
      const again = checkTotpKeysInBackground({ deps: h.runtime.deps, log: h.runtime.deps.log })
      expect(await again.firstResult).toEqual([])
      again.stop()
      expect((await h.app.request('/api/health')).status).toBe(200)

      // Kept as AUTH_SECRET_PREVIOUS: signing in re-seals the secret under the new key...
      h.runtime.clock.advance(TOTP_STEP_SECONDS * 1000)
      const second = new Browser(h.app, 'auth-a')
      await second.open()
      await second.post('/api/v1/auth/password/sign-in', { identifier: officeEmail, password: PASSWORD })
      expect((await second.post('/api/v1/auth/totp/verify', { code: code(secret) })).body).toMatchObject({
        status: 'signed_in',
      })
      expect(await sealedKey()).toBe(h.runtime.deps.auth.secrets.keyId)
      // ...after which the old key can go.
      dropOld()
      expect(await missingTotpKeys(h.runtime.deps)).not.toContain(original.keyId)
      h.runtime.clock.advance(TOTP_STEP_SECONDS * 1000)
      const third = new Browser(h.app, 'auth-a')
      await third.open()
      await third.post('/api/v1/auth/password/sign-in', { identifier: officeEmail, password: PASSWORD })
      expect((await third.post('/api/v1/auth/totp/verify', { code: code(secret) })).body).toMatchObject({
        status: 'signed_in',
      })
    } finally {
      await withSchool(h.appDb, h.a.id, ({ tx }) => tx.execute(sql`UPDATE schools SET settings = '{}'`))
    }
  })

  it('a pending (never confirmed) authenticator secret under a dropped key is not a missing key', async () => {
    const { rows } = await h.db.pool.query(
      'SELECT u.id FROM users u JOIN user_credentials c ON c.user_id = u.id WHERE u.email = $1',
      [officeEmail],
    )
    const userId = rows[0].id
    const saved = await h.db.pool.query(
      'SELECT totp_secret, totp_enabled_at FROM user_credentials WHERE user_id = $1',
      [userId],
    )
    try {
      await h.db.pool.query(
        "UPDATE user_credentials SET totp_secret = 'v1:deadbeef:a:b:c', totp_enabled_at = NULL WHERE user_id = $1",
        [userId],
      )
      expect(await missingTotpKeys(h.runtime.deps)).not.toContain('deadbeef')
      await h.db.pool.query('UPDATE user_credentials SET totp_enabled_at = now() WHERE user_id = $1', [userId])
      expect(await missingTotpKeys(h.runtime.deps)).toContain('deadbeef')
    } finally {
      await h.db.pool.query('UPDATE user_credentials SET totp_secret = $2, totp_enabled_at = $3 WHERE user_id = $1', [
        userId,
        saved.rows[0].totp_secret,
        saved.rows[0].totp_enabled_at,
      ])
    }
  })
})
