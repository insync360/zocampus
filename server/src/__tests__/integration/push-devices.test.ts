// App push devices (native app Phase 0, lane 0c; migration 0041): PUT/DELETE /api/v1/push/devices, the app's
// counterpart of the web push subscriptions. Nothing here talks to Firebase.
import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { withSchool } from '../../db/school-scope'
import { deletePushDevicesOfSession } from '../../notifications/devices'
import { TEST_NOW } from '../helpers'
import { Browser, createAuthHarness, lastCode, type Harness } from './auth-harness'

let h: Harness

beforeAll(async () => {
  h = await createAuthHarness()
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

beforeEach(async () => {
  h.runtime.deps.auth.outbox?.clear()
  h.runtime.clock.set(TEST_NOW)
  await h.db.pool.query('DELETE FROM push_devices')
  await h.db.pool.query('DELETE FROM rate_limit_counters')
})

const token = () => `fcm:${randomBytes(48).toString('base64url')}`
const body = (fcmToken = token(), extra: Record<string, unknown> = {}) => ({
  fcmToken,
  platform: 'android',
  variant: 'staging',
  ...extra,
})

async function signInParent(subdomain: string, phone: string): Promise<Browser> {
  const browser = new Browser(h.app, subdomain)
  await browser.open()
  expect((await browser.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
  const verified = await browser.post('/api/v1/auth/otp/verify', { phone, code: lastCode(h, phone)! })
  expect(verified.body).toMatchObject({ status: 'signed_in' })
  return browser
}

const rows = async (fcmToken: string) =>
  (
    await h.db.pool.query<{
      user_id: string
      school_id: string
      session_id: string
      platform: string
      variant: string
    }>('SELECT user_id, school_id, session_id, platform, variant FROM push_devices WHERE fcm_token = $1', [fcmToken])
  ).rows

async function userIdOf(phone: string): Promise<string> {
  return (await h.db.pool.query<{ id: string }>('SELECT id FROM users WHERE phone = $1', [phone])).rows[0]!.id
}

const sessionOf = async (userId: string, schoolId: string) =>
  (
    await h.db.pool.query<{ id: string }>(
      `SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [userId, schoolId],
    )
  ).rows[0]!.id

describe('PUT/DELETE /push/devices', () => {
  it('registers a device', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    const t = token()
    const res = await parent.request('PUT', '/api/v1/push/devices', body(t))
    expect(res.status).toBe(204)
    const userId = await userIdOf(h.phoneA)
    expect(await rows(t)).toEqual([
      {
        user_id: userId,
        school_id: h.a.id,
        session_id: await sessionOf(userId, h.a.id),
        platform: 'android',
        variant: 'staging',
      },
    ])
    // Registering the same token again keeps one row.
    expect((await parent.request('PUT', '/api/v1/push/devices', body(t))).status).toBe(204)
    expect(await rows(t)).toHaveLength(1)
  })

  it('needs a signed-in person and a well-formed body', async () => {
    expect((await new Browser(h.app, 'auth-a').request('PUT', '/api/v1/push/devices', body())).status).toBe(401)
    const parent = await signInParent('auth-a', h.phoneA)
    for (const bad of [
      body(''),
      body('x'.repeat(4097)),
      body(token(), { platform: 'windows' }),
      body(token(), { variant: 'dev' }),
      { fcmToken: token(), platform: 'android' },
      body(token(), { extra: 1 }),
    ]) {
      expect((await parent.request('PUT', '/api/v1/push/devices', bad)).status, JSON.stringify(bad).slice(0, 80)).toBe(
        400,
      )
    }
    expect((await parent.request('PUT', '/api/v1/push/devices', body('x'.repeat(4096)))).status).toBe(204)
  })

  it('re-registering the same token moves it to the new session', async () => {
    const t = token()
    const first = await signInParent('auth-a', h.phoneA)
    expect((await first.request('PUT', '/api/v1/push/devices', body(t))).status).toBe(204)
    const before = (await rows(t))[0]!
    // The same phone, signed in again as another person.
    const second = await signInParent('auth-a', h.sharedPhone)
    expect((await second.request('PUT', '/api/v1/push/devices', body(t))).status).toBe(204)
    const after = await rows(t)
    expect(after).toHaveLength(1)
    expect(after[0]!.user_id).toBe(await userIdOf(h.sharedPhone))
    expect(after[0]!.user_id).not.toBe(before.user_id)
    expect(after[0]!.session_id).toBe(await sessionOf(after[0]!.user_id, h.a.id))
    expect(after[0]!.session_id).not.toBe(before.session_id)
  })

  it("cannot delete another person's device", async () => {
    const t = token()
    const owner = await signInParent('auth-a', h.phoneA)
    await owner.request('PUT', '/api/v1/push/devices', body(t))
    const other = await signInParent('auth-a', h.sharedPhone)
    expect((await other.request('DELETE', '/api/v1/push/devices', { fcmToken: t })).status).toBe(204)
    expect(await rows(t)).toHaveLength(1)
    expect((await owner.request('DELETE', '/api/v1/push/devices', { fcmToken: t })).status).toBe(204)
    expect(await rows(t)).toHaveLength(0)
    // Deleting what isn't there is not an error either.
    expect((await owner.request('DELETE', '/api/v1/push/devices', { fcmToken: t })).status).toBe(204)
  })

  it('staging server refuses variant production', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    const t = token()
    const res = await parent.request<{ error: { code: string } }>(
      'PUT',
      '/api/v1/push/devices',
      body(t, { variant: 'production' }),
    )
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('bad_request')
    expect(await rows(t)).toHaveLength(0)
  })

  it("school B cannot see or delete school A's device", async () => {
    const t = token()
    const a = await signInParent('auth-a', h.phoneA)
    await a.request('PUT', '/api/v1/push/devices', body(t))
    const before = (await rows(t))[0]!
    const b = await signInParent('auth-b', h.phoneB)
    // B's delete names A's token: nothing happens to A's row, and B is told nothing.
    expect((await b.request('DELETE', '/api/v1/push/devices', { fcmToken: t })).status).toBe(204)
    expect(await rows(t)).toHaveLength(1)
    // B's transactions see no row of A's, by policy.
    await withSchool(h.appDb, h.b.id, async ({ tx }) => {
      const seen = await tx.execute(sql`SELECT id FROM push_devices`)
      expect(seen.rows).toEqual([])
    })
    // B registering the same token gets its own row (a token is unique per school) and leaves A's exactly as it was.
    expect((await b.request('PUT', '/api/v1/push/devices', body(t))).status).toBe(204)
    const both = await rows(t)
    expect(both.map((r) => r.school_id).sort()).toEqual([h.a.id, h.b.id].sort())
    expect(both.find((r) => r.school_id === h.a.id)).toEqual(before)
    // B removing its own row leaves A's.
    expect((await b.request('DELETE', '/api/v1/push/devices', { fcmToken: t })).status).toBe(204)
    expect(await rows(t)).toEqual([before])
  })

  it('deletePushDevicesOfSession removes only that session’s devices', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    const t1 = token()
    await parent.request('PUT', '/api/v1/push/devices', body(t1))
    const other = await signInParent('auth-a', h.sharedPhone)
    const t2 = token()
    await other.request('PUT', '/api/v1/push/devices', body(t2))
    const sessionId = (await rows(t1))[0]!.session_id
    const removed = await withSchool(h.appDb, h.a.id, (scope) => deletePushDevicesOfSession(scope, sessionId))
    expect(removed).toBe(1)
    expect(await rows(t1)).toHaveLength(0)
    expect(await rows(t2)).toHaveLength(1)
  })
})
