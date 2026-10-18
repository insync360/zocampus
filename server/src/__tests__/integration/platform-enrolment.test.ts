// The first platform owner on a real environment (task platform-owner-bootstrap), end to end against Postgres: the
// ops command's logic (runPlatformOwner, as dist/platform-owner.js runs it) issues a one-time enrolment link, and the
// person enrols through /api/platform/enrol/* (password, then an authenticator) and is signed in. Checks: the link
// works once, for 24 hours; a reissue revokes the old link; an owner with a password is refused without --reissue;
// only the token's sha256 is stored; every step is in platform_audit; the token never reaches a log.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { base32Decode, totpAt, TOTP_STEP_SECONDS } from '../../auth/crypto'
import { createLogger } from '../../lib/logger'
import { issueOwnerEnrolment } from '../../auth/platform-owner'
import { runPlatformOwner } from '../../ops/platform-owner'
import { captureLogs } from '../helpers'
import { Browser, createAuthHarness, DAY_MS, type Harness } from './auth-harness'

let h: Harness
/** Every token any run printed, for the final "never in a log" check. */
const allTokens: string[] = []
const ORIGIN = 'https://app.zocampus.test'
const EMAIL = 'Founder@Zocampus.test'
const PASSWORD = 'a long enough password'

const env = (extra: Record<string, string> = {}) => ({
  PLATFORM_DATABASE_URL: 'postgres://unused',
  APP_BASE_URL: ORIGIN,
  NODE_ENV: 'test',
  ...extra,
})

/** One run of the ops command: what it printed (stdout), what it logged (JSON lines) and its exit code. */
async function ops(args: string[], extraEnv: Record<string, string> = {}) {
  let stdout = ''
  const logs = captureLogs()
  const code = await runPlatformOwner({
    argv: args,
    env: env(extraEnv),
    stdout: { write: (text: string) => (stdout += text) },
    logDestination: logs.destination,
    clock: h.runtime.clock,
    platformDb: h.platformDb,
  })
  const token = /#token=([A-Za-z0-9_-]{43})\n$/.exec(stdout)?.[1]
  if (token) allTokens.push(token)
  return { code, stdout, logs: logs.lines, logText: JSON.stringify(logs.lines), token }
}

const codeFor = (secret: string, offsetSteps = 0) =>
  totpAt(base32Decode(secret), Math.floor(h.runtime.clock.now().getTime() / 1000 / TOTP_STEP_SECONDS) + offsetSteps)

async function auditActions(): Promise<string[]> {
  const { rows } = await h.db.pool.query<{ action: string }>(
    `SELECT a.action FROM platform_audit a JOIN platform_users u ON u.id = a.entity_id
      WHERE u.email = $1 ORDER BY a.occurred_at, a.id`,
    [EMAIL.toLowerCase()],
  )
  return rows.map((r) => r.action)
}

async function userRow() {
  const { rows } = await h.db.pool.query(
    `SELECT id, role, name, password_hash, totp_secret, totp_enabled_at FROM platform_users WHERE email = $1`,
    [EMAIL.toLowerCase()],
  )
  return rows[0] as
    | {
        id: string
        role: string
        name: string
        password_hash: string | null
        totp_secret: string | null
        totp_enabled_at: Date | null
      }
    | undefined
}

/** Opens the link in a fresh browser and sets the password. */
async function usePassword(token: string, password = PASSWORD) {
  const browser = new Browser(h.app)
  await browser.get('/api/platform/me') // the CSRF cookie, as the page's first call
  const preview = await browser.post('/api/platform/enrol/preview', { token })
  const set = await browser.post('/api/platform/enrol/password', { token, password })
  return { browser, preview, set }
}

/** The authenticator step: a key, then its code. */
async function enrolTotp(browser: Browser) {
  const setup = await browser.post<{ secret: string; uri: string }>('/api/platform/enrol/totp/setup')
  expect(setup.status).toBe(200)
  const confirm = await browser.post('/api/platform/enrol/totp/confirm', { code: codeFor(setup.body.secret) })
  return { secret: setup.body.secret, uri: setup.body.uri, confirm }
}

beforeAll(async () => {
  h = await createAuthHarness()
  // Well in the past: the suite moves this clock forward by more than a day, and the ops runs date their links by
  // it, which the database refuses when they're ahead of its own now().
  h.runtime.clock.set('2026-01-05T04:30:00.000Z')
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

describe('issuing the link (the ops command)', () => {
  let token: string

  it('creates the owner with no password and no authenticator, and prints only the link', async () => {
    const run = await ops(['--email', EMAIL, '--name', 'Ganesh'])
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/^https:\/\/app\.zocampus\.test\/platform\/enrol#token=[A-Za-z0-9_-]{43}\n$/)
    expect(run.stdout.split('\n').filter(Boolean)).toHaveLength(1)
    token = run.token!
    expect(await userRow()).toMatchObject({
      role: 'owner',
      name: 'Ganesh',
      password_hash: null,
      totp_secret: null,
      totp_enabled_at: null,
    })
  })

  it('stores only the sha256 of the token, valid for 24 hours', async () => {
    const { rows } = await h.db.pool.query(
      `SELECT token_hash, created_at, expires_at, used_at, revoked_at FROM platform_enrolments`,
    )
    expect(rows).toHaveLength(1)
    const row = rows[0] as { token_hash: Buffer; created_at: Date; expires_at: Date; used_at: null }
    expect(row.token_hash.equals(createHash('sha256').update(token).digest())).toBe(true)
    expect(row.expires_at.getTime() - row.created_at.getTime()).toBe(DAY_MS)
    expect(row.used_at).toBeNull()
    // The token itself is nowhere in the database: not in a column, not in the audit.
    const dump = await h.db.pool.query(
      `SELECT (SELECT json_agg(e) FROM platform_enrolments e)::text AS e, (SELECT json_agg(a) FROM platform_audit a)::text AS a,
              (SELECT json_agg(u) FROM platform_users u)::text AS u`,
    )
    expect(JSON.stringify(dump.rows[0])).not.toContain(token)
  })

  it('logs a masked email and "enrolment link issued", never the token, the link or the address', async () => {
    const run = await ops(['--email', 'second@zocampus.test'])
    expect(run.code).toBe(0)
    const issued = run.logs.find((l) => l.msg === 'enrolment link issued')
    expect(issued).toMatchObject({ level: 'info', recipient: 's***@zocampus.test', created: true })
    expect(run.logText).not.toContain(run.token!)
    expect(run.logText).not.toContain('#token=')
    expect(run.logText).not.toContain('second@zocampus.test')
  })

  it('refuses a second link while one is open, unless --reissue', async () => {
    const again = await ops(['--email', EMAIL])
    expect(again.code).toBe(2)
    expect(again.stdout).toBe('')
    expect(again.logs.find((l) => l.reason === 'link_outstanding')).toBeDefined()
    expect(again.logText).toContain('--reissue')
  })

  it('--reissue revokes the open link first: the old token stops working, the new one works', async () => {
    const reissued = await ops(['--email', EMAIL, '--reissue'])
    expect(reissued.code).toBe(0)
    expect(reissued.logs.find((l) => l.msg === 'enrolment link issued')).toMatchObject({ revoked: 1, created: false })
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    expect((await browser.post('/api/platform/enrol/preview', { token })).status).toBe(401)
    const fresh = await browser.post('/api/platform/enrol/preview', { token: reissued.token })
    expect(fresh.status).toBe(200)
    expect(fresh.body).toEqual({ name: 'Ganesh', email: EMAIL.toLowerCase() })
    const { rows } = await h.db.pool.query(
      `SELECT count(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked,
              count(*) FILTER (WHERE revoked_at IS NULL AND used_at IS NULL)::int AS open
         FROM platform_enrolments e JOIN platform_users u ON u.id = e.platform_user_id WHERE u.email = $1`,
      [EMAIL.toLowerCase()],
    )
    expect(rows[0]).toEqual({ revoked: 1, open: 1 })
    token = reissued.token!
  })

  it('a link expires after 24 hours; a new run then issues a fresh one without --reissue', async () => {
    h.runtime.clock.advance(DAY_MS + 1_000)
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    expect((await browser.post('/api/platform/enrol/preview', { token })).status).toBe(401)
    const set = await browser.post('/api/platform/enrol/password', { token, password: PASSWORD })
    expect(set.status).toBe(401)
    expect((await userRow())!.password_hash).toBeNull()
    const next = await ops(['--email', EMAIL])
    expect(next.code).toBe(0)
    expect(next.logs.find((l) => l.msg === 'enrolment link issued')).toMatchObject({ revoked: 1 })
    const { rows } = await h.db.pool.query(
      `SELECT detail->>'reason' AS reason FROM platform_audit WHERE action = 'platform.enrolment_revoked'
        ORDER BY occurred_at, id`,
    )
    expect(rows.map((r) => r.reason)).toEqual(['reissued', 'expired_unused'])
  })

  it('the database refuses a link that lives longer than 24 hours', async () => {
    const { id } = (await userRow())!
    const error = await h.db.pool
      .query(
        `INSERT INTO platform_enrolments (id, platform_user_id, token_hash, created_at, expires_at, revoked_at)
         VALUES (gen_random_uuid(), $1, decode(repeat('ab', 32), 'hex'), now(), now() + interval '25 hours', now())`,
        [id],
      )
      .catch((e: unknown) => e)
    expect((error as { code?: string }).code).toBe('23514')
  })

  it('the database refuses a link dated in the future (an operator clock running fast)', async () => {
    const { id } = (await userRow())!
    const error = await h.db.pool
      .query(
        `INSERT INTO platform_enrolments (id, platform_user_id, token_hash, created_at, expires_at, revoked_at)
         VALUES (gen_random_uuid(), $1, decode(repeat('cd', 32), 'hex'), now() + interval '2 days',
                 now() + interval '2 days 23 hours', now())`,
        [id],
      )
      .catch((e: unknown) => e)
    expect((error as { code?: string }).code).toBe('23514')
  })

  it('rejects bad usage and settings (exit 2), before touching the database', async () => {
    expect((await ops([])).code).toBe(2)
    expect((await ops(['--email'])).code).toBe(2)
    expect((await ops(['--email', 'not-an-email'])).code).toBe(2)
    expect((await ops(['--email', EMAIL, '--bogus'])).code).toBe(2)
    // A real environment needs https and its APP_ENV.
    expect(
      (await ops(['--email', EMAIL], { NODE_ENV: 'production', APP_ENV: 'staging', APP_BASE_URL: 'http://x.test' }))
        .code,
    ).toBe(2)
    expect((await ops(['--email', EMAIL], { NODE_ENV: 'production', APP_ENV: '' })).code).toBe(2)
  })
})

describe('enrolling through the link', () => {
  let token: string
  let secret: string
  let owner: Browser

  beforeAll(async () => {
    const run = await ops(['--email', EMAIL, '--reissue'])
    expect(run.code).toBe(0)
    token = run.token!
  })

  it('every enrolment step needs the CSRF token, like sign-in (login CSRF; Prompt 36), and leaves the link unused', async () => {
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    for (const [path, body] of [
      ['/api/platform/enrol/preview', { token }],
      ['/api/platform/enrol/password', { token, password: PASSWORD }],
      ['/api/platform/enrol/totp/setup', {}],
      ['/api/platform/enrol/totp/confirm', { code: '123456' }],
    ] as const) {
      const r = await browser.post(path, body, { csrf: false })
      expect(r.status, path).toBe(403)
      expect(r.body, path).toMatchObject({ error: { code: 'csrf_failed' } })
    }
    expect((await userRow())!.password_hash).toBeNull()
  })

  it('refuses a short password, and leaves the link unused', async () => {
    const { set } = await usePassword(token, 'short')
    expect(set.status).toBe(400)
    expect((await userRow())!.password_hash).toBeNull()
  })

  it('sets the password (scrypt) and opens an enrolling session that can do nothing else', async () => {
    const { browser, preview, set } = await usePassword(token)
    expect(preview.status).toBe(200)
    expect(set.status).toBe(200)
    expect(set.body).toEqual({ status: 'totp_setup_required' })
    expect((await userRow())!.password_hash).toMatch(/^\$scrypt\$/)
    expect((await browser.get('/api/platform/me')).status).toBe(401)
    expect((await browser.get('/api/platform/schools')).status).toBe(401)
    expect((await browser.post('/api/platform/auth/totp', { code: '123456' })).status).toBe(401)
    owner = browser
  })

  it('the link works once: a second use is refused and changes nothing', async () => {
    const before = (await userRow())!.password_hash
    const { preview, set } = await usePassword(token, 'another long password')
    expect(preview.status).toBe(401)
    expect(set.status).toBe(401)
    expect((await userRow())!.password_hash).toBe(before)
  })

  it('a half-enrolled account cannot sign in with its password', async () => {
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    const r = await browser.post('/api/platform/auth/sign-in', { email: EMAIL, password: PASSWORD })
    expect(r.status).toBe(401)
    const { rows } = await h.db.pool.query(
      `SELECT detail->>'reason' AS reason FROM platform_audit WHERE action = 'auth.sign_in_failed' AND realm = 'platform'
        ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    )
    expect(rows[0].reason).toBe('not_enrolled')
  })

  it('the authenticator step: QR uri and key, a wrong code refused, the right code signs in', async () => {
    const setup = await owner.post<{ secret: string; uri: string }>('/api/platform/enrol/totp/setup')
    expect(setup.status).toBe(200)
    secret = setup.body.secret
    // Asking again (a reload of the page) shows the same key, so an app that already scanned it keeps working.
    const again = await owner.post<{ secret: string }>('/api/platform/enrol/totp/setup')
    expect(again.body.secret).toBe(secret)
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(setup.body.uri).toBe(
      `otpauth://totp/School%20OS%20Platform:founder%40zocampus.test?secret=${secret}&issuer=School%20OS%20Platform&algorithm=SHA1&digits=6&period=30`,
    )
    // Stored sealed, never in the clear.
    const sealed = (await userRow())!.totp_secret!
    expect(sealed).toMatch(/^v1:/)
    expect(sealed).not.toContain(secret)
    const wrong = await owner.post('/api/platform/enrol/totp/confirm', {
      code: codeFor(secret, 5),
    })
    expect(wrong.status).toBe(401)
    expect((await userRow())!.totp_enabled_at).toBeNull()
    const right = await owner.post('/api/platform/enrol/totp/confirm', { code: codeFor(secret) })
    expect(right.status).toBe(200)
    expect(right.body).toEqual({ status: 'signed_in' })
    expect((await userRow())!.totp_enabled_at).not.toBeNull()
    const me = await owner.get<{ user: { email: string; role: string } }>('/api/platform/me')
    expect(me.status).toBe(200)
    expect(me.body.user).toMatchObject({ email: EMAIL.toLowerCase(), role: 'owner' })
    // Done: the enrolment endpoints are closed to this (now active) session.
    expect((await owner.post('/api/platform/enrol/totp/setup')).status).toBe(401)
  })

  it('afterwards the owner signs in normally, with the password and the authenticator', async () => {
    h.runtime.clock.advance(TOTP_STEP_SECONDS * 1000)
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    expect((await browser.post('/api/platform/auth/sign-in', { email: EMAIL, password: PASSWORD })).status).toBe(200)
    expect((await browser.post('/api/platform/auth/totp', { code: codeFor(secret) })).status).toBe(200)
    expect((await browser.get('/api/platform/me')).status).toBe(200)
  })

  it('every step is audited in platform_audit', async () => {
    const actions = await auditActions()
    for (const action of [
      'platform.owner_created',
      'platform.enrolment_issued',
      'platform.enrolment_revoked',
      'auth.enrolment_failed',
      'auth.enrolment_password_set',
      'auth.enrolment_totp_issued',
      'auth.totp_enabled',
      'auth.enrolment_completed',
      'auth.sign_in',
    ]) {
      expect(actions, action).toContain(action)
    }
    const { rows } = await h.db.pool.query(
      `SELECT detail->>'reason' AS reason, detail->>'step' AS step FROM platform_audit
        WHERE action = 'auth.enrolment_failed' ORDER BY occurred_at, id`,
    )
    expect(rows).toEqual(
      expect.arrayContaining([
        { reason: 'bad_link', step: 'password' },
        { reason: 'wrong_code', step: 'totp' },
      ]),
    )
  })

  it('an owner with a password is refused without --reissue; a reissued link replaces password and authenticator', async () => {
    const refused = await ops(['--email', EMAIL])
    expect(refused.code).toBe(2)
    expect(refused.logs.find((l) => l.reason === 'has_password')).toBeDefined()
    expect(refused.stdout).toBe('')

    const reissued = await ops(['--email', EMAIL, '--reissue'])
    expect(reissued.code).toBe(0)
    // The reissue cuts the account off at once: its sessions end, and the old password no longer signs in.
    expect((await owner.get('/api/platform/me')).status).toBe(401)
    expect(await userRow()).toMatchObject({ password_hash: null, totp_secret: null, totp_enabled_at: null })
    const old = new Browser(h.app)
    await old.get('/api/platform/me')
    expect((await old.post('/api/platform/auth/sign-in', { email: EMAIL, password: PASSWORD })).status).toBe(401)
    const { browser, set } = await usePassword(reissued.token!, 'a brand new password')
    expect(set.status).toBe(200)
    const { confirm } = await enrolTotp(browser)
    expect(confirm.status).toBe(200)
    expect((await browser.get('/api/platform/me')).status).toBe(200)
  })

  it('no token ever reaches the API log', async () => {
    const { rows } = await h.db.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM platform_enrolments`)
    expect(rows[0]!.n).toBeGreaterThan(3)
    const text = JSON.stringify(h.runtime.logs)
    expect(allTokens.length).toBeGreaterThan(5)
    for (const t of allTokens) expect(text).not.toContain(t)
    expect(text).not.toContain('#token=')
    expect(text).not.toContain(secret)
    expect(text).not.toContain(PASSWORD)
  })
})

describe('half-finished enrolments', () => {
  it('the enrolling session lasts 30 minutes, then the link holder must ask again', async () => {
    const run = await ops(['--email', 'slow@zocampus.test'])
    const { browser, set } = await usePassword(run.token!)
    expect(set.status).toBe(200)
    h.runtime.clock.advance(29 * 60_000)
    expect((await browser.post('/api/platform/enrol/totp/setup')).status).toBe(200)
    h.runtime.clock.advance(2 * 60_000)
    expect((await browser.post('/api/platform/enrol/totp/setup')).status).toBe(401)
  })

  it("a reissue ends the earlier link's enrolling session and its unconfirmed key", async () => {
    const first = await ops(['--email', 'leaked@zocampus.test'])
    const { browser: intruder, set } = await usePassword(first.token!, 'intruder long password')
    expect(set.status).toBe(200)
    const setup = await intruder.post<{ secret: string }>('/api/platform/enrol/totp/setup')
    expect(setup.status).toBe(200)
    const reissued = await ops(['--email', 'leaked@zocampus.test', '--reissue'])
    expect(reissued.code).toBe(0)
    const confirm = await intruder.post('/api/platform/enrol/totp/confirm', { code: codeFor(setup.body.secret) })
    expect(confirm.status).toBe(401)
    const { rows } = await h.db.pool.query(
      `SELECT totp_secret, totp_enabled_at FROM platform_users WHERE email = 'leaked@zocampus.test'`,
    )
    expect(rows[0]).toEqual({ totp_secret: null, totp_enabled_at: null })
    // The real owner finishes with the new link.
    const { browser, set: mine } = await usePassword(reissued.token!)
    expect(mine.status).toBe(200)
    expect((await enrolTotp(browser)).confirm.status).toBe(200)
  })

  it("a disabled account's link stops working, and only an enrolled owner counts as enabled", async () => {
    const run = await ops(['--email', 'gone@zocampus.test'])
    const { rows } = await h.db.pool.query<{ id: string }>(
      `SELECT id FROM platform_users WHERE email = 'gone@zocampus.test'`,
    )
    const id = rows[0]!.id
    const enabled = async () =>
      (await h.db.appPool.query(`SELECT platform_user_enabled($1) AS ok`, [id])).rows[0].ok as boolean
    expect(await enabled()).toBe(false) // an owner without a confirmed authenticator
    await h.db.pool.query(`UPDATE platform_users SET disabled_at = now() WHERE id = $1`, [id])
    const browser = new Browser(h.app)
    await browser.get('/api/platform/me')
    expect((await browser.post('/api/platform/enrol/preview', { token: run.token })).status).toBe(401)
    const set = await browser.post('/api/platform/enrol/password', { token: run.token, password: PASSWORD })
    expect(set.status).toBe(401)
  })

  it('a confirmed code cannot be replayed to sign in again', async () => {
    const run = await ops(['--email', 'replay@zocampus.test'])
    const { browser, set } = await usePassword(run.token!)
    expect(set.status).toBe(200)
    const { secret: key, confirm } = await enrolTotp(browser)
    expect(confirm.status).toBe(200)
    const code = codeFor(key)
    expect((await browser.post('/api/platform/enrol/totp/confirm', { code })).status).toBe(401)
    const again = new Browser(h.app)
    await again.get('/api/platform/me')
    const signIn = await again.post('/api/platform/auth/sign-in', { email: 'replay@zocampus.test', password: PASSWORD })
    expect(signIn.status).toBe(200)
    expect((await again.post('/api/platform/auth/totp', { code })).status).toBe(401)
  })
})

describe("the database's clock", () => {
  it('without a fixed time (the real command), the link is dated by the database: now, for 24 hours', async () => {
    const issued = await issueOwnerEnrolment(h.platformDb, {
      email: 'dbclock@zocampus.test',
      reissue: false,
      requestId: 'ops:test',
    })
    const { rows } = await h.db.pool.query<{ skew: number }>(
      `SELECT abs(extract(epoch FROM (created_at - now())))::float AS skew FROM platform_enrolments
        WHERE platform_user_id = $1`,
      [issued.platformUserId],
    )
    expect(rows[0]!.skew).toBeLessThan(60)
    expect(issued.expiresAt.getTime() - Date.now()).toBeGreaterThan(DAY_MS - 120_000)
    expect(issued.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(DAY_MS + 60_000)
  })
})

describe('one-time use under a race', () => {
  it('two requests with the same link at once: exactly one sets the password', async () => {
    const run = await ops(['--email', 'race@zocampus.test'])
    expect(run.code).toBe(0)
    const a = new Browser(h.app)
    const b = new Browser(h.app)
    await a.get('/api/platform/me')
    await b.get('/api/platform/me')
    const results = await Promise.all([
      a.post('/api/platform/enrol/password', { token: run.token, password: 'first long password' }),
      b.post('/api/platform/enrol/password', { token: run.token, password: 'second long password' }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 401])
    const { rows } = await h.db.pool.query(
      `SELECT count(*)::int AS n FROM platform_sessions s JOIN platform_users u ON u.id = s.platform_user_id
        WHERE u.email = 'race@zocampus.test' AND s.state = 'enrolling'`,
    )
    expect(rows[0].n).toBe(1)
  })
})

describe('the platform realm stays closed', () => {
  it("app_user can't read or write platform_enrolments", async () => {
    const client = await h.db.appPool.connect()
    try {
      const read = await client.query('SELECT count(*) FROM platform_enrolments').catch((e: unknown) => e)
      expect((read as { code?: string }).code).toBe('42501')
      const write = await client.query(`UPDATE platform_enrolments SET used_at = now()`).catch((e: unknown) => e)
      expect((write as { code?: string }).code).toBe('42501')
    } finally {
      client.release()
    }
  })
})

// The CLI log goes through the same masking logger as the API (createLogger): a sanity check that an email in a log
// line is masked even when a caller passes it whole.
describe('logger masking', () => {
  it('masks an email passed whole', () => {
    const logs = captureLogs()
    createLogger({ level: 'info', release: 't', destination: logs.destination }).info({ to: EMAIL }, 'x')
    expect(JSON.stringify(logs.lines)).not.toContain(EMAIL)
  })
})
