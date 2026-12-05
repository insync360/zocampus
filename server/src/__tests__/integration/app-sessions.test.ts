// App sessions (native app, Phase 0): a 15-minute access token and single-use refresh tokens, stored as rows of
// `sessions` (client 'app') and app_refresh_tokens. Every time comes from the injected clock.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APP_ACCESS_TTL_SECONDS, APP_LIFETIMES } from '@shared/app-auth'
import { issueAppSession, refreshAppSession, revokeAppSession } from '../../auth/app-sessions'
import { signOutAppSession, type AppSignOutHook } from '../../auth/app-sign-out'
import { findSession, revokeUserSessions } from '../../auth/sessions'
import { users } from '../../db/auth-schema'
import { uuidv7 } from '../../lib/uuid'
import { TEST_NOW } from '../helpers'
import { createAuthHarness, type Harness } from './auth-harness'

let h: Harness
const DEVICE = '0b8f6a52-6d4f-4c55-9a43-6a1d1f0c2e11'
const now = new Date(TEST_NOW)
const at = (seconds: number) => new Date(now.getTime() + seconds * 1000)
let phones = 0

beforeAll(async () => {
  h = await createAuthHarness()
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

async function newUser(): Promise<string> {
  const id = uuidv7()
  phones += 1
  await h.appDb.insert(users).values({ id, name: 'App Person', phone: `+9119900${String(phones).padStart(5, '0')}` })
  return id
}

async function issue(method: 'otp' | 'password' = 'password', userId?: string) {
  return issueAppSession(h.appDb, {
    userId: userId ?? (await newUser()),
    schoolId: h.a.id,
    method,
    activeRole: method === 'otp' ? 'parent' : 'teacher',
    deviceId: DEVICE,
    now,
  })
}

describe('issuing', () => {
  it('issues app session with 15-minute access', async () => {
    const issued = await issue()
    expect((issued.accessExpiresAt.getTime() - now.getTime()) / 1000).toBe(APP_ACCESS_TTL_SECONDS)
    expect(issued.session.client).toBe('app')
    expect(issued.session.device).toBe('phone')
    expect(issued.session.deviceId).toBe(DEVICE)
    expect(issued.session.remember).toBe(true)
    expect(issued.session.state).toBe('active')
    expect(issued.accessToken).not.toBe(issued.refreshToken)
    expect((await findSession(h.appDb, issued.accessToken, now))?.id).toBe(issued.session.id)
    // The refresh token is not an access token.
    expect(await findSession(h.appDb, issued.refreshToken, now)).toBeUndefined()
  })

  it('a staff session lasts 30 idle / 90 absolute days; a parent 180 / 365', async () => {
    const staff = await issue('password')
    expect(staff.session.expiresAt.getTime() - now.getTime()).toBe(APP_LIFETIMES.staff.absoluteSeconds * 1000)
    expect(staff.session.idleExpiresAt.getTime() - now.getTime()).toBe(APP_LIFETIMES.staff.idleSeconds * 1000)
    const parent = await issue('otp')
    expect(parent.session.expiresAt.getTime() - now.getTime()).toBe(APP_LIFETIMES.parent.absoluteSeconds * 1000)
    expect(parent.session.idleExpiresAt.getTime() - now.getTime()).toBe(APP_LIFETIMES.parent.idleSeconds * 1000)
  })

  it('stores only hashes', async () => {
    const issued = await issue()
    const { rows } = await h.db.pool.query(
      `SELECT encode(s.token_hash, 'hex') AS access, encode(r.token_hash, 'hex') AS refresh
         FROM sessions s JOIN app_refresh_tokens r ON r.session_id = s.id WHERE s.id = $1`,
      [issued.session.id],
    )
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(issued.accessToken)
    expect(JSON.stringify(rows)).not.toContain(issued.refreshToken)
  })

  it('signing in again on the same device ends the earlier app session there', async () => {
    const userId = await newUser()
    const first = await issue('password', userId)
    const second = await issue('password', userId)
    expect(await findSession(h.appDb, first.accessToken, now)).toBeUndefined()
    expect(await refreshAppSession(h.appDb, first.refreshToken, at(60))).toEqual({ error: 'refresh_invalid' })
    expect((await findSession(h.appDb, second.accessToken, now))?.id).toBe(second.session.id)
  })

  it('the database refuses a desk role on an app session', async () => {
    const error = await issueAppSession(h.appDb, {
      userId: await newUser(),
      schoolId: h.a.id,
      method: 'password',
      // A bug that slipped past the types: the CHECK constraint still holds.
      activeRole: 'admin' as 'teacher',
      deviceId: DEVICE,
      now,
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
  })
})

describe('refreshing', () => {
  it('refresh rotates tokens', async () => {
    const issued = await issue()
    const later = at(600)
    const refreshed = await refreshAppSession(h.appDb, issued.refreshToken, later)
    if ('error' in refreshed) throw new Error(refreshed.error)
    expect(refreshed.accessToken).not.toBe(issued.accessToken)
    expect(refreshed.refreshToken).not.toBe(issued.refreshToken)
    expect(refreshed.accessExpiresAt.getTime()).toBe(later.getTime() + APP_ACCESS_TTL_SECONDS * 1000)
    expect(await findSession(h.appDb, issued.accessToken, later)).toBeUndefined()
    expect((await findSession(h.appDb, refreshed.accessToken, later))?.id).toBe(issued.session.id)
  })

  it('slides the idle expiry, never past the absolute end', async () => {
    const issued = await issue('password')
    const day80 = at(80 * 86400)
    // Keep the session alive across 80 days (each refresh within the 30-day idle window).
    let token = issued.refreshToken
    for (const day of [25, 50, 75]) {
      const r = await refreshAppSession(h.appDb, token, at(day * 86400))
      if ('error' in r) throw new Error(r.error)
      token = r.refreshToken
    }
    const last = await refreshAppSession(h.appDb, token, day80)
    if ('error' in last) throw new Error(last.error)
    const row = await findSession(h.appDb, last.accessToken, day80)
    expect(row?.idleExpiresAt.getTime()).toBe(issued.session.expiresAt.getTime())
  })

  it('reused refresh token revokes the session', async () => {
    const issued = await issue()
    const r1 = await refreshAppSession(h.appDb, issued.refreshToken, at(60))
    if ('error' in r1) throw new Error(r1.error)
    expect(await refreshAppSession(h.appDb, issued.refreshToken, at(120))).toEqual({ error: 'refresh_reused' })
    // The whole session is gone: the newer refresh token and the newer access token too.
    expect(await refreshAppSession(h.appDb, r1.refreshToken, at(180))).toEqual({ error: 'refresh_invalid' })
    expect(await findSession(h.appDb, r1.accessToken, at(180))).toBeUndefined()
  })

  it('concurrent refresh: exactly one wins', async () => {
    const issued = await issue()
    const results = await Promise.all([
      refreshAppSession(h.appDb, issued.refreshToken, at(60)),
      refreshAppSession(h.appDb, issued.refreshToken, at(60)),
    ])
    const wins = results.filter((r) => !('error' in r))
    const reused = results.filter((r) => 'error' in r && r.error === 'refresh_reused')
    expect(wins).toHaveLength(1)
    expect(reused).toHaveLength(1)
  })

  it('an unknown token is invalid', async () => {
    expect(await refreshAppSession(h.appDb, 'x'.repeat(43), now)).toEqual({ error: 'refresh_invalid' })
  })

  it('refresh after absolute end is refused', async () => {
    const issued = await issue('password')
    let token = issued.refreshToken
    for (const day of [29, 58, 87]) {
      const r = await refreshAppSession(h.appDb, token, at(day * 86400))
      if ('error' in r) throw new Error(r.error)
      token = r.refreshToken
    }
    expect(await refreshAppSession(h.appDb, token, at(90 * 86400 + 1))).toEqual({ error: 'refresh_invalid' })
  })

  it('refresh after the idle window is refused', async () => {
    const issued = await issue('password')
    expect(await refreshAppSession(h.appDb, issued.refreshToken, at(30 * 86400 + 1))).toEqual({
      error: 'refresh_invalid',
    })
  })

  it('a revoked session cannot be refreshed', async () => {
    const issued = await issue()
    await revokeAppSession(h.appDb, issued.session.id, at(10))
    expect(await refreshAppSession(h.appDb, issued.refreshToken, at(20))).toEqual({ error: 'refresh_invalid' })
  })

  it('a session its entitlement check refuses is revoked, not refreshed', async () => {
    const issued = await issue()
    const refused = await refreshAppSession(h.appDb, issued.refreshToken, at(60), { entitled: async () => false })
    expect(refused).toEqual({ error: 'refresh_invalid' })
    const { rows } = await h.db.pool.query('SELECT revoked_at FROM sessions WHERE id = $1', [issued.session.id])
    expect(rows[0].revoked_at).not.toBeNull()
  })

  it('a refresh from another device is refused and changes nothing', async () => {
    const issued = await issue()
    const other = '11111111-2222-4333-8444-555555555555'
    expect(await refreshAppSession(h.appDb, issued.refreshToken, at(60), { deviceId: other })).toEqual({
      error: 'refresh_invalid',
    })
    const ok = await refreshAppSession(h.appDb, issued.refreshToken, at(60), { deviceId: DEVICE })
    expect('error' in ok).toBe(false)
  })
})

describe('access and revocation', () => {
  it('access token expires after 15 minutes', async () => {
    const issued = await issue()
    expect(await findSession(h.appDb, issued.accessToken, at(899))).toBeDefined()
    expect(await findSession(h.appDb, issued.accessToken, at(901))).toBeUndefined()
  })

  it('revokeUserSessions revokes app sessions too', async () => {
    const userId = await newUser()
    const issued = await issue('password', userId)
    expect(await revokeUserSessions(h.appDb, userId, at(10))).toBe(1)
    expect(await findSession(h.appDb, issued.accessToken, at(20))).toBeUndefined()
    expect(await refreshAppSession(h.appDb, issued.refreshToken, at(20))).toEqual({ error: 'refresh_invalid' })
  })

  it('a disabled person cannot refresh', async () => {
    const userId = await newUser()
    const issued = await issue('password', userId)
    await h.db.pool.query('UPDATE users SET disabled_at = now() WHERE id = $1', [userId])
    expect(await refreshAppSession(h.appDb, issued.refreshToken, at(20))).toEqual({ error: 'refresh_invalid' })
  })
})

describe('signing out', () => {
  it('runs the hooks in the school, then revokes, in one transaction', async () => {
    const issued = await issue()
    const seen: string[] = []
    const hook: AppSignOutHook = async (scope, session) => {
      seen.push(`${scope.schoolId}:${session.id}`)
    }
    await signOutAppSession(h.appDb, issued.session, at(10), [hook])
    expect(seen).toEqual([`${h.a.id}:${issued.session.id}`])
    expect(await findSession(h.appDb, issued.accessToken, at(20))).toBeUndefined()
  })

  it('a failing hook leaves the session NOT revoked and the error raised', async () => {
    const issued = await issue()
    const failing: AppSignOutHook = async () => {
      throw new Error('push devices are unavailable')
    }
    await expect(signOutAppSession(h.appDb, issued.session, at(10), [failing])).rejects.toThrow(
      'push devices are unavailable',
    )
    expect((await findSession(h.appDb, issued.accessToken, at(20)))?.id).toBe(issued.session.id)
    const { rows } = await h.db.pool.query('SELECT revoked_at FROM sessions WHERE id = $1', [issued.session.id])
    expect(rows[0].revoked_at).toBeNull()
  })

  it('a hook that wrote before a later one failed is rolled back too', async () => {
    const issued = await issue()
    const writes: AppSignOutHook = async (scope) => {
      await scope.tx.execute(sql`UPDATE sessions SET last_seen_at = ${at(5)} WHERE id = ${issued.session.id}`)
    }
    const failing: AppSignOutHook = async () => {
      throw new Error('second hook failed')
    }
    await expect(signOutAppSession(h.appDb, issued.session, at(10), [writes, failing])).rejects.toThrow()
    const { rows } = await h.db.pool.query('SELECT last_seen_at FROM sessions WHERE id = $1', [issued.session.id])
    expect(rows[0].last_seen_at).toEqual(now)
  })
})
