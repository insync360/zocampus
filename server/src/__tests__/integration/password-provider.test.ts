// The IAM token provider as node-postgres really uses it: the pool calls the `password` function for every new
// connection, and the provider signs once per reuse window. Local Postgres has no IAM, so the "signer" hands out the
// role's local password; what is under test is the wiring (a function password, per-connection calls, caching), and
// that password auth through a URL still works alongside it. The TLS side is covered in db-connection.test.ts.
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTokenProvider, IAM_TOKEN_REUSE_MS } from '../../db/connection'
import { credentialFromUrl, setLocalRolePasswords } from '../../db/roles'
import { createTestSchema, TEST_APP_DATABASE_URL, TEST_DATABASE_URL, type TestDatabase } from './test-db'

// app_user must exist with its local password. On a fresh database (CI, if this file runs first) that takes a full
// test schema; otherwise just (re)set the password, which is much lighter on the shared test database.
let db: TestDatabase | undefined
beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 })
  try {
    const { rows } = await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = 'app_user'`)
    if (rows.length) await setLocalRolePasswords(admin, [credentialFromUrl(TEST_APP_DATABASE_URL)!], 'test')
    else db = await createTestSchema()
  } finally {
    await admin.end()
  }
}, 30_000)
afterAll(() => db?.drop())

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
