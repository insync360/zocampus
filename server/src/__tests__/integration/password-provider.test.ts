// The IAM token provider as node-postgres really uses it: the pool calls the `password` function for every new
// connection, and the provider signs once per reuse window. Local Postgres has no IAM, so the "signer" hands out the
// role's local password; what is under test is the wiring (a function password, per-connection calls, caching), and
// that password auth through a URL still works alongside it. The TLS side is covered in db-connection.test.ts.
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  clientDroppingRejectedTokens,
  createTokenProvider,
  IAM_TOKEN_REUSE_MS,
  isAuthFailureInChain,
  type DbConnection,
  type TokenSigner,
} from '../../db/connection'
import { APP_CONNECT_TIMEOUT_MS, createPool, MIGRATE_CONNECT_TIMEOUT_MS } from '../../db/pool'
import { credentialFromUrl, setLocalRolePasswords } from '../../db/roles'
import { createJobs, migrateJobs, type RecurringJob } from '../../jobs'
import { createLogger } from '../../lib/logger'
import { captureLogs } from '../helpers'
import { createTestSchema, TEST_APP_DATABASE_URL, TEST_DATABASE_URL, type TestDatabase } from './test-db'

// app_user must exist with its local password. On a fresh database (CI, if this file runs first) that takes a full
// test schema; otherwise just (re)set the password, which is much lighter on the shared test database.
let db: TestDatabase | undefined
// A throwaway schema for pg-boss (created empty; pg-boss installs itself into it).
let jobsDb: TestDatabase
beforeAll(async () => {
  jobsDb = await createTestSchema({ migrated: false })
  const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 })
  try {
    const { rows } = await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = 'app_user'`)
    if (rows.length) await setLocalRolePasswords(admin, [credentialFromUrl(TEST_APP_DATABASE_URL)!], 'test')
    else db = await createTestSchema()
  } finally {
    await admin.end()
  }
}, 30_000)
afterAll(async () => {
  await db?.drop()
  await jobsDb?.drop()
})

/** Host settings from a URL, with the password from `password` (an IAM-style provider). No TLS: local Postgres. */
function hostConnection(urlText: string, password: () => Promise<string>, Client?: typeof pg.Client) {
  const url = new URL(urlText)
  // Local Postgres has no TLS; on AWS dbConnection() always sets `ssl` (covered in db-connection.test.ts).
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password,
    ...(Client ? { Client } : {}),
  } as unknown as DbConnection
}

/** Hands out the given passwords in order, then the last one again; counts signings. */
function scriptedSigner(passwords: string[]) {
  let calls = 0
  const signer: TokenSigner & { calls(): number } = {
    calls: () => calls,
    getAuthToken: async () => passwords[Math.min(calls++, passwords.length - 1)]!,
  }
  return signer
}

describe('a password function on the pool (how IAM tokens reach Postgres)', () => {
  it('signs once per reuse window across several new connections', async () => {
    const url = new URL(TEST_APP_DATABASE_URL)
    let signings = 0
    let now = 0
    const password = createTokenProvider({
      signer: {
        getAuthToken: async () => {
          signings++
          return decodeURIComponent(url.password)
        },
      },
      now: () => now,
    })
    let calls = 0
    const pool = new pg.Pool({
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: decodeURIComponent(url.username),
      password: () => {
        calls++
        return password()
      },
      max: 3,
      idleTimeoutMillis: 1,
    })
    try {
      // Three clients at once: three connections, three password calls, one signing.
      const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()])
      const users = await Promise.all(clients.map((c) => c.query<{ u: string }>('SELECT current_user AS u')))
      expect(users.map((r) => r.rows[0]!.u)).toEqual(['app_user', 'app_user', 'app_user'])
      for (const c of clients) c.release(true) // destroy, so the next checkout opens a new connection
      expect(calls).toBe(3)
      expect(signings).toBe(1)

      // After the reuse window a new connection gets a newly signed token.
      now += IAM_TOKEN_REUSE_MS
      const again = await pool.connect()
      again.release(true)
      expect(calls).toBe(4)
      expect(signings).toBe(2)
    } finally {
      await pool.end()
    }
  })

  it('still connects with a plain URL password (local development and CI)', async () => {
    const pool = new pg.Pool({ connectionString: TEST_APP_DATABASE_URL, max: 1 })
    try {
      const { rows } = await pool.query<{ u: string }>('SELECT current_user AS u')
      expect(rows[0]!.u).toBe('app_user')
    } finally {
      await pool.end()
    }
  })
})

describe('a rejected token is dropped (S2)', () => {
  const realPassword = decodeURIComponent(new URL(TEST_APP_DATABASE_URL).password)

  async function twoAttempts(withClient: boolean) {
    const signer = scriptedSigner(['not-the-password', realPassword])
    const provider = createTokenProvider({ signer, now: () => 0 }) // the clock never moves: only invalidate re-signs
    const conn = hostConnection(
      TEST_APP_DATABASE_URL,
      provider,
      withClient ? clientDroppingRejectedTokens(provider.invalidate) : undefined,
    )
    const pool = new pg.Pool({ ...conn, max: 1 })
    try {
      const first = await pool.query('SELECT 1').then(
        () => undefined,
        (e: NodeJS.ErrnoException) => e.code,
      )
      const second = await pool.query<{ u: string }>('SELECT current_user AS u').then(
        (r) => r.rows[0]!.u,
        (e: NodeJS.ErrnoException) => e.code,
      )
      return { first, second, signings: signer.calls() }
    } finally {
      await pool.end()
    }
  }

  it('signs a new token on the next connect after Postgres rejects one (28P01)', async () => {
    expect(await twoAttempts(true)).toEqual({ first: '28P01', second: 'app_user', signings: 2 })
  })

  it('without the client class the rejected token would be reused for its whole window', async () => {
    expect(await twoAttempts(false)).toEqual({ first: '28P01', second: '28P01', signings: 1 })
  })
})

describe('pg-boss with a password function (S5)', () => {
  const log = createLogger({ level: 'silent', release: 'test', destination: captureLogs().destination })

  it('installs (migrateJobs) and runs (createJobs) on connections whose password is a token provider', async () => {
    const signer = scriptedSigner([decodeURIComponent(new URL(TEST_DATABASE_URL).password)])
    const provider = createTokenProvider({ signer })
    const connection = hostConnection(TEST_DATABASE_URL, provider, clientDroppingRejectedTokens(provider.invalidate))
    const jobs: RecurringJob[] = [{ name: 'password-probe', cron: '0 0 1 1 *', run: async () => ({ ok: true }) }]

    await migrateJobs({ connection, jobs, schema: jobsDb.jobsSchema })
    const app = createJobs({ connection, log, jobs, schema: jobsDb.jobsSchema })
    try {
      await app.start()
      expect(app.isRunning()).toBe(true)
      expect(await app.boss()!.getQueue('password-probe')).toBeTruthy()
    } finally {
      await app.stop()
    }
    // Several connections across two pg-boss pools, one signing (inside the reuse window).
    expect(signer.calls()).toBe(1)
  }, 30_000)
})

describe('a rejected token through pg-boss (S2 + S5)', () => {
  const jobs: RecurringJob[] = [{ name: 'rejected-probe', cron: '0 0 1 1 *', run: async () => ({ ok: true }) }]
  const real = decodeURIComponent(new URL(TEST_DATABASE_URL).password)

  it("pg-boss's own pool uses the client class: a 28P01 drops the token and the next connection re-signs", async () => {
    const signer = scriptedSigner(['not-the-password', real])
    const provider = createTokenProvider({ signer, now: () => 0 }) // the clock never moves: only invalidate re-signs
    const connection = hostConnection(TEST_DATABASE_URL, provider, clientDroppingRejectedTokens(provider.invalidate))
    // pg-boss retries its first query on a new connection, which now gets the re-signed (good) token. If it gave up
    // instead, a second run must succeed; either way the rejected token was signed once and dropped.
    const first = await migrateJobs({ connection, jobs, schema: jobsDb.jobsSchema }).then(
      () => undefined,
      (e: unknown) => e,
    )
    if (first) {
      expect(isAuthFailureInChain(first)).toBe(true)
      await migrateJobs({ connection, jobs, schema: jobsDb.jobsSchema })
    }
    expect(signer.calls()).toBe(2)
  }, 30_000)

  it('without the client class pg-boss keeps the rejected token and fails', async () => {
    const signer = scriptedSigner(['not-the-password', real])
    const provider = createTokenProvider({ signer, now: () => 0 })
    const connection = hostConnection(TEST_DATABASE_URL, provider)
    const error = await migrateJobs({ connection, jobs, schema: jobsDb.jobsSchema }).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(isAuthFailureInChain(error)).toBe(true)
    expect(signer.calls()).toBe(1)
  }, 30_000)
})

describe('connect timeouts (S3)', () => {
  const log = createLogger({ level: 'silent', release: 'test', destination: captureLogs().destination })

  it('are 2 s for the app and 15 s for the migrate step', async () => {
    expect(APP_CONNECT_TIMEOUT_MS).toBe(2_000)
    expect(MIGRATE_CONNECT_TIMEOUT_MS).toBe(15_000)
    const app = createPool({ connectionString: TEST_DATABASE_URL, log })
    const migrate = createPool({
      connectionString: TEST_DATABASE_URL,
      log,
      connectionTimeoutMs: MIGRATE_CONNECT_TIMEOUT_MS,
    })
    try {
      expect(app.options.connectionTimeoutMillis).toBe(2_000)
      expect(migrate.options.connectionTimeoutMillis).toBe(15_000)
    } finally {
      await Promise.all([app.end(), migrate.end()])
    }
  })
})
