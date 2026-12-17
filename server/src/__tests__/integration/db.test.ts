// Migrations and the transaction helper against the Docker test database.
import { randomInt } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, withTransaction } from '../../db/pool'
import { readMigrationFiles } from '../../db/migration-files'
import { appliedMigrations, migrate, parseMigrations } from '../../db/migrator'
import { sql } from 'drizzle-orm'
import { defaultRows } from '../../permissions/defaults'
import { createTestSchema, TEST_DATABASE_URL, type TestDatabase } from './test-db'

const tick = () => new Promise((resolve) => setImmediate(resolve))

/** Is a backend (matched by its query or application_name) waiting on an advisory lock right now? */
async function waitingOnAdvisoryLock(pattern: string, by: 'query' | 'application_name'): Promise<boolean> {
  const { rows } = await db.pool.query(
    `SELECT 1 FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND wait_event = 'advisory' AND ${by} LIKE $1 AND pid <> pg_backend_pid()`,
    [pattern],
  )
  return rows.length > 0
}

let db: TestDatabase
beforeAll(async () => {
  db = await createTestSchema({ migrated: false })
})
afterAll(async () => {
  await db?.drop()
}, 30_000)

// Running every migration takes about a second on an idle machine, several when the other test files migrate their
// own schemas at the same time. A budget for a busy run, not a retry.
describe('migrate', { timeout: 30_000 }, () => {
  const migrations = parseMigrations(readMigrationFiles())

  it('applies every migration once, records it, and is a no-op the second time', async () => {
    const messages: string[] = []
    const first = await migrate(db.pool, migrations, (m) => messages.push(m))
    expect(first.applied).toEqual(migrations.map((m) => m.name))
    expect(messages).toContain('applied 0001_infrastructure')

    const second = await migrate(db.pool, migrations, () => {})
    expect(second.applied).toEqual([])

    const applied = await appliedMigrations(db.pool)
    expect(applied).toEqual(migrations.map(({ name, checksum }) => ({ name, checksum })))
  })

  it('created the tables in the target schema only', async () => {
    const { rows } = await db.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
      [db.schema],
    )
    expect(rows.map((r) => r.table_name)).toEqual([
      'academic_years',
      'admission_lead_notes',
      'admission_leads',
      'admission_visits',
      'app_refresh_tokens',
      'attendance_corrections',
      'attendance_marks',
      'attendance_registers',
      'audit_log',
      'auth_lockouts',
      'bank_deposits',
      'bell_periods',
      'billing_credit_note_lines',
      'billing_credit_notes',
      'billing_invoice_drafts',
      'billing_invoice_lines',
      'billing_invoices',
      'billing_notices',
      'billing_number_series',
      'billing_payment_reversals',
      'billing_payments',
      'billing_settings',
      'calendar_events',
      'circular_recipients',
      'circulars',
      'classes',
      'concession_decisions',
      'concession_requests',
      'concession_rules',
      'consent_events',
      'data_requests',
      'day_closings',
      'enrolments',
      'exam_papers',
      'exams',
      'fee_account_notes',
      'fee_accounts',
      'fee_heads',
      'fee_payments',
      'fee_receipt_cancellations',
      'fee_receipts',
      'fee_refund_decisions',
      'fee_refunds',
      'fee_reminder_runs',
      'fee_reminders',
      'fee_structures',
      'field_permissions',
      'gateway_accounts',
      'gateway_events',
      'gateway_mismatch_resolutions',
      'gateway_mismatches',
      'gateway_orders',
      'gateway_payments',
      'gateway_reconciliation_runs',
      'gateway_settlements',
      'guardians',
      'handover_checklist',
      'holidays',
      'homework',
      'homework_done',
      'homework_reads',
      'hostel_allotments',
      'hostel_beds',
      'hostel_buildings',
      'hostel_fee_categories',
      'hostel_floors',
      'hostel_rollcall_corrections',
      'hostel_rollcall_marks',
      'hostel_rollcall_submissions',
      'hostel_rollcalls',
      'hostel_rooms',
      'hostel_wardens',
      'idempotency_keys',
      'import_batches',
      'import_records',
      'import_rows',
      'instalments',
      'late_fee_rules',
      'leave_balance_entries',
      'leave_types',
      'ledger_entries',
      'mark_moderations',
      'marks',
      'message_log',
      'message_templates',
      'message_threads',
      'messaging_spend_holds',
      'notifications',
      'number_series',
      'one_time_heads',
      'otp_challenges',
      'parent_queries',
      'past_marks',
      'payroll_adjustments',
      'payroll_runs',
      'payslip_lines',
      'payslip_statutory',
      'payslips',
      'platform_audit',
      'platform_costs',
      'platform_enrolments',
      'platform_message_templates',
      'platform_notice_schools',
      'platform_notice_updates',
      'platform_notices',
      'platform_sessions',
      'platform_statutory_rules',
      'platform_users',
      'privacy_exports',
      'privacy_settings',
      'ptm_bookings',
      'ptm_setups',
      'push_devices',
      'push_subscriptions',
      'query_messages',
      'rate_limit_counters',
      'report_card_notes',
      'report_cards',
      'retention_rules',
      'retention_runs',
      'role_permissions',
      'rollover_decisions',
      'rollover_fee_carries',
      'rollover_runs',
      'route_fees',
      'salary_template_versions',
      'salary_templates',
      'schema_migrations',
      'school_offboardings',
      'school_setup_steps',
      'school_statutory_settings',
      'schools',
      'section_headcounts',
      'sections',
      'sessions',
      'sim_gateway_payments',
      'staff',
      'staff_attendance',
      'staff_bank_accounts',
      'staff_claims',
      'staff_documents',
      'staff_invites',
      'staff_leave_days',
      'staff_leave_requests',
      'staff_loans',
      'staff_salary_structures',
      'staff_statutory_ids',
      'staff_tds_entries',
      'statutory_rules',
      'student_certificates',
      'student_documents',
      'student_guardians',
      'student_health',
      'student_leave_requests',
      'student_lifecycle_events',
      'student_notes',
      'student_routes',
      'students',
      'subject_teachers',
      'subjects',
      'substitutions',
      'support_grants',
      'support_sessions',
      'support_ticket_messages',
      'support_tickets',
      'syllabus_chapters',
      'syllabus_plans',
      'thread_messages',
      'timetable_settings',
      'timetable_slots',
      'usage_daily',
      'usage_months',
      'user_credentials',
      'user_roles',
      'users',
    ])
  })

  it('refuses to run when an applied migration was edited', async () => {
    const edited = migrations.map((m, i) => (i === 0 ? { ...m, checksum: 'edited' } : m))
    await expect(migrate(db.pool, edited, () => {})).rejects.toThrow(/edited afterwards: 0001_infrastructure/)
  })

  it('rolls back a failing migration completely and records nothing', async () => {
    const broken = [
      ...migrations,
      ...parseMigrations([
        { filename: '9998_half.sql', sql: 'CREATE TABLE half_done (id int); SELECT * FROM no_such_table;' },
      ]),
    ]
    await expect(migrate(db.pool, broken, () => {})).rejects.toThrow(/9998_half failed and was rolled back/)
    const { rows } = await db.pool.query(`SELECT to_regclass('half_done') AS t`)
    expect(rows[0].t).toBeNull()
    expect((await appliedMigrations(db.pool)).map((m) => m.name)).not.toContain('9998_half')
  })

  it('serialises concurrent runs with an advisory lock', async () => {
    const extra = [
      ...migrations,
      ...parseMigrations([{ filename: '9999_counter.sql', sql: 'CREATE TABLE concurrent_once (id int);' }]),
    ]
    const results = await Promise.all([migrate(db.pool, extra, () => {}), migrate(db.pool, extra, () => {})])
    expect(results.map((r) => r.applied.length).sort()).toEqual([0, 1])
  })

  it('locks per schema: a run on another schema does not wait for this one', async () => {
    // Every test file migrates its own schema; a database-wide lock queued them all behind each other, and under
    // load a test waiting its turn ran past Vitest's 5 s timeout (the flaky failure this pins). No timing here: the
    // second run either finishes or is seen waiting on an advisory lock, whichever happens first.
    const gate = randomInt(1, 2 ** 31 - 1) // unique, so parallel test runs never share it
    const probe = `school-os-lock-probe-${gate}`
    const blocked = await createTestSchema({ migrated: false })
    const other = await createTestSchema({ migrated: false })
    const otherPool = new pg.Pool({
      connectionString: TEST_DATABASE_URL,
      max: 1,
      application_name: probe,
      options: `-c search_path=${other.schema}`,
    })
    const holder = await db.pool.connect()
    try {
      // A migration on `blocked` that holds its migration lock until the gate opens.
      await holder.query('SELECT pg_advisory_lock($1)', [gate])
      // It waits on the gate for as long as the other schema's full migration takes, so it opts out of the 5 s
      // lock_timeout the migrator gives each migration: under load that migration alone can run past 5 s, and the
      // gate then failed with "canceling statement due to lock timeout" instead of opening.
      const slow = parseMigrations([
        { filename: '0001_waits.sql', sql: `SET LOCAL lock_timeout = 0; SELECT pg_advisory_xact_lock(${gate});` },
      ])
      const stuck = migrate(blocked.pool, slow, () => {})
      stuck.catch(() => {}) // a failure surfaces from Promise.all below, not as an unhandled rejection meanwhile
      // Wait (by observation, not time) until it is parked on the gate, i.e. holds the migration lock.
      while (!(await waitingOnAdvisoryLock(`%pg_advisory_xact_lock(${gate})%`, 'query'))) await tick()

      let settled = false
      const run = migrate(otherPool, migrations, () => {}).finally(() => (settled = true))
      let outcome = 'finished'
      while (!settled) {
        if (await waitingOnAdvisoryLock(probe, 'application_name')) {
          outcome = 'waited for the other schema'
          break
        }
        await tick()
      }
      await holder.query('SELECT pg_advisory_unlock($1)', [gate])
      await Promise.all([stuck, run])
      expect(outcome).toBe('finished')
    } finally {
      await holder.query('SELECT pg_advisory_unlock_all()')
      holder.release()
      await otherPool.end()
      await blocked.drop()
      await other.drop()
    }
  }, 60_000)
})

describe('0003_idempotency_scope on a database with existing keys', () => {
  it('clears stored anonymous bodies and drops malformed scopes before adding its checks', async () => {
    const fresh = await createTestSchema({ migrated: false })
    try {
      const all = parseMigrations(readMigrationFiles())
      await migrate(
        fresh.pool,
        all.filter((m) => m.name < '0003'),
        () => {},
      )
      const insert = (scope: string, body: string) =>
        fresh.pool.query(
          `INSERT INTO idempotency_keys (scope, key, method, path, request_hash, status, claim_id, response_status,
             response_body, created_at, expires_at)
           VALUES ($1, gen_random_uuid(), 'POST', '/x', 'h', 'completed', gen_random_uuid(), 201, $2, now(), now())`,
          [scope, body],
        )
      await insert('ip:abc', '{"secret":1}')
      await insert('user:u1', '{"ok":1}')
      await insert('weird', '{"x":1}')
      const result = await migrate(
        fresh.pool,
        all.filter((m) => m.name < '0004'),
        () => {},
      )
      expect(result.applied).toEqual(['0003_idempotency_scope'])
      const { rows } = await fresh.pool.query('SELECT scope, response_body FROM idempotency_keys ORDER BY scope')
      expect(rows).toEqual([
        { scope: 'ip:abc', response_body: null },
        { scope: 'user:u1', response_body: '{"ok":1}' },
      ])

      // 0004 puts the school in signed-in scopes: a 'user:' key without one (none exist before sign-in) is dropped,
      // anonymous keys stay, and from then on a school_id must match the scope.
      const next = await migrate(
        fresh.pool,
        all.filter((m) => m.name < '0005'),
        () => {},
      )
      expect(next.applied).toEqual(['0004_auth'])
      const after = await fresh.pool.query('SELECT scope FROM idempotency_keys ORDER BY scope')
      expect(after.rows).toEqual([{ scope: 'ip:abc' }])
      const school = '0192f3a4-5b6c-7d8e-9f01-23456789abcd'
      await fresh.pool.query(`INSERT INTO schools (id, name, subdomain) VALUES ($1, 'S', 's-one')`, [school])
      const keyed = (scope: string, schoolId: string | null) =>
        fresh.pool
          .query(
            `INSERT INTO idempotency_keys (scope, key, method, path, request_hash, status, claim_id, school_id,
               created_at, expires_at)
             VALUES ($1, gen_random_uuid(), 'POST', '/x', 'h', 'in_progress', gen_random_uuid(), $2, now(), now())`,
            [scope, schoolId],
          )
          .then(
            () => 'ok',
            (e: { code?: string }) => e.code,
          )
      expect(await keyed(`user:u1@${school}`, school)).toBe('ok')
      expect(await keyed(`platform:p1`, null)).toBe('ok')
      expect(await keyed(`user:u1@${school}`.replace(school, '00000000-0000-0000-0000-000000000000'), school)).toBe(
        '23514',
      )
      expect(await keyed('ip:abc2', school)).toBe('23514')
      expect(await keyed('other:x', null)).toBe('23514')
    } finally {
      await fresh.drop()
    }
  }, 30_000)
})

describe('withTransaction', () => {
  it('commits on success and rolls back on error', async () => {
    const orm = createDatabase(db.pool)
    await db.pool.query('CREATE TABLE tx_probe (id int)')

    await withTransaction(orm, async (tx) => {
      await tx.execute(sql`INSERT INTO tx_probe VALUES (1)`)
    })
    await expect(
      withTransaction(orm, async (tx) => {
        await tx.execute(sql`INSERT INTO tx_probe VALUES (2)`)
        throw new Error('changed my mind')
      }),
    ).rejects.toThrow('changed my mind')

    const { rows } = await db.pool.query('SELECT id FROM tx_probe ORDER BY id')
    expect(rows).toEqual([{ id: 1 }])
  })
})

describe('0005_permissions on a database with schools', () => {
  it('gives every existing school the default table, exactly as shared/permissions.ts has it', async () => {
    const fresh = await createTestSchema({ migrated: false })
    try {
      const all = parseMigrations(readMigrationFiles())
      await migrate(
        fresh.pool,
        all.filter((m) => m.name < '0005'),
        () => {},
      )
      const school = '0192f3a4-5b6c-7d8e-9f01-23456789abce'
      await fresh.pool.query(`INSERT INTO schools (id, name, subdomain) VALUES ($1, 'Old', 'old-school')`, [school])
      await migrate(fresh.pool, all, () => {})
      const { rows: roles } = await fresh.pool.query(
        `SELECT role, module, level, allowed FROM role_permissions WHERE school_id = $1`,
        [school],
      )
      const { rows: fields } = await fresh.pool.query(
        `SELECT field, role, allowed FROM field_permissions WHERE school_id = $1`,
        [school],
      )
      const expected = defaultRows(school)
      const key = (r: Record<string, unknown>) => JSON.stringify(Object.entries(r).sort())
      const strip = <T extends { schoolId: string }>({ schoolId: _, ...rest }: T) => rest
      expect(roles.map(key).sort()).toEqual(expected.roles.map(strip).map(key).sort())
      expect(fields.map(key).sort()).toEqual(expected.fields.map(strip).map(key).sort())
    } finally {
      await fresh.drop()
    }
  }, 60_000)
})
