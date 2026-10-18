// Shared by the Prompt 11 integration tests: platform owner and support sign-ins, a school admin with a password,
// and idempotency keys.
import { expect } from 'vitest'
import type { SchoolRole } from '@shared/auth'
import { base32Decode, newTotpSecret, totpAt, TOTP_STEP_SECONDS } from '../../auth/crypto'
import { seedPlatformUser, seedSchoolUsers } from '../../db/seed/users'
import { Browser, type Harness } from './auth-harness'

export const PASSWORD = 'correct horse battery'

export interface PlatformPeople {
  owner: Browser
  support: Browser
  ownerId: string
}

export async function platformPeople(h: Harness): Promise<PlatformPeople> {
  const deps = { hasher: h.runtime.deps.auth.hasher, secrets: h.runtime.deps.auth.secrets }
  const ownerSecret = newTotpSecret()
  const supportSecret = newTotpSecret()
  const ownerId = await seedPlatformUser(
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
  const signIn = async (email: string, secret: string) => {
    const b = new Browser(h.app)
    await b.get('/api/platform/me')
    expect((await b.post('/api/platform/auth/sign-in', { email, password: PASSWORD })).status).toBe(200)
    const step = Math.floor(h.runtime.clock.now().getTime() / 1000 / TOTP_STEP_SECONDS)
    expect((await b.post('/api/platform/auth/totp', { code: totpAt(base32Decode(secret), step) })).status).toBe(200)
    h.runtime.clock.advance(TOTP_STEP_SECONDS * 1000)
    return b
  }
  return {
    owner: await signIn('owner@schoolos.test', ownerSecret),
    support: await signIn('help@schoolos.test', supportSecret),
    ownerId,
  }
}

/** Gives a synthetic school's staff member (by employee id) an account with these roles and signs them in. */
export async function staffSignIn(
  h: Harness,
  school: { id: string; subdomain: string },
  employeeId: string,
  roles: SchoolRole[],
): Promise<{ browser: Browser; userId: string; email: string }> {
  const { rows } = await h.db.pool.query<{ id: string; name: string; phone: string; email: string }>(
    'SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = $2',
    [school.id, employeeId],
  )
  const s = rows[0]!
  const { userIds } = await seedSchoolUsers(
    h.appDb,
    school.id,
    [{ name: s.name, email: s.email, phone: s.phone, roles, staffId: s.id, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
  const browser = new Browser(h.app, school.subdomain)
  await browser.open()
  const signIn = await browser.post('/api/v1/auth/password/sign-in', { identifier: s.email, password: PASSWORD })
  expect(signIn.status, JSON.stringify(signIn.body)).toBe(200)
  return { browser, userId: userIds[0]!, email: s.email }
}

let keys = 0
/** A fresh Idempotency-Key. */
export const idem = () => ({
  headers: { 'idempotency-key': `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}` },
})

export const setState = (h: Harness, schoolId: string, state: string) =>
  h.db.pool.query('UPDATE schools SET lifecycle_state = $2 WHERE id = $1', [schoolId, state])

export const setWhitelist = (h: Harness, schoolId: string, phones: string[], emails: string[] = []) =>
  h.db.pool.query('UPDATE schools SET uat_whitelist = $2 WHERE id = $1', [schoolId, JSON.stringify({ phones, emails })])

/** The ids of a school's message_log rows so far: pass them to messageLog to read only the rows written after. */
export async function messageLogIds(h: Harness, schoolId: string): Promise<ReadonlySet<string>> {
  const { rows } = await h.db.pool.query<{ id: string }>('SELECT id FROM message_log WHERE school_id = $1', [schoolId])
  return new Set(rows.map((r) => r.id))
}

/**
 * A school's message_log by time (rows of the same instant in no set order); with `since` (from messageLogIds), only
 * the rows written after it was taken.
 *
 * Use `since`, never a slice at an earlier length, to find what a request sent: the rows are dated by the fixed test
 * clock, so rows written at the same test instant tie on created_at, and their UUID v7 ids (that same millisecond plus
 * random bits) then sort in random order. A new row can sort before old ones.
 */
export async function messageLog(h: Harness, schoolId: string, since?: ReadonlySet<string>) {
  const { rows } = await h.db.pool.query<{
    channel: string
    purpose: string
    recipient_masked: string
    status: string
    test_mode: string | null
    batch_id: string | null
  }>(
    `SELECT channel, purpose, recipient_masked, status, test_mode, batch_id::text FROM message_log
      WHERE school_id = $1 AND NOT (id = ANY($2::uuid[])) ORDER BY created_at, id`,
    [schoolId, [...(since ?? [])]],
  )
  return rows
}
