// THE LEAK SUITE. Two synthetic schools are loaded through the real seed path (withPlatform, then withSchool as
// app_user). As school A, the suite tries to read and write school B's rows in every table that has a school_id
// column, found from information_schema, so tables added later are covered automatically.
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from '../../../db/pool'
import { createPlatformDatabase, withPlatform, withSchool } from '../../../db/school-scope'
import { loadSchool } from '../../../db/seed/load'
import { syntheticSchool } from '../../../db/seed/synthetic'
import { loadAttendanceFixture } from './attendance-fixture'
import { loadAuthFixture } from './auth-fixture'
import { loadCircularsFixture } from './circulars-fixture'
import { loadThreadsFixture } from './threads-fixture'
import { loadFeesFixture } from './fees-fixture'
import { loadPaymentsFixture } from './payments-fixture'
import { loadImportFixture } from './import-fixture'
import { loadLearningFixture } from './learning-fixture'
import { loadExamsFixture } from './exams-fixture'
import { loadHrFixture } from './hr-fixture'
import { loadPayrollFixture } from './payroll-fixture'
import { loadPrivacyFixture } from './privacy-fixture'
import { loadOnboardingFixture } from './onboarding-fixture'
import { loadMessagingFixture } from './messaging-fixture'
import { loadNotificationsFixture } from './notifications-fixture'
import { loadTimetableFixture } from './timetable-fixture'
import { createTestSchema, TEST_APP_DATABASE_URL, type TestDatabase } from '../test-db'
import {
  crossSchoolLeaks,
  jobCodeTableWrites,
  noSchoolLeaks,
  pgCode,
  policyGaps,
  NOT_SCHOOL_TABLES,
  rlsBypasses,
  schoolTables,
  type LeakContext,
} from './leak-checks'

// Every school table this build creates. The suite discovers tables by itself; this list only makes sure discovery
// works (a broken query that found nothing would otherwise pass everything).
const KNOWN_SCHOOL_TABLES = [
  'academic_years',
  'attendance_corrections',
  'attendance_marks',
  'attendance_registers',
  'audit_log',
  'bell_periods',
  'calendar_events',
  'circular_recipients',
  'circulars',
  'classes',
  'bank_deposits',
  'concession_rules',
  'day_closings',
  'enrolments',
  'exam_papers',
  'exams',
  'fee_accounts',
  'fee_heads',
  'fee_payments',
  'fee_receipt_cancellations',
  'fee_receipts',
  'fee_structures',
  'field_permissions',
  'guardians',
  'handover_checklist',
  'holidays',
  'homework',
  'homework_done',
  'homework_reads',
  'import_batches',
  'import_records',
  'import_rows',
  'instalments',
  'ledger_entries',
  'marks',
  'message_log',
  'message_templates',
  'notifications',
  'number_series',
  'one_time_heads',
  'past_marks',
  'push_subscriptions',
  'role_permissions',
  'route_fees',
  'school_setup_steps',
  'section_headcounts',
  'sections',
  'staff',
  'staff_attendance',
  'staff_documents',
  'staff_invites',
  'student_documents',
  'student_guardians',
  'student_health',
  'student_leave_requests',
  'student_notes',
  'student_routes',
  'students',
  'subject_teachers',
  'subjects',
  'substitutions',
  'syllabus_chapters',
  'syllabus_plans',
  'timetable_settings',
  'timetable_slots',
  'user_roles',
  'messaging_spend_holds',
  // Prompt 23: messages, queries and PTM booking.
  'message_threads',
  'thread_messages',
  'parent_queries',
  'query_messages',
  'ptm_setups',
  'ptm_bookings',
  // Prompt 18: concessions, late fees and refunds.
  'concession_requests',
  'concession_decisions',
  'late_fee_rules',
  'fee_refunds',
  'fee_refund_decisions',
  // Prompt 26: the moderation trail, report-card notes and the frozen report cards.
  'mark_moderations',
  'report_card_notes',
  'report_cards',
  // Prompt 20: fee reminders.
  'fee_reminder_runs',
  'fee_reminders',
  // Prompt 19: online payment through the school's gateway.
  'gateway_accounts',
  'gateway_events',
  'gateway_mismatch_resolutions',
  'gateway_mismatches',
  'gateway_orders',
  'gateway_payments',
  'gateway_reconciliation_runs',
  'gateway_settlements',
  'sim_gateway_payments',
  // Prompt 28: staff leave and claims.
  'leave_types',
  'staff_leave_requests',
  'staff_leave_days',
  'leave_balance_entries',
  'staff_claims',
  // Prompt 29: payroll.
  'salary_templates',
  'salary_template_versions',
  'staff_salary_structures',
  'staff_bank_accounts',
  'staff_loans',
  'payroll_adjustments',
  'payroll_runs',
  'payslips',
  'payslip_lines',
  // Prompt 35: privacy.
  'consent_events',
  'privacy_settings',
  'privacy_exports',
  'data_requests',
  'retention_rules',
  'retention_runs',
]

let db: TestDatabase
let ctx: LeakContext

beforeAll(async () => {
  db = await createTestSchema()
  const app = createDatabase(db.appPool)
  const platform = createPlatformDatabase(db.platformPool)
  const a = await loadSchool(app, platform, syntheticSchool({ key: 'leak-a', name: 'Leak School A', students: 6 }))
  const b = await loadSchool(app, platform, syntheticSchool({ key: 'leak-b', name: 'Leak School B', students: 6 }))
  const authA = await loadAuthFixture(app, a.schoolId, 'leak-a')
  const authB = await loadAuthFixture(app, b.schoolId, 'leak-b')
  await loadImportFixture(app, a.schoolId, authA.userId)
  await loadImportFixture(app, b.schoolId, authB.userId)
  await loadAttendanceFixture(app, a.schoolId, authA.userId)
  await loadAttendanceFixture(app, b.schoolId, authB.userId)
  await loadOnboardingFixture(db.pool, a.schoolId)
  await loadOnboardingFixture(db.pool, b.schoolId)
  await loadNotificationsFixture(db.pool, a.schoolId, authA.userId)
  await loadNotificationsFixture(db.pool, b.schoolId, authB.userId)
  await loadTimetableFixture(app, a.schoolId)
  await loadTimetableFixture(app, b.schoolId)
  await loadFeesFixture(app, a.schoolId)
  await loadFeesFixture(app, b.schoolId)
  await loadPaymentsFixture(app, a.schoolId)
  await loadPaymentsFixture(app, b.schoolId)
  await loadMessagingFixture(db.pool, a.schoolId)
  await loadMessagingFixture(db.pool, b.schoolId)
  await loadCircularsFixture(db.pool, a.schoolId)
  await loadCircularsFixture(db.pool, b.schoolId)
  await loadLearningFixture(db.pool, a.schoolId)
  await loadLearningFixture(db.pool, b.schoolId)
  await loadExamsFixture(db.pool, a.schoolId)
  await loadExamsFixture(db.pool, b.schoolId)
  await loadThreadsFixture(db.pool, a.schoolId)
  await loadThreadsFixture(db.pool, b.schoolId)
  await loadHrFixture(db.pool, a.schoolId)
  await loadHrFixture(db.pool, b.schoolId)
  await loadPayrollFixture(db.pool, a.schoolId)
  await loadPayrollFixture(db.pool, b.schoolId)
  await loadPrivacyFixture(db.pool, a.schoolId)
  await loadPrivacyFixture(db.pool, b.schoolId)
  ctx = { admin: db.pool, app: db.appPool, schema: db.schema, schoolA: a.schoolId, schoolB: b.schoolId }
}, 60_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

// Each check makes a few hundred database round trips (every table, every command, in savepoints): about 0.3 s on an
// idle machine, but several times that when other test files (or another suite) load the same database. A budget
// for a busy CI runner, not a retry.
describe('the leak suite', { timeout: 30_000 }, () => {
  it('discovers every school table from information_schema', async () => {
    const tables = await schoolTables(db.pool, db.schema)
    console.info(`leak suite: ${tables.length} school tables: ${tables.join(', ')}`)
    expect(tables).toEqual(expect.arrayContaining(KNOWN_SCHOOL_TABLES))
  })

  it('treats only the reviewed tables as having a school_id but no school data', () => {
    expect(Object.keys(NOT_SCHOOL_TABLES)).toEqual([
      'idempotency_keys',
      'sessions',
      'otp_challenges',
      'platform_audit',
      'usage_daily',
      'billing_invoice_drafts',
      'billing_invoices',
      'school_offboardings',
    ])
  })

  it("the platform's usage tables (0028) are out of every school's reach: no grant, no policy, no function", async () => {
    // Rows about both schools, so a SELECT that leaked would have something to show.
    await db.pool.query(
      `INSERT INTO usage_daily (school_id, day, sms_messages, sms_cost_paise, sms_billed_paise, computed_at)
       SELECT id, DATE '2026-10-01', 3, 75, 90, now() FROM schools WHERE id IN ($1, $2)
       ON CONFLICT DO NOTHING`,
      [ctx.schoolA, ctx.schoolB],
    )
    const tables = ['usage_daily', 'platform_costs', 'usage_months']
    const { rows: grants } = await db.pool.query<{ t: string; privilege: string }>(
      `SELECT t, privilege FROM unnest($1::text[]) AS t, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS privilege
        WHERE has_table_privilege('app_user', $2 || '.' || t, privilege)
           OR has_any_column_privilege('app_user', $2 || '.' || t, CASE privilege WHEN 'DELETE' THEN 'SELECT' WHEN 'TRUNCATE' THEN 'SELECT' ELSE privilege END)`,
      [tables, db.schema],
    )
    expect(grants).toEqual([])
    const { rows: policies } = await db.pool.query<{ tablename: string; roles: string[] }>(
      `SELECT tablename, roles::text[] AS roles FROM pg_policies WHERE schemaname = $1 AND tablename = ANY($2::text[])`,
      [db.schema, tables],
    )
    expect(policies.length).toBe(6)
    for (const policy of policies) expect(['{platform_app}', '{migrator}']).toContain(`{${policy.roles.join(',')}}`)
    const { rows: rls } = await db.pool.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = ANY($2::text[]) AND c.relrowsecurity AND c.relforcerowsecurity`,
      [db.schema, tables],
    )
    expect(rls[0].n).toBe(3)
    const { rows: functions } = await db.pool.query<{ name: string }>(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND (p.proname LIKE 'usage%' OR p.proname LIKE 'platform_costs%')
          AND (has_function_privilege('app_user', p.oid, 'EXECUTE') OR p.prosecdef)`,
      [db.schema],
    )
    expect(functions).toEqual([])

    const appDb = createDatabase(db.appPool)
    for (const table of tables) {
      const t = sql.identifier(table)
      for (const statement of [sql`SELECT count(*) FROM ${t}`, sql`DELETE FROM ${t}`]) {
        const inSchool = await withSchool(appDb, ctx.schoolA, ({ tx }) => tx.execute(statement)).catch(
          (e: unknown) => e,
        )
        expect(pgCode(inSchool), table).toBe('42501')
        expect(pgCode(await appDb.execute(statement).catch((e: unknown) => e)), table).toBe('42501')
      }
    }
    // platform_app, the only reader, sees both schools.
    const seen = await withPlatform(createPlatformDatabase(db.platformPool), (tx) =>
      tx.execute(
        sql`SELECT count(DISTINCT school_id)::int AS n FROM usage_daily WHERE school_id IN (${ctx.schoolA}, ${ctx.schoolB})`,
      ),
    )
    expect(seen.rows[0]!.n).toBe(2)
  })

  it("the platform's billing tables (0030) are out of every school's reach: no grant, no policy, no function", async () => {
    const tables = [
      'billing_settings',
      'billing_number_series',
      'billing_invoice_drafts',
      'billing_invoices',
      'billing_invoice_lines',
      'billing_credit_notes',
      'billing_credit_note_lines',
      'billing_payments',
      'billing_payment_reversals',
      'billing_notices',
    ]
    const { rows: grants } = await db.pool.query<{ t: string; privilege: string }>(
      `SELECT t, privilege FROM unnest($1::text[]) AS t, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS privilege
        WHERE has_table_privilege('app_user', $2 || '.' || t, privilege)
           OR has_any_column_privilege('app_user', $2 || '.' || t, CASE privilege WHEN 'DELETE' THEN 'SELECT' WHEN 'TRUNCATE' THEN 'SELECT' ELSE privilege END)`,
      [tables, db.schema],
    )
    expect(grants).toEqual([])
    const { rows: policies } = await db.pool.query<{ tablename: string; roles: string[] }>(
      `SELECT tablename, roles::text[] AS roles FROM pg_policies WHERE schemaname = $1 AND tablename = ANY($2::text[])`,
      [db.schema, tables],
    )
    expect(policies.length).toBe(tables.length * 2)
    for (const policy of policies) expect(['{platform_app}', '{migrator}']).toContain(`{${policy.roles.join(',')}}`)
    const { rows: rls } = await db.pool.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = ANY($2::text[]) AND c.relrowsecurity AND c.relforcerowsecurity`,
      [db.schema, tables],
    )
    expect(rls[0].n).toBe(tables.length)
    // No billing function is SECURITY DEFINER, and app_user can call none of them.
    const { rows: functions } = await db.pool.query<{ name: string }>(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname LIKE 'billing%'
          AND (has_function_privilege('app_user', p.oid, 'EXECUTE') OR p.prosecdef)`,
      [db.schema],
    )
    expect(functions).toEqual([])
    const appDb = createDatabase(db.appPool)
    for (const table of tables) {
      const t = sql.identifier(table)
      for (const statement of [sql`SELECT count(*) FROM ${t}`, sql`DELETE FROM ${t}`]) {
        const inSchool = await withSchool(appDb, ctx.schoolA, ({ tx }) => tx.execute(statement)).catch(
          (e: unknown) => e,
        )
        expect(pgCode(inSchool), table).toBe('42501')
        expect(pgCode(await appDb.execute(statement).catch((e: unknown) => e)), table).toBe('42501')
      }
    }
    // The one billing column on a school table, schools.billing_email, is the platform's: a school can't set it.
    const own = await withSchool(appDb, ctx.schoolA, ({ tx }) =>
      tx.execute(sql`UPDATE schools SET billing_email = 'x@example.invalid' WHERE id = ${ctx.schoolA}`),
    ).catch((e: unknown) => e)
    expect(pgCode(own)).toBe('42501')
  })

  it('every school table has RLS enabled and forced, a school policy per command, and a school_id index', async () => {
    expect(await policyGaps(db.pool, db.schema)).toEqual([])
  })

  it("app_user can't write any jobs-schema table pg-boss's migrate step reads as code", async () => {
    expect(await jobCodeTableWrites(db.pool, db.jobsSchema)).toEqual([])
  })

  it('nothing the app roles can reach bypasses RLS (views, materialized views, SECURITY DEFINER), jobs schema included', async () => {
    expect(await rlsBypasses(db.pool, [db.schema, db.jobsSchema])).toEqual([])
  })

  it('school A cannot select, insert, update or delete school B rows in any table', async () => {
    expect(await crossSchoolLeaks(ctx)).toEqual([])
  })

  it('school B cannot reach school A either', async () => {
    expect(await crossSchoolLeaks({ ...ctx, schoolA: ctx.schoolB, schoolB: ctx.schoolA })).toEqual([])
  })

  it('with no app.school_id in the session, every table shows nothing and rejects every write', async () => {
    // A brand-new pool, so the variable has never been set on these connections.
    const fresh = new pg.Pool({
      connectionString: TEST_APP_DATABASE_URL,
      max: 1,
      options: `-c search_path=${db.schema}`,
    })
    try {
      expect(await noSchoolLeaks({ ...ctx, app: fresh })).toEqual([])
    } finally {
      await fresh.end()
    }
  })

  it.each(['', 'not-a-uuid', "' OR true --", '00000000-0000-0000-0000-000000000000'])(
    'with app.school_id = %j, every table shows nothing and rejects every write',
    async (setting) => {
      expect(await noSchoolLeaks(ctx, setting)).toEqual([])
    },
  )

  it('a pooled connection does not carry a school into the next transaction', async () => {
    const one = new pg.Pool({ connectionString: TEST_APP_DATABASE_URL, max: 1, options: `-c search_path=${db.schema}` })
    try {
      const appDb = createDatabase(one)
      const inside = await withSchool(appDb, ctx.schoolA, async ({ tx }) => {
        const r = await tx.execute(sql`SELECT count(*)::int AS n FROM students`)
        return r.rows[0]!.n
      })
      expect(inside).toBeGreaterThan(0)
      // Same single connection, outside withSchool: the setting ended with the transaction.
      const after = await one.query('SELECT count(*)::int AS n FROM students')
      expect(after.rows[0].n).toBe(0)
      expect(await noSchoolLeaks({ ...ctx, app: one })).toEqual([])
    } finally {
      await one.end()
    }
  })

  describe('schools (the tenant table)', () => {
    it("a school sees and edits only its own row, and can't create schools or change its lifecycle", async () => {
      const appDb = createDatabase(db.appPool)
      await withSchool(appDb, ctx.schoolA, async ({ tx }) => {
        const seen = await tx.execute(sql`SELECT id::text FROM schools`)
        expect(seen.rows.map((r) => r.id)).toEqual([ctx.schoolA])
        const other = await tx.execute(sql`UPDATE schools SET name = 'Hacked' WHERE id = ${ctx.schoolB}`)
        expect(other.rowCount).toBe(0)
        const own = await tx.execute(sql`UPDATE schools SET city = 'Mysuru' WHERE id = ${ctx.schoolA}`)
        expect(own.rowCount).toBe(1)
      })
      for (const statement of [
        sql`UPDATE schools SET lifecycle_state = 'live' WHERE id = ${ctx.schoolA}`,
        sql`UPDATE schools SET subdomain = 'stolen' WHERE id = ${ctx.schoolA}`,
        sql`INSERT INTO schools (id, name, subdomain) VALUES (gen_random_uuid(), 'X', 'x-school')`,
        sql`DELETE FROM schools WHERE id = ${ctx.schoolA}`,
      ]) {
        const error = await withSchool(appDb, ctx.schoolA, ({ tx }) => tx.execute(statement)).catch((e: unknown) => e)
        expect(pgCode(error)).toBe('42501')
      }
      const { rows } = await db.pool.query('SELECT name FROM schools WHERE id = $1', [ctx.schoolB])
      expect(rows[0].name).toBe('Leak School B')
    })
  })

  describe('platform_app', () => {
    it('reads across schools (the only role that can) but cannot write school data', async () => {
      const platform = createPlatformDatabase(db.platformPool)
      const tables = await schoolTables(db.pool, db.schema)
      await withPlatform(platform, async (tx) => {
        for (const table of tables) {
          const r = await tx.execute(
            sql`SELECT count(DISTINCT school_id)::int AS n FROM ${sql.identifier(table)} WHERE school_id IN (${ctx.schoolA}, ${ctx.schoolB})`,
          )
          expect(r.rows[0]!.n, table).toBe(2)
        }
      })
      for (const statement of [
        sql`UPDATE students SET first_name = 'X'`,
        sql`DELETE FROM guardians`,
        sql`INSERT INTO audit_log (id, school_id, actor_type, action, entity_type) VALUES (gen_random_uuid(), ${ctx.schoolA}, 'system', 'x', 'x')`,
      ]) {
        const error = await withPlatform(platform, (tx) => tx.execute(statement)).catch((e: unknown) => e)
        expect(pgCode(error)).toBe('42501')
      }
    })
  })

  describe('before sign-in: the two SECURITY DEFINER lookups', () => {
    const asApp = <T>(fn: (client: pg.PoolClient) => Promise<T>) =>
      db.appPool.connect().then(async (client) => {
        try {
          return await fn(client)
        } finally {
          client.release()
        }
      })

    it('school_by_subdomain answers one exact subdomain with id, name and state only', async () => {
      await asApp(async (client) => {
        const exact = await client.query('SELECT * FROM school_by_subdomain($1)', ['leak-a'])
        expect(exact.rows).toEqual([{ id: ctx.schoolA, name: 'Leak School A', lifecycle_state: 'setup' }])
        for (const probe of ['%', 'leak-%', 'LEAK-A', ' leak-a', "leak-a' OR true --", '']) {
          const r = await client.query('SELECT * FROM school_by_subdomain($1)', [probe])
          expect(r.rows, probe).toEqual([])
        }
        // Without a school, app_user still can't read the schools table itself.
        const direct = await client.query('SELECT count(*)::int AS n FROM schools')
        expect(direct.rows[0].n).toBe(0)
      })
    })

    it('schools_for_phone lists only schools with a guardian holding that exact phone', async () => {
      const { rows: phones } = await db.pool.query<{ phone: string }>(
        'SELECT phone FROM guardians WHERE school_id = $1 ORDER BY phone LIMIT 1',
        [ctx.schoolA],
      )
      const phone = phones[0]!.phone
      await asApp(async (client) => {
        const r = await client.query('SELECT * FROM schools_for_phone($1)', [phone])
        expect(r.rows).toEqual([{ id: ctx.schoolA, name: 'Leak School A', subdomain: 'leak-a' }])
        for (const probe of ['%', phone.slice(0, -1) + '%', '', phone + ' ']) {
          expect((await client.query('SELECT * FROM schools_for_phone($1)', [probe])).rows, probe).toEqual([])
        }
        // Still no guardian rows without a school.
        expect((await client.query('SELECT count(*)::int AS n FROM guardians')).rows[0].n).toBe(0)
      })
    })

    it('platform_app (and PUBLIC) cannot call them', async () => {
      const { rows } = await db.pool.query(
        `SELECT p.proname, has_function_privilege('platform_app', p.oid, 'EXECUTE') AS platform,
                has_function_privilege('app_user', p.oid, 'EXECUTE') AS app
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = $1 AND p.proname IN ('school_by_subdomain', 'schools_for_phone') ORDER BY 1`,
        [db.schema],
      )
      expect(rows).toEqual([
        { proname: 'school_by_subdomain', platform: false, app: true },
        { proname: 'schools_for_phone', platform: false, app: true },
      ])
    })
  })

  describe('late_fee_schools (SECURITY DEFINER, app_user only; Prompt 18)', () => {
    it('answers school ids only, of the schools with an active late-fee rule, and only to app_user', async () => {
      const client = await db.appPool.connect()
      try {
        const r = await client.query('SELECT * FROM late_fee_schools()')
        expect(r.fields.map((f) => f.name)).toEqual(['id'])
        expect(r.rows.map((x: { id: string }) => x.id).sort()).toEqual([ctx.schoolA, ctx.schoolB].sort())
        // Still nothing of a school's own rows without a school.
        expect((await client.query('SELECT count(*)::int AS n FROM late_fee_rules')).rows[0].n).toBe(0)
      } finally {
        client.release()
      }
      const { rows } = await db.pool.query(
        `SELECT has_function_privilege('platform_app', p.oid, 'EXECUTE') AS platform,
                has_function_privilege('app_user', p.oid, 'EXECUTE') AS app
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = $1 AND p.proname = 'late_fee_schools'`,
        [db.schema],
      )
      expect(rows).toEqual([{ platform: false, app: true }])
    })
  })

  describe('gateway_webhook_account and gateway_schools (SECURITY DEFINER, app_user only; Prompt 19)', () => {
    it('a webhook token resolves to its own school and account ids only; anything else to nothing', async () => {
      const { rows: accounts } = await db.pool.query<{ id: string; school_id: string; webhook_token: string }>(
        'SELECT id, school_id, webhook_token FROM gateway_accounts WHERE school_id = ANY($1) ORDER BY school_id',
        [[ctx.schoolA, ctx.schoolB]],
      )
      expect(accounts).toHaveLength(2)
      const client = await db.appPool.connect()
      try {
        for (const account of accounts) {
          const r = await client.query('SELECT * FROM gateway_webhook_account($1, $2)', [
            'simulated',
            account.webhook_token,
          ])
          expect(r.fields.map((f) => f.name)).toEqual(['school_id', 'account_id'])
          expect(r.rows).toEqual([{ school_id: account.school_id, account_id: account.id }])
          // The token under another provider's name, a prefix, a pattern: nothing.
          for (const [provider, token] of [
            ['razorpay', account.webhook_token],
            ['simulated', account.webhook_token.slice(0, -1)],
            ['simulated', '%'],
            ['%', account.webhook_token],
            ['simulated', ''],
          ]) {
            const probe = await client.query('SELECT * FROM gateway_webhook_account($1, $2)', [provider, token])
            expect(probe.rows, `${provider} ${token}`).toEqual([])
          }
        }
        const schools = await client.query('SELECT * FROM gateway_schools()')
        expect(schools.fields.map((f) => f.name)).toEqual(['id'])
        expect(schools.rows.map((x: { id: string }) => x.id).sort()).toEqual([ctx.schoolA, ctx.schoolB].sort())
        // Still nothing of a school's own rows without a school: no account, no sealed secret, no order.
        for (const table of ['gateway_accounts', 'gateway_orders', 'gateway_payments', 'gateway_events']) {
          expect((await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, table).toBe(0)
        }
      } finally {
        client.release()
      }
      const { rows } = await db.pool.query(
        `SELECT p.proname, has_function_privilege('platform_app', p.oid, 'EXECUTE') AS platform,
                has_function_privilege('app_user', p.oid, 'EXECUTE') AS app
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = $1 AND p.proname IN ('gateway_webhook_account', 'gateway_schools') ORDER BY 1`,
        [db.schema],
      )
      expect(rows).toEqual([
        { proname: 'gateway_schools', platform: false, app: true },
        { proname: 'gateway_webhook_account', platform: false, app: true },
      ])
    })

    it('platform_app reads that a school has a gateway, never the sealed secrets or the raw events', async () => {
      const client = await db.platformPool.connect()
      try {
        for (const column of ['key_secret_sealed', 'webhook_secret_sealed', 'webhook_token', 'key_id']) {
          await expect(client.query(`SELECT ${column} FROM gateway_accounts`), column).rejects.toMatchObject({
            code: '42501',
          })
        }
        await expect(client.query('SELECT payload FROM gateway_events')).rejects.toMatchObject({ code: '42501' })
        const seen = await client.query('SELECT provider, mode, enabled FROM gateway_accounts WHERE school_id = $1', [
          ctx.schoolA,
        ])
        expect(seen.rows).toEqual([{ provider: 'simulated', mode: 'test', enabled: true }])
      } finally {
        client.release()
      }
    })
  })

  describe('write_default_permissions (SECURITY DEFINER, platform_app only)', () => {
    const teacherFeeDues = async (schoolId: string) =>
      (
        await db.pool.query(
          `SELECT allowed FROM field_permissions WHERE school_id = $1 AND field = 'fee_dues' AND role = 'teacher'`,
          [schoolId],
        )
      ).rows[0]?.allowed
    const call = (pool: pg.Pool, schoolId: string, reset: boolean, platformUser: string | null = null) =>
      pool
        .query('SELECT write_default_permissions($1, $2, $3)', [schoolId, reset, platformUser])
        .catch((e: unknown) => e)

    it('writes one school’s defaults: keeps choices without reset, restores them with it, and audits the reset', async () => {
      const set = (schoolId: string) =>
        db.pool.query(
          `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'fee_dues' AND role = 'teacher'`,
          [schoolId],
        )
      await set(ctx.schoolA)
      await set(ctx.schoolB)
      expect(await call(db.platformPool, ctx.schoolA, false)).not.toBeInstanceOf(Error)
      expect(await teacherFeeDues(ctx.schoolA)).toBe(true)
      const platformUser = '0192f3a4-5b6c-7d8e-9f01-23456789abcd'
      expect(await call(db.platformPool, ctx.schoolA, true, platformUser)).not.toBeInstanceOf(Error)
      expect(await teacherFeeDues(ctx.schoolA)).toBe(false)
      expect(await teacherFeeDues(ctx.schoolB)).toBe(true) // another school is untouched
      const { rows } = await db.pool.query(
        `SELECT actor_type, actor_id::text FROM audit_log WHERE school_id = $1 AND action = 'permissions.reset_to_defaults'`,
        [ctx.schoolA],
      )
      expect(rows).toEqual([{ actor_type: 'platform', actor_id: platformUser }])
      await call(db.platformPool, ctx.schoolB, true)
      expect(await teacherFeeDues(ctx.schoolB)).toBe(false)
    })

    it('refuses a school that doesn’t exist', async () => {
      expect(pgCode(await call(db.platformPool, '00000000-0000-4000-8000-000000000000', false))).toBe('23503')
    })

    it('app_user can’t call it, and platform_app still can’t write the tables directly', async () => {
      expect(pgCode(await call(db.appPool, ctx.schoolA, true))).toBe('42501')
      const platform = createPlatformDatabase(db.platformPool)
      const error = await withPlatform(platform, (tx) =>
        tx.execute(sql`UPDATE field_permissions SET allowed = true WHERE school_id = ${ctx.schoolA}`),
      ).catch((e: unknown) => e)
      expect(pgCode(error)).toBe('42501')
    })
  })

  describe('the platform realm', () => {
    it("app_user can't touch platform_users or platform_sessions, and can only add school-realm audit entries", async () => {
      const appDb = createDatabase(db.appPool)
      for (const statement of [
        sql`SELECT count(*) FROM platform_users`,
        sql`SELECT count(*) FROM platform_sessions`,
        sql`UPDATE platform_users SET name = 'x'`,
        sql`SELECT count(*) FROM platform_audit`,
        sql`INSERT INTO platform_audit (id, realm, actor_type, action, entity_type) VALUES (gen_random_uuid(), 'platform', 'system', 'x', 'x')`,
      ]) {
        const error = await appDb.execute(statement).catch((e: unknown) => e)
        expect(pgCode(error), String(statement.queryChunks[0])).toBe('42501')
      }
      await appDb.execute(
        sql`INSERT INTO platform_audit (id, realm, actor_type, action, entity_type) VALUES (gen_random_uuid(), 'school', 'system', 'auth.sign_in_failed', 'user')`,
      )
    })

    it('platform_app reads identity tables but cannot write school users, roles or sessions', async () => {
      const platform = createPlatformDatabase(db.platformPool)
      for (const statement of [
        sql`UPDATE users SET name = 'x'`,
        sql`INSERT INTO user_roles (id, school_id, user_id, role, scope) SELECT gen_random_uuid(), school_id, user_id, 'admin', 'school' FROM user_roles LIMIT 1`,
        sql`SELECT count(*) FROM sessions`,
        sql`SELECT count(*) FROM user_credentials`,
      ]) {
        const error = await withPlatform(platform, (tx) => tx.execute(statement)).catch((e: unknown) => e)
        expect(pgCode(error), String(statement.queryChunks[0])).toBe('42501')
      }
    })
  })
})
