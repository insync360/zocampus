// The school lifecycle in the database (Prompt 7; PLAT-3, PLAT-9; migration 0006): transition_school() is the only way
// to move a school, re-checks the state machine under a row lock and writes platform_audit; suspended schools are
// read-only for app_user (RESTRICTIVE policies); v1.1 modules can be on only in the one demo school.
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIFECYCLE_STATES, transitionRule, type LifecycleState } from '@shared/lifecycle'
import { createDatabase } from '../../db/pool'
import { createPlatformDatabase, withPlatform, withSchool } from '../../db/school-scope'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { uuidv7 } from '../../lib/uuid'
import { pgCode } from './leak/leak-checks'
import { createTestSchema, TEST_PLATFORM_DATABASE_URL, type TestDatabase } from './test-db'

let db: TestDatabase
let platformUser: string
let disabledUser: string
let supportUser: string
const schools: Record<string, string> = {}

async function addPlatformUser(email: string, disabled = false, role: 'owner' | 'support' = 'owner') {
  const id = uuidv7()
  await db.pool.query(
    `INSERT INTO platform_users (id, email, name, role, password_hash, totp_secret, disabled_at)
     VALUES ($1, $2, 'Owner', $4, '$scrypt$test', 'v1:test', $3)`,
    [id, email, disabled ? new Date() : null, role],
  )
  return id
}

/** A synthetic school in the given state (set directly as the superuser: fixtures only). */
async function school(key: string, state: LifecycleState) {
  const app = createDatabase(db.appPool)
  const platform = createPlatformDatabase(db.platformPool)
  const { schoolId } = await loadSchool(app, platform, syntheticSchool({ key, name: key, students: 2 }))
  await db.pool.query('UPDATE schools SET lifecycle_state = $2 WHERE id = $1', [schoolId, state])
  schools[key] = schoolId
  return schoolId
}

const call = (
  pool: pg.Pool | pg.PoolClient,
  schoolId: string,
  from: string,
  to: string,
  user: string | null = platformUser,
  reason: string | null = null,
  now: Date = new Date(),
) =>
  pool
    .query('SELECT * FROM transition_school($1, $2, $3, $4, $5, $6, $7)', [
      schoolId,
      from,
      to,
      user,
      reason,
      'req-1',
      now,
    ])
    .catch((e: unknown) => e as Error)

/** The school admin's handover sign-off, as a fixture (0011: Handover → Live needs it; LC006 otherwise). */
async function signed(schoolId: string) {
  const user = uuidv7()
  await db.pool.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Signer', $2)`, [user, `${user}@signer.test`])
  await db.pool.query('UPDATE schools SET handover_signed_at = now(), handover_signed_by = $2 WHERE id = $1', [
    schoolId,
    user,
  ])
}

const stateOf = async (schoolId: string) =>
  (await db.pool.query('SELECT lifecycle_state FROM schools WHERE id = $1', [schoolId])).rows[0].lifecycle_state

const transitionsOf = async (schoolId: string) =>
  (
    await db.pool.query(
      `SELECT actor_type, actor_id::text, action, entity_type, entity_id::text, school_id::text, before, after, reason,
              request_id, realm
         FROM platform_audit WHERE school_id = $1 AND action = 'school.lifecycle_changed' ORDER BY occurred_at, id`,
      [schoolId],
    )
  ).rows

beforeAll(async () => {
  db = await createTestSchema()
  platformUser = await addPlatformUser('owner@schoolos.test')
  disabledUser = await addPlatformUser('gone@schoolos.test', true)
  supportUser = await addPlatformUser('support@schoolos.test', false, 'support')
}, 60_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

describe('transition_school', { timeout: 30_000 }, () => {
  it('allows exactly the pairs shared/lifecycle.ts allows (the SQL mirror matches)', async () => {
    const { rows } = await db.pool.query<{ f: string; t: string; ok: boolean }>(
      `SELECT f, t, lifecycle_transition_allowed(f, t) AS ok
         FROM unnest($1::text[]) AS f CROSS JOIN unnest($1::text[]) AS t`,
      [LIFECYCLE_STATES],
    )
    expect(rows).toHaveLength(49)
    for (const r of rows) {
      expect(r.ok, `${r.f} → ${r.t}`).toBe(transitionRule(r.f as LifecycleState, r.t as LifecycleState) !== undefined)
    }
  })

  it('moves the school and writes one platform_audit row with before, after, reason and actor', async () => {
    const id = await school('lc-move', 'draft')
    const r = await call(db.platformPool, id, 'draft', 'setup', platformUser, '  Contract signed  ')
    expect(r).not.toBeInstanceOf(Error)
    expect(await stateOf(id)).toBe('setup')
    const { rows } = await db.pool.query('SELECT lifecycle_changed_at FROM schools WHERE id = $1', [id])
    expect(rows[0].lifecycle_changed_at).toBeInstanceOf(Date)
    expect(await transitionsOf(id)).toEqual([
      {
        actor_type: 'platform',
        actor_id: platformUser,
        action: 'school.lifecycle_changed',
        entity_type: 'school',
        entity_id: id,
        school_id: id,
        before: { state: 'draft' },
        after: { state: 'setup' },
        reason: 'Contract signed',
        request_id: 'req-1',
        realm: 'platform',
      },
    ])
  })

  it('refuses a pair the state machine does not allow, and changes nothing', async () => {
    const id = await school('lc-skip', 'draft')
    expect(pgCode(await call(db.platformPool, id, 'draft', 'live'))).toBe('LC002')
    expect(pgCode(await call(db.platformPool, id, 'draft', 'draft'))).toBe('LC002')
    expect(await stateOf(id)).toBe('draft')
    expect(await transitionsOf(id)).toEqual([])
  })

  it('refuses when the school is no longer in the state the caller checked (stale)', async () => {
    const id = await school('lc-stale', 'setup')
    expect(pgCode(await call(db.platformPool, id, 'draft', 'setup'))).toBe('LC001')
    expect(await stateOf(id)).toBe('setup')
  })

  it('suspending and offboarding need a reason', async () => {
    const id = await school('lc-reason', 'live')
    expect(pgCode(await call(db.platformPool, id, 'live', 'suspended', platformUser, null))).toBe('LC003')
    expect(pgCode(await call(db.platformPool, id, 'live', 'suspended', platformUser, '   '))).toBe('LC003')
    expect(pgCode(await call(db.platformPool, id, 'live', 'offboarded', platformUser, ''))).toBe('LC003')
    expect(await call(db.platformPool, id, 'live', 'suspended', platformUser, 'Unpaid')).not.toBeInstanceOf(Error)
  })

  it('needs an enabled platform user, and an existing school', async () => {
    const id = await school('lc-actor', 'draft')
    expect(pgCode(await call(db.platformPool, id, 'draft', 'setup', null))).toBe('42501')
    expect(pgCode(await call(db.platformPool, id, 'draft', 'setup', disabledUser))).toBe('42501')
    expect(pgCode(await call(db.platformPool, id, 'draft', 'setup', uuidv7()))).toBe('42501')
    expect(pgCode(await call(db.platformPool, uuidv7(), 'draft', 'setup'))).toBe('23503')
    expect(await stateOf(id)).toBe('draft')
  })

  it('only the owner role moves schools; support may not', async () => {
    const id = await school('lc-support', 'draft')
    expect(pgCode(await call(db.platformPool, id, 'draft', 'setup', supportUser))).toBe('42501')
    expect(await stateOf(id)).toBe('draft')
  })

  it('never offboards the demo school (a permanent tenant); suspending it is reversible and allowed', async () => {
    const id = await school('lc-permanent', 'live')
    await db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [id])
    try {
      expect(pgCode(await call(db.platformPool, id, 'live', 'offboarded', platformUser, 'x'))).toBe('LC004')
      expect(await stateOf(id)).toBe('live')
      expect(await call(db.platformPool, id, 'live', 'suspended', platformUser, 'x')).not.toBeInstanceOf(Error)
      expect(pgCode(await call(db.platformPool, id, 'suspended', 'offboarded', platformUser, 'x'))).toBe('LC004')
      expect(await call(db.platformPool, id, 'suspended', 'live')).not.toBeInstanceOf(Error)
    } finally {
      await db.pool.query('UPDATE schools SET is_demo = false WHERE id = $1', [id])
    }
  })

  it('Handover → Live waits for the school admin’s sign-off (LC006), and then sets the billing start date', async () => {
    const id = await school('lc-unsigned', 'handover')
    expect(pgCode(await call(db.platformPool, id, 'handover', 'live'))).toBe('LC006')
    expect(await stateOf(id)).toBe('handover')
    await signed(id)
    await call(db.platformPool, id, 'handover', 'live', platformUser, null, new Date('2026-06-01T20:00:00Z'))
    const { rows } = await db.pool.query('SELECT billing_starts_on::text AS d FROM schools WHERE id = $1', [id])
    expect(rows[0].d).toBe('2026-06-02')
  })

  it('a training sandbox never moves towards go-live (LC005)', async () => {
    const parent = await school('lc-parent', 'live')
    const id = await school('lc-sandbox', 'uat')
    await db.pool.query(
      'UPDATE schools SET is_training = true, training_of = $2, plan = NULL, monthly_price_paise = NULL WHERE id = $1',
      [id, parent],
    )
    expect(pgCode(await call(db.platformPool, id, 'uat', 'handover'))).toBe('LC005')
    expect(await call(db.platformPool, id, 'uat', 'setup')).not.toBeInstanceOf(Error)
  })

  it('stamps the change and the go-live date from the caller’s clock (IST date)', async () => {
    const id = await school('lc-clock', 'handover')
    await signed(id)
    // 20:00 UTC on 1 June is 01:30 IST on 2 June.
    await call(db.platformPool, id, 'handover', 'live', platformUser, null, new Date('2026-06-01T20:00:00Z'))
    const { rows } = await db.pool.query(
      'SELECT go_live_on::text AS d, lifecycle_changed_at AS at FROM schools WHERE id = $1',
      [id],
    )
    expect(rows[0]).toEqual({ d: '2026-06-02', at: new Date('2026-06-01T20:00:00Z') })
  })

  it('sets the go-live date the first time a school goes live, and keeps it on resume', async () => {
    const id = await school('lc-golive', 'handover')
    await signed(id)
    await call(db.platformPool, id, 'handover', 'live')
    const first = (await db.pool.query('SELECT go_live_on::text AS d FROM schools WHERE id = $1', [id])).rows[0].d
    expect(first).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    await db.pool.query(`UPDATE schools SET go_live_on = '2026-06-01' WHERE id = $1`, [id])
    await call(db.platformPool, id, 'live', 'suspended', platformUser, 'Unpaid')
    await call(db.platformPool, id, 'suspended', 'live')
    const after = (await db.pool.query('SELECT go_live_on::text AS d FROM schools WHERE id = $1', [id])).rows[0].d
    expect(after).toBe('2026-06-01')
  })

  it('resuming a school that has no go-live date (seeded live, such as the demo school) never invents one', async () => {
    const id = await school('lc-resume', 'live')
    await call(db.platformPool, id, 'live', 'suspended', platformUser, 'Unpaid')
    await call(db.platformPool, id, 'suspended', 'live')
    const { rows } = await db.pool.query('SELECT lifecycle_state, go_live_on FROM schools WHERE id = $1', [id])
    expect(rows[0]).toEqual({ lifecycle_state: 'live', go_live_on: null })
  })

  it('only platform_app may call it; app_user and PUBLIC may not, and platform_app can no longer set the state directly', async () => {
    const id = await school('lc-roles', 'draft')
    expect(pgCode(await call(db.appPool, id, 'draft', 'setup'))).toBe('42501')
    const { rows } = await db.pool.query(
      `SELECT has_function_privilege('app_user', p.oid, 'EXECUTE') AS app,
              has_function_privilege('platform_app', p.oid, 'EXECUTE') AS platform,
              has_function_privilege('public', p.oid, 'EXECUTE') AS anyone
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname = 'transition_school'`,
      [db.schema],
    )
    expect(rows).toEqual([{ app: false, platform: true, anyone: false }])
    const platform = createPlatformDatabase(db.platformPool)
    const direct = await withPlatform(platform, (tx) =>
      tx.execute(sql`UPDATE schools SET lifecycle_state = 'live' WHERE id = ${id}`),
    ).catch((e: unknown) => e)
    expect(pgCode(direct)).toBe('42501')
    expect(await stateOf(id)).toBe('draft')
  })

  it('serialises concurrent transitions on the school row: the second sees the first one’s state', async () => {
    const id = await school('lc-race', 'live')
    const first = new pg.Client({
      connectionString: TEST_PLATFORM_DATABASE_URL,
      options: `-c search_path=${db.schema}`,
    })
    const second = new pg.Client({
      connectionString: TEST_PLATFORM_DATABASE_URL,
      options: `-c search_path=${db.schema}`,
      application_name: 'lc-race-second',
    })
    await first.connect()
    await second.connect()
    try {
      await first.query('BEGIN')
      expect(await call(first as unknown as pg.Pool, id, 'live', 'suspended', platformUser, 'One')).not.toBeInstanceOf(
        Error,
      )
      const racing = call(second as unknown as pg.Pool, id, 'live', 'suspended', platformUser, 'Two')
      // Wait until the second call is really blocked on the row lock, then let the first commit.
      for (;;) {
        const { rows } = await db.pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE application_name = 'lc-race-second' AND wait_event_type = 'Lock'`,
        )
        if (rows.length) break
        await new Promise((resolve) => setImmediate(resolve))
      }
      await first.query('COMMIT')
      expect(pgCode(await racing)).toBe('LC001')
      expect((await transitionsOf(id)).map((r) => r.reason)).toEqual(['One'])
    } finally {
      await first.end()
      await second.end()
    }
  })
})

describe('suspended schools are read-only in the database too', { timeout: 30_000 }, () => {
  it('app_user can read but not insert, update or delete; audit entries still go in; resuming restores writes', async () => {
    const id = await school('lc-readonly', 'live')
    await call(db.platformPool, id, 'live', 'suspended', platformUser, 'Unpaid')
    const app = createDatabase(db.appPool)
    const run = (statement: ReturnType<typeof sql>) =>
      withSchool(app, id, ({ tx }) => tx.execute(statement)).catch((e: unknown) => e)
    const count = await withSchool(app, id, ({ tx }) => tx.execute(sql`SELECT count(*)::int AS n FROM students`))
    expect(count.rows[0]!.n).toBe(2)
    expect(pgCode(await run(sql`UPDATE students SET house = 'Red'`))).toBe('42501')
    expect(pgCode(await run(sql`UPDATE schools SET city = 'Hassan'`))).toBe('42501')
    expect(pgCode(await run(sql`INSERT INTO classes (id, school_id, name) VALUES (${uuidv7()}, ${id}, 'New')`))).toBe(
      '42501',
    )
    const deleted = await run(sql`DELETE FROM student_guardians`)
    expect((deleted as { rowCount: number }).rowCount).toBe(0)
    await run(
      sql`INSERT INTO audit_log (id, school_id, actor_type, action, entity_type) VALUES (${uuidv7()}, ${id}, 'system', 'auth.sign_in', 'user')`,
    )
    expect(
      (
        await db.pool.query(
          `SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = 'auth.sign_in'`,
          [id],
        )
      ).rows[0].n,
    ).toBe(1)

    await call(db.platformPool, id, 'suspended', 'live')
    const updated = await run(sql`UPDATE students SET house = 'Red'`)
    expect((updated as { rowCount: number }).rowCount).toBe(2)
  })

  it('every school table app_user may write has the read-only policy for each write it may do', async () => {
    const { rows } = await db.pool.query<{ problem: string }>(
      `SELECT c.relname || ' ' || w.command AS problem
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE', 'DELETE']) AS w(command)
        WHERE n.nspname = $1 AND c.relkind = 'r' AND c.relrowsecurity
          -- message_log (0011) is a log like audit_log: a suspended school's sign-in codes are still recorded.
          -- support_grants and support_sessions (0031): a suspended school can still end or decline a support access,
          -- and a support view can still be entered and left there (granting is refused by the API: suspended.test.ts).
          AND c.relname NOT IN ('audit_log', 'platform_audit', 'message_log', 'support_grants', 'support_sessions')
          -- Column-level grants count too (0005 grants UPDATE (allowed) only on the permission tables).
          AND (has_table_privilege('app_user', c.oid, w.command)
               OR (w.command <> 'DELETE' AND has_any_column_privilege('app_user', c.oid, w.command)))
          AND NOT EXISTS (
            SELECT 1 FROM pg_policies p
             WHERE p.schemaname = n.nspname AND p.tablename = c.relname AND p.permissive = 'RESTRICTIVE'
               AND p.cmd = w.command AND 'app_user' = ANY (p.roles)
               AND coalesce(p.with_check, p.qual) LIKE '%app_school_writable()%')
        ORDER BY 1`,
      [db.schema],
    )
    expect(rows).toEqual([])
  })
})

describe('v1.1 modules and the demo school', { timeout: 30_000 }, () => {
  it('a real school can never store a v1.1 module as on; the demo school can', async () => {
    const real = await school('lc-real', 'live')
    const demo = await school('lc-demo', 'live')
    await db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [demo])
    const app = createDatabase(db.appPool)
    // Admissions left v1.1 in Phase 4 (migration 0043): a real school may store it on (it is off by default).
    for (const key of ['ops', 'ai']) {
      const error = await withSchool(app, real, ({ tx }) =>
        tx.execute(
          sql`UPDATE schools SET settings = jsonb_build_object('modules', jsonb_build_object(${key}::text, true))`,
        ),
      ).catch((e: unknown) => e)
      expect(pgCode(error), key).toBe('23514')
    }
    await withSchool(app, real, ({ tx }) =>
      tx.execute(sql`UPDATE schools SET settings = '{"modules": {"ops": false, "fin": false}}'`),
    )
    await withSchool(app, real, ({ tx }) => tx.execute(sql`UPDATE schools SET settings = '{"modules": {"adm": true}}'`))
    await withSchool(app, demo, ({ tx }) => tx.execute(sql`UPDATE schools SET settings = '{"modules": {"adm": true}}'`))
  })

  it('there is at most one demo school, and neither app role can change the flag', async () => {
    const other = await school('lc-demo-2', 'live')
    await expect(db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [other])).rejects.toMatchObject({
      code: '23505',
    })
    const platform = createPlatformDatabase(db.platformPool)
    const error = await withPlatform(platform, (tx) =>
      tx.execute(sql`UPDATE schools SET is_demo = false WHERE id = ${schools['lc-demo']!}`),
    ).catch((e: unknown) => e)
    expect(pgCode(error)).toBe('42501')
  })
})

describe('re-seeding a school', { timeout: 30_000 }, () => {
  it('keeps its lifecycle state, demo flag, plan and price; fills a missing plan', async () => {
    const app = createDatabase(db.appPool)
    const platform = createPlatformDatabase(db.platformPool)
    const data = syntheticSchool({ key: 'lc-reseed', name: 'Reseed', students: 1, lifecycleState: 'draft' })
    const seeded = { ...data, school: { ...data.school, plan: 'monthly' as const, monthlyPricePaise: 1_000_000 } }
    const { schoolId } = await loadSchool(app, platform, seeded)
    await db.pool.query(
      `UPDATE schools SET plan = 'annual', monthly_price_paise = 900000, lifecycle_state = 'setup' WHERE id = $1`,
      [schoolId],
    )
    await loadSchool(app, platform, seeded)
    const { rows } = await db.pool.query(
      'SELECT plan, monthly_price_paise, lifecycle_state, is_demo FROM schools WHERE id = $1',
      [schoolId],
    )
    expect(rows[0]).toEqual({ plan: 'annual', monthly_price_paise: 900000, lifecycle_state: 'setup', is_demo: false })
    await db.pool.query('UPDATE schools SET plan = NULL, monthly_price_paise = NULL WHERE id = $1', [schoolId])
    await loadSchool(app, platform, seeded)
    const { rows: filled } = await db.pool.query('SELECT plan, monthly_price_paise FROM schools WHERE id = $1', [
      schoolId,
    ])
    expect(filled[0]).toEqual({ plan: 'monthly', monthly_price_paise: 1000000 })
  })
})

describe('school_activity (SECURITY DEFINER, platform_app only)', { timeout: 30_000 }, () => {
  it('gives per-school counts of people with a session seen since a time, and the last time; nothing else', async () => {
    const id = await school('lc-activity', 'live')
    const user = uuidv7()
    await db.pool.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Asha', 'asha@lc.test')`, [user])
    const session = (seen: string) =>
      db.pool.query(
        `INSERT INTO sessions (id, token_hash, user_id, school_id, method, active_role, state, device, idle_seconds,
                               created_at, last_seen_at, idle_expires_at, expires_at)
         VALUES ($1::uuid, decode(md5($1::text) || md5($1::text), 'hex'), $2, $3, 'password', 'admin', 'active', 'desktop', 60,
                 $4, $4, $4::timestamptz + interval '1 hour', $4::timestamptz + interval '1 hour')`,
        [uuidv7(), user, id, seen],
      )
    await session('2026-09-30T10:00:00Z')
    await session('2026-10-01T10:00:00Z')
    const { rows } = await db.platformPool.query(
      `SELECT school_id::text, active_users::int, last_activity FROM school_activity($1, $2)`,
      ['2026-09-25T00:00:00Z', id],
    )
    expect(rows).toEqual([{ school_id: id, active_users: 1, last_activity: new Date('2026-10-01T10:00:00Z') }])
    expect(pgCode(await db.appPool.query('SELECT * FROM school_activity(now())').catch((e: unknown) => e))).toBe(
      '42501',
    )
  })
})

describe('platform_audit', { timeout: 30_000 }, () => {
  it('app_user can still add school-realm entries, but never about a school', async () => {
    const id = await school('lc-audit', 'live')
    const app = createDatabase(db.appPool)
    await app.execute(
      sql`INSERT INTO platform_audit (id, realm, actor_type, action, entity_type) VALUES (${uuidv7()}, 'school', 'system', 'auth.sign_in_failed', 'user')`,
    )
    const error = await app
      .execute(
        sql`INSERT INTO platform_audit (id, realm, actor_type, action, entity_type, school_id) VALUES (${uuidv7()}, 'school', 'system', 'auth.sign_in_failed', 'user', ${id})`,
      )
      .catch((e: unknown) => e)
    expect(pgCode(error)).toBe('42501')
  })
})
