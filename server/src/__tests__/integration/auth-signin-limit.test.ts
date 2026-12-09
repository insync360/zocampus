// Staff sign-in limits per person, with the network address only as a backstop (owner decision, 9 Dec 2026). A school's
// 60 staff share one office router at 8 am: their successful sign-ins never count toward any limit, failed passwords
// are counted per sign-in name and per account, and only a flood of failures from one address is refused.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { seedSchoolUsers } from '../../db/seed/users'
import { LIMITS } from '../../auth/limits'
import { PASSWORD_MAX_FAILURES } from '../../auth/lockout'
import { PgRateLimitStore } from '../../db/stores'
import { fixedWindow, rateLimitKey, type LimitRule, type RateLimitStore } from '../../http/rate-limit'
import { TEST_NOW } from '../helpers'
import { Browser, createAuthHarness, DAY_MS, type Harness, type Reply } from './auth-harness'

let h: Harness
const PASSWORD = 'correct horse battery'
const WRONG = 'not the password!'
const STAFF = 60
const email = (i: number) => `limit.staff${i}@school-a.test`

beforeAll(async () => {
  h = await createAuthHarness()
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    Array.from({ length: STAFF }, (_, i) => ({
      name: `Limit Staff ${i}`,
      email: email(i),
      roles: ['teacher' as const],
      password: PASSWORD,
    })),
    { hasher: h.runtime.deps.auth.hasher },
  )
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

let era = 0
beforeEach(() => {
  // A new day far from the last test's, so no counter or lockout carries over.
  era += 1
  h.runtime.clock.set(Date.parse(TEST_NOW) + era * 1000 * DAY_MS)
})

/** Every request in these tests comes from the same network address (the test socket), like one school router. */
async function signIn(identifier: string, password = PASSWORD): Promise<Reply> {
  const browser = new Browser(h.app, 'auth-a')
  await browser.open()
  return browser.post('/api/v1/auth/password/sign-in', { identifier, password })
}

const codeOf = (r: Reply) => (r.body as { error?: { code: string } }).error?.code

/** The address every test request comes from (no socket, no trusted proxy): see clientIp. */
const TEST_IP = 'unknown'

/** Sets a per-IP counter for the current window directly, so a test can start near a limit without 300 requests. */
async function prefill(rule: LimitRule, count: number) {
  const window = fixedWindow(h.runtime.clock.now().getTime(), rule.windowSeconds)
  const key = rateLimitKey(h.runtime.deps.config.ipHashSecret, rule, TEST_IP)
  await h.db.pool.query(
    `INSERT INTO rate_limit_counters (key, window_start, count, expires_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (key, window_start) DO UPDATE SET count = EXCLUDED.count`,
    [key, window.start, count, window.end],
  )
}

async function counter(rule: LimitRule): Promise<number> {
  const window = fixedWindow(h.runtime.clock.now().getTime(), rule.windowSeconds)
  const key = rateLimitKey(h.runtime.deps.config.ipHashSecret, rule, TEST_IP)
  const { rows } = await h.db.pool.query('SELECT count FROM rate_limit_counters WHERE key = $1 AND window_start = $2', [
    key,
    window.start,
  ])
  return rows[0]?.count ?? 0
}

describe('staff sign-in limits: per person, the network address only as a backstop', () => {
  it('the limits are the agreed numbers', () => {
    expect(PASSWORD_MAX_FAILURES).toBe(10)
    expect(LIMITS.passwordFailPerIp15m.limit).toBe(300)
    expect(LIMITS.passwordChecksPerIp15m.limit).toBe(1000)
    expect(LIMITS.passwordRefundsPerAccount15m.limit).toBe(3)
  })

  it('60 staff behind one router all sign in at 8 am, even with a typo each', async () => {
    for (let i = 0; i < STAFF; i++) {
      expect((await signIn(email(i), WRONG)).status, `typo ${i}`).toBe(401)
      const r = await signIn(email(i))
      expect(r.body, `staff ${i}`).toMatchObject({ status: 'signed_in' })
    }
    // And again (a second device, a re-login after a cleared cookie): successes still don't count.
    for (let i = 0; i < STAFF; i++) expect((await signIn(email(i))).status, `again ${i}`).toBe(200)
  }, 120_000)

  it('10 wrong passwords lock that one account, not a colleague on the same network', async () => {
    for (let i = 0; i < PASSWORD_MAX_FAILURES - 1; i++)
      expect(codeOf(await signIn(email(0), WRONG))).toBe('invalid_credentials')
    // Nine wrong is still not locked: the right password works and clears the count.
    expect((await signIn(email(0))).body).toMatchObject({ status: 'signed_in' })
    for (let i = 0; i < PASSWORD_MAX_FAILURES; i++)
      expect(codeOf(await signIn(email(0), WRONG))).toBe('invalid_credentials')
    const locked = await signIn(email(0))
    expect(locked.status).toBe(429)
    expect(codeOf(locked)).toBe('account_locked')
    expect(locked.headers.get('retry-after')).toBeTruthy()
    expect((await signIn(email(1))).body).toMatchObject({ status: 'signed_in' })
  })

  it('the right password works once the lock has passed', async () => {
    for (let i = 0; i < PASSWORD_MAX_FAILURES; i++) await signIn(email(2), WRONG)
    expect(codeOf(await signIn(email(2)))).toBe('account_locked')
    h.runtime.clock.advance(15 * 60_000 + 1_000)
    expect((await signIn(email(2))).body).toMatchObject({ status: 'signed_in' })
  })

  it('a sign-in name nobody has is answered exactly like a real one, and locks the same way', async () => {
    const unknown = 'nobody.here@school-a.test'
    for (let i = 0; i < PASSWORD_MAX_FAILURES + 1; i++) {
      const known = await signIn(email(3), WRONG)
      const nobody = await signIn(unknown, WRONG)
      expect(nobody.status, `attempt ${i + 1}`).toBe(known.status)
      expect(nobody.body, `attempt ${i + 1}`).toEqual(known.body)
      expect(nobody.headers.get('retry-after'), `attempt ${i + 1}`).toBe(known.headers.get('retry-after'))
    }
    expect(codeOf(await signIn(unknown, WRONG))).toBe('account_locked')
    expect(codeOf(await signIn(email(3)))).toBe('account_locked')
  })

  it('the network backstop refuses only after 300 failed passwords from one address', async () => {
    const limit = LIMITS.passwordFailPerIp15m.limit
    // Different names each time, so no per-person lock is reached: this is the spray the backstop is for.
    for (let i = 0; i < limit; i++) {
      const r = await signIn(`spray${i}@nowhere.example`, WRONG)
      expect(codeOf(r), `failure ${i + 1}`).toBe('invalid_credentials')
    }
    const refused = await signIn(email(4))
    expect(refused.status).toBe(429)
    expect(codeOf(refused)).toBe('rate_limited')
    expect(refused.headers.get('retry-after')).toBeTruthy()
    // The next window opens again.
    h.runtime.clock.advance(15 * 60_000)
    expect((await signIn(email(4))).body).toMatchObject({ status: 'signed_in' })
  }, 180_000)

  it('successes are handed back: 299 failures, then 60 staff sign in, and the next failure is still only a failure', async () => {
    // Without the hand-back, the second of these sign-ins would already be refused.
    await prefill(LIMITS.passwordFailPerIp15m, 299)
    for (let i = 0; i < STAFF; i++) expect((await signIn(email(i))).status, `staff ${i}`).toBe(200)
    expect(await counter(LIMITS.passwordFailPerIp15m)).toBe(299)
    expect(codeOf(await signIn('one.more@nowhere.example', WRONG))).toBe('invalid_credentials')
    expect(codeOf(await signIn('and.another@nowhere.example', WRONG))).toBe('rate_limited')
  }, 120_000)

  it('one working password cannot keep refunding guesses at other names: the backstop still trips', async () => {
    await prefill(LIMITS.passwordFailPerIp15m, 295)
    let accepted = 295
    let refused = false
    for (let round = 0; round < 20 && !refused; round++) {
      const own = await signIn(email(5))
      if (codeOf(own) === 'rate_limited') refused = true
      const guess = await signIn(`target${round}@nowhere.example`, WRONG)
      if (codeOf(guess) === 'invalid_credentials') accepted += 1
      else if (codeOf(guess) === 'rate_limited') refused = true
    }
    expect(refused).toBe(true)
    // A success adds one and hands one back; a guess adds one for good. So the counter is the number of guesses,
    // whatever the interleaving, and never more than the backstop's 300 are accepted.
    expect(accepted).toBeLessThanOrEqual(LIMITS.passwordFailPerIp15m.limit)
  }, 60_000)

  it('every check counts toward 1,000 per address, successes included', async () => {
    await prefill(LIMITS.passwordChecksPerIp15m, LIMITS.passwordChecksPerIp15m.limit - 1)
    expect((await signIn(email(6))).body).toMatchObject({ status: 'signed_in' })
    const refused = await signIn(email(6))
    expect(refused.status).toBe(429)
    expect(codeOf(refused)).toBe('rate_limited')
  })

  it('a burst of parallel guesses gets no more than the backstop allows', async () => {
    await prefill(LIMITS.passwordFailPerIp15m, 280)
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    const replies = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        browser.post('/api/v1/auth/password/sign-in', { identifier: `burst${i}@nowhere.example`, password: WRONG }),
      ),
    )
    const codes = replies.map(codeOf)
    expect(codes.filter((c) => c === 'invalid_credentials').length).toBeLessThanOrEqual(20)
    expect(codes.filter((c) => c === 'rate_limited').length).toBeGreaterThanOrEqual(20)
    expect(codes.every((c) => c === 'invalid_credentials' || c === 'rate_limited')).toBe(true)
  }, 60_000)

  it('fails closed: a counter store that cannot be reached refuses staff sign-in with 503', async () => {
    const original = h.runtime.deps.stores.rateLimit
    const broken: RateLimitStore = {
      hit: async () => {
        throw new Error('connection refused')
      },
      release: async () => {},
      deleteExpired: async () => 0,
    }
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    h.runtime.deps.stores.rateLimit = broken
    try {
      const r = await browser.post('/api/v1/auth/password/sign-in', { identifier: email(7), password: PASSWORD })
      expect(r.status).toBe(503)
      expect(codeOf(r)).toBe('service_unavailable')
    } finally {
      h.runtime.deps.stores.rateLimit = original
    }
    expect((await signIn(email(7))).body).toMatchObject({ status: 'signed_in' })
  })

  it('the Postgres store takes a hit back from its own window only, never below zero', async () => {
    const store = h.runtime.deps.stores.rateLimit
    expect(store).toBeInstanceOf(PgRateLimitStore)
    const now = h.runtime.clock.now().getTime()
    const w1 = fixedWindow(now, 900)
    const w2 = fixedWindow(now + 900_000, 900)
    const key = `release-test-${now}`
    await store.hit(key, w1.start, w1.end)
    await store.hit(key, w1.start, w1.end)
    await store.hit(key, w2.start, w2.end)
    await store.release(key, w1.start)
    expect(await store.hit(key, w1.start, w1.end)).toBe(2)
    await store.release(key, w2.start)
    await store.release(key, w2.start)
    expect(await store.hit(key, w2.start, w2.end)).toBe(1)
    await store.release('no-such-key', w1.start) // a counter that isn't there is left alone
  })
})
