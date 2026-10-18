// Prompt 37: sliding a session's idle expiry is the one write nearly every signed-in request makes (at most once a
// minute per session). In the morning-peak load test those UPDATEs were most of the database's active time, every one
// waiting for its own WAL flush (LWLock:WALWrite / IO:WALSync). The touch now commits without waiting for the flush
// (synchronous_commit off, for that transaction only): a crash can lose the last fraction of a second of touches,
// which only means a session's idle expiry slides a minute less. Nothing else is ever written that way.
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSession, touchSession } from '../../auth/sessions'
import { users } from '../../db/auth-schema'
import { schema } from '../../db/schema'
import { uuidv7 } from '../../lib/uuid'
import { TEST_NOW } from '../helpers'
import { createAuthHarness, type Harness } from './auth-harness'
import { TEST_APP_DATABASE_URL } from './test-db'

let h: Harness
let single: pg.Pool
const logged: string[] = []

beforeAll(async () => {
  h = await createAuthHarness()
  // One connection, so the test sees the very connection the touch used.
  single = new pg.Pool({ connectionString: TEST_APP_DATABASE_URL, max: 1, options: `-c search_path=${h.db.schema}` })
}, 60_000)

afterAll(async () => {
  await single?.end()
  await h?.close()
}, 30_000)

describe('touchSession', () => {
  it('slides the idle expiry in a transaction that skips the WAL flush wait, and leaves the connection as it was', async () => {
    const db = drizzle({ client: single, schema, logger: { logQuery: (query) => void logged.push(query) } })
    const userId = uuidv7()
    await db.insert(users).values({ id: userId, name: 'Touch Test', phone: '+911990000001' })
    const now = new Date(TEST_NOW)
    const { row } = await createSession(db, {
      userId,
      schoolId: h.a.id,
      method: 'otp',
      activeRole: 'parent',
      state: 'active',
      device: 'phone',
      remember: false,
      now,
    })
    logged.length = 0
    const later = new Date(now.getTime() + 5 * 60_000)
    const touched = await touchSession(db, row, later)
    expect(touched.lastSeenAt).toEqual(later)
    expect(touched.idleExpiresAt.getTime()).toBeGreaterThan(row.idleExpiresAt.getTime())

    // set_config(..., true) is transaction-local: the flush wait is skipped for the touch's own commit only.
    const setting = logged.findIndex((q) => /set_config\('synchronous_commit', 'off', true\)/.test(q))
    const update = logged.findIndex((q) => q.startsWith('update "sessions" set "last_seen_at"'))
    expect(setting).toBeGreaterThanOrEqual(0)
    expect(update).toBeGreaterThan(setting)
    const { rows } = await single.query<{ synchronous_commit: string }>('SHOW synchronous_commit')
    expect(rows[0]!.synchronous_commit).toBe('on')

    const stored = await single.query<{ last_seen_at: Date }>('SELECT last_seen_at FROM sessions WHERE id = $1', [
      row.id,
    ])
    expect(stored.rows[0]!.last_seen_at).toEqual(later)
  })

  it('still writes nothing within a minute of the last touch', async () => {
    const db = drizzle({ client: single, schema, logger: { logQuery: (query) => void logged.push(query) } })
    const userId = uuidv7()
    await db.insert(users).values({ id: userId, name: 'Touch Test 2', phone: '+911990000002' })
    const now = new Date(TEST_NOW)
    const { row } = await createSession(db, {
      userId,
      schoolId: h.a.id,
      method: 'otp',
      activeRole: 'parent',
      state: 'active',
      device: 'phone',
      remember: false,
      now,
    })
    logged.length = 0
    expect(await touchSession(db, row, new Date(now.getTime() + 30_000))).toBe(row)
    expect(logged).toEqual([])
  })
})
