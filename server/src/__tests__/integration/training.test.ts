// Training sandboxes (Prompt 11; PRD PLAT-7) against Postgres: Platform → School → "Create training sandbox" makes a
// separate tenant at <subdomain>-training with the school's settings and structure and fake people only; it is always
// in test mode, can never go live or be billed, and "Reset" replaces its people while keeping trainees who signed in.
import { messagingKeys } from '../../messaging/mask'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PlatformSchoolDetail } from '@shared/platform'
import { MessageGateway } from '../../messaging/gateway'
import type { Transmission } from '../../messaging/transports'
import { seedSchoolUsers } from '../../db/seed/users'
import type { SandboxCreated, SandboxReset } from '../../platform/training'
import { pgCode, schoolTables } from './leak/leak-checks'
import { createAuthHarness, type Harness } from './auth-harness'
import { idem, platformPeople, setWhitelist, staffSignIn, type PlatformPeople } from './platform-harness'
import { loadImportFixture } from './leak/import-fixture'
import { loadAttendanceFixture } from './leak/attendance-fixture'
import { loadFeesFixture } from './leak/fees-fixture'
import { loadHrFixture } from './leak/hr-fixture'
import { loadPayrollFixture } from './leak/payroll-fixture'
import { loadPrivacyFixture } from './leak/privacy-fixture'

const TEST_RECIPIENT_KEY = messagingKeys('test-recipient-key-at-least-32-bytes-long').recipient

let h: Harness
let p: PlatformPeople
let sandbox: SandboxCreated
const SANDBOX_ID = '0192f000-0000-7000-8000-00000000aa01'

beforeAll(async () => {
  h = await createAuthHarness()
  p = await platformPeople(h)
  await setWhitelist(h, h.a.id, ['+919845022187'], ['trainer@school.in'])
  await h.db.pool.query(
    `UPDATE schools SET grading_scheme = 'icse', languages = '{en,kn}', messaging_markup_pct = 30, plan = 'monthly',
            monthly_price_paise = 1000000, gstin = '29AAGCB7383J1Z4',
            settings = settings || '{"profile": {"phone": "+919845011111", "email": "office@auth-a.in"}}'
      WHERE id = $1`,
    [h.a.id],
  )
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

const create = (schoolId: string, sandboxId = SANDBOX_ID, key = idem()) =>
  p.owner.post<SandboxCreated & { error?: { code: string } }>(
    `/api/platform/schools/${schoolId}/training-sandbox`,
    { sandboxId },
    key,
  )

const one = async (sql: string, params: unknown[]) => (await h.db.pool.query(sql, params)).rows

describe('creating a training sandbox', () => {
  it('only an owner creates one', async () => {
    const r = await p.support.post(
      `/api/platform/schools/${h.a.id}/training-sandbox`,
      { sandboxId: SANDBOX_ID },
      idem(),
    )
    expect(r.status).toBe(403)
  })

  it('makes <subdomain>-training in Setup, marked as a sandbox, with the school’s settings and structure', async () => {
    const r = await create(h.a.id)
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    sandbox = r.body
    expect(sandbox).toMatchObject({ sandboxId: SANDBOX_ID, subdomain: 'auth-a-training', created: true })
    expect(sandbox.people.students).toBeGreaterThan(0)
    const [row] = await one(
      `SELECT name, lifecycle_state, is_training, training_of::text, is_demo, plan, monthly_price_paise, gstin,
              grading_scheme, languages, messaging_markup_pct, uat_whitelist, payment_mode_effective, settings
         FROM schools WHERE id = $1`,
      [SANDBOX_ID],
    )
    expect(row).toMatchObject({
      name: 'Auth School A (Training)',
      lifecycle_state: 'setup',
      is_training: true,
      training_of: h.a.id,
      is_demo: false,
      plan: null,
      monthly_price_paise: null,
      gstin: null,
      grading_scheme: 'icse',
      languages: ['en', 'kn'],
      messaging_markup_pct: 30,
      uat_whitelist: { phones: ['+919845022187'], emails: ['trainer@school.in'] },
      payment_mode_effective: 'test',
    })
    // The office's contact (possibly a person's phone and email) is never copied.
    expect(row.settings.profile).toBeUndefined()
    // The same classes, sections and subjects, under new ids.
    const names = async (school: string, table: string) =>
      (await one(`SELECT name FROM ${table} WHERE school_id = $1 ORDER BY name`, [school])).map((r) => r.name)
    for (const table of ['classes', 'sections', 'subjects']) {
      expect(await names(SANDBOX_ID, table), table).toEqual(await names(h.a.id, table))
    }
    const detail = await p.owner.get<PlatformSchoolDetail>(`/api/platform/schools/${h.a.id}`)
    expect(detail.body.training.sandbox).toMatchObject({ id: SANDBOX_ID, subdomain: 'auth-a-training' })
    const sandboxDetail = await p.owner.get<PlatformSchoolDetail>(`/api/platform/schools/${SANDBOX_ID}`)
    expect(sandboxDetail.body).toMatchObject({ testMode: 'training', training: { parent: { id: h.a.id } } })
    const audit = await one(
      `SELECT action FROM platform_audit WHERE school_id = $1 AND action LIKE 'school.training%'`,
      [h.a.id],
    )
    expect(audit).toEqual([{ action: 'school.training_sandbox_created' }])
  })

  it('copies no real person: no name, phone, email or admission number of the school appears in the sandbox', async () => {
    const people = async (school: string) => {
      const rows = await one(
        `SELECT first_name || ' ' || coalesce(last_name, '') AS v FROM students WHERE school_id = $1
         UNION ALL SELECT admission_no FROM students WHERE school_id = $1
         UNION ALL SELECT name FROM guardians WHERE school_id = $1
         UNION ALL SELECT phone FROM guardians WHERE school_id = $1
         UNION ALL SELECT coalesce(email, '-') FROM guardians WHERE school_id = $1
         UNION ALL SELECT name FROM staff WHERE school_id = $1
         UNION ALL SELECT coalesce(phone, '-') FROM staff WHERE school_id = $1
         UNION ALL SELECT coalesce(email, '-') FROM staff WHERE school_id = $1
         UNION ALL SELECT employee_id FROM staff WHERE school_id = $1`,
        [school],
      )
      return new Set(rows.map((r) => r.v).filter((v) => v !== '-'))
    }
    const real = await people(h.a.id)
    const fake = await people(SANDBOX_ID)
    expect(fake.size).toBeGreaterThan(10)
    expect([...fake].filter((v) => real.has(v))).toEqual([])
    // Nor any of the school's files or notes.
    for (const table of ['student_notes', 'student_health', 'student_documents', 'staff_documents']) {
      expect((await one(`SELECT count(*)::int AS n FROM ${table} WHERE school_id = $1`, [SANDBOX_ID]))[0].n).toBe(0)
    }
  })

  it('is idempotent with the same id, and a school gets one sandbox only', async () => {
    const retry = await create(h.a.id)
    expect(retry.status).toBe(200)
    expect(retry.body).toMatchObject({ sandboxId: SANDBOX_ID, created: false })
    const second = await create(h.a.id, '0192f000-0000-7000-8000-00000000aa02')
    expect(second.status).toBe(409)
  })

  it('needs a free subdomain, and never for a sandbox, the demo school or an offboarded school', async () => {
    await h.db.pool.query(
      `INSERT INTO schools (id, name, subdomain, lifecycle_state) VALUES ('0192f000-0000-7000-8000-00000000bb01', 'Squatter', 'auth-b-training', 'draft')`,
    )
    const taken = await create(h.b.id, '0192f000-0000-7000-8000-00000000aa03')
    expect(taken.status).toBe(409)
    expect(taken.body).toMatchObject({ error: { code: 'subdomain_taken' } })
    expect((await create(SANDBOX_ID, '0192f000-0000-7000-8000-00000000aa04')).status).toBe(409)
    await h.db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [h.c.id])
    try {
      expect((await create(h.c.id, '0192f000-0000-7000-8000-00000000aa05')).status).toBe(409)
    } finally {
      await h.db.pool.query('UPDATE schools SET is_demo = false WHERE id = $1', [h.c.id])
    }
  })
})

describe('a sandbox can never go live or be billed', () => {
  it('the console blocks Handover with the reason, and the database refuses it', async () => {
    await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'uat' WHERE id = $1`, [SANDBOX_ID])
    const r = await p.owner.post(`/api/platform/schools/${SANDBOX_ID}/transitions`, { to: 'handover' }, idem())
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({
      error: { code: 'transition_blocked', message: 'A training sandbox never goes live.' },
    })
    const direct = await h.db.platformPool
      .query('SELECT * FROM transition_school($1, $2, $3, $4, NULL, $5, now())', [
        SANDBOX_ID,
        'uat',
        'handover',
        p.ownerId,
        'r',
      ])
      .catch((e: unknown) => e)
    expect(pgCode(direct)).toBe('LC005')
    // No plan or price, ever (platform_app may set them on a real school).
    const priced = await h.db.platformPool
      .query(`UPDATE schools SET plan = 'monthly', monthly_price_paise = 100 WHERE id = $1`, [SANDBOX_ID])
      .catch((e: unknown) => e)
    expect(pgCode(priced)).toBe('23514')
    // Payments stay in test mode.
    const live = await p.owner.request(
      'PUT',
      `/api/platform/schools/${SANDBOX_ID}/settings`,
      { paymentMode: 'live' },
      idem(),
    )
    expect(live.status).toBe(400)
    // platform_app can't unmark it.
    const unmark = await h.db.platformPool
      .query('UPDATE schools SET is_training = false, training_of = NULL WHERE id = $1', [SANDBOX_ID])
      .catch((e: unknown) => e)
    expect(pgCode(unmark)).toBe('42501')
    await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'setup' WHERE id = $1`, [SANDBOX_ID])
  })

  it('platform_app can’t insert a school that is already a sandbox, signed, billed, in Handover or paid live', async () => {
    const insert = (columns: string, values: string) =>
      h.db.platformPool
        .query(
          `INSERT INTO schools (id, name, subdomain, ${columns}) VALUES (gen_random_uuid(), 'Forged', 'forged-${Math.random()
            .toString(36)
            .slice(2, 8)}', ${values})`,
        )
        .catch((e: unknown) => e)
    expect(pgCode(await insert('is_training, training_of', `true, '${h.a.id}'`))).toBe('42501')
    expect(pgCode(await insert('lifecycle_state', `'handover'`))).toBe('42501')
    expect(pgCode(await insert('payment_mode, lifecycle_state', `'live', 'live'`))).toBe('42501')
    expect(pgCode(await insert('billing_starts_on', `'2026-10-01'`))).toBe('42501')
    // An ordinary new school is still fine (the seed creates the demo school live this way).
    expect(await insert('lifecycle_state', `'live'`)).not.toBeInstanceOf(Error)
  })

  it('is always in test mode: only the whitelist gets its messages', async () => {
    await h.db.pool.query(
      `UPDATE schools SET messaging_channels = '{sms}', messaging_cap_paise = 500000 WHERE id = $1`,
      [SANDBOX_ID],
    )
    const sent: Transmission[] = []
    const gateway = new MessageGateway({
      db: h.appDb,
      recipientKey: TEST_RECIPIENT_KEY,
      transport: { transmit: async (m) => void sent.push(m) },
      log: h.runtime.deps.log,
      now: () => h.runtime.clock.now(),
    })
    const [guardian] = await one('SELECT phone FROM guardians WHERE school_id = $1 LIMIT 1', [SANDBOX_ID])
    const result = await gateway.dispatch(
      [
        {
          channel: 'sms',
          to: guardian.phone,
          recipient: { phone: guardian.phone },
          purpose: 'test_message',
          text: 'x',
        },
        {
          channel: 'sms',
          to: '+919845022187',
          recipient: { phone: '+919845022187' },
          purpose: 'test_message',
          text: 'x',
        },
      ],
      { scope: { schools: [SANDBOX_ID] } },
    )
    expect(result).toMatchObject({ delivered: 1, suppressed: 1, testModes: { [SANDBOX_ID]: 'training' } })
    expect(sent.map((m) => m.to)).toEqual(['+919845022187'])
  })
})

describe('resetting a sandbox', () => {
  it('replaces its people, keeps a trainee who signed in (and their role), and is audited', async () => {
    // A trainee: one of the sandbox's staff records, linked to an account with the admin role, with a document.
    const [st] = await one(`SELECT id, name FROM staff WHERE school_id = $1 AND designation = 'Office administrator'`, [
      SANDBOX_ID,
    ])
    await h.db.pool.query(
      `INSERT INTO staff_documents (id, school_id, staff_id, doc_type, file_name) VALUES (gen_random_uuid(), $1, $2, 'PAN card', 'pan.pdf')`,
      [SANDBOX_ID, st.id],
    )
    await seedSchoolUsers(
      h.appDb,
      SANDBOX_ID,
      [{ name: 'Trainee', email: 'trainee@school.in', roles: ['admin'], staffId: st.id }],
      { hasher: h.runtime.deps.auth.hasher },
    )
    // A trainee admin who imported students (Prompt 10): a committed batch whose records the reset deletes.
    const importer = await staffSignIn(
      h,
      { id: SANDBOX_ID, subdomain: 'auth-a-training' },
      (await one(`SELECT employee_id FROM staff WHERE school_id = $1 AND designation = 'Accountant'`, [SANDBOX_ID]))[0]
        .employee_id,
      ['admin'],
    )
    const { batchId } = await loadImportFixture(h.appDb, SANDBOX_ID, importer.userId)
    // A register with a mark and a correction (Prompt 13): it refers to the students the reset deletes.
    await loadAttendanceFixture(h.appDb, SANDBOX_ID, importer.userId)
    // Fees (Prompt 16): structures, a route, rules, every student's account and its ledger. The ledger is append-only;
    // a sandbox's goes wholesale under its one documented bypass.
    await loadFeesFixture(h.appDb, SANDBOX_ID)
    // Staff leave and a claim (Prompt 28): an approved request with its day and ledger entry, and a claim. Their
    // delete guard lets a sandbox lose them; they name staff the reset deletes.
    await loadHrFixture(h.db.pool, SANDBOX_ID)
    // Payroll (Prompt 29): a structure, a bank account, a loan, an adjustment and a LOCKED run with its payslip. A
    // locked run is a permanent record; a sandbox's goes under its one documented bypass (app.payroll_purge).
    await loadPayrollFixture(h.db.pool, SANDBOX_ID)
    // Privacy (Prompt 35): a consent answer, an export and a request name the students and guardians the reset
    // deletes; the school's privacy settings and retention periods stay.
    await loadPrivacyFixture(h.db.pool, SANDBOX_ID)
    await h.db.pool.query(
      `UPDATE payroll_runs SET status = 'calculated', as_of = '2026-10-31', calc_digest = repeat('a', 64), headcount = 1,
              working_weekdays = '{1,2,3,4,5,6}',
              gross_paise = 3000000, deductions_paise = 200000, net_paise = 2800000, calculated_by_name = 'Fixture',
              calculated_at = now() WHERE school_id = $1`,
      [SANDBOX_ID],
    )
    await h.db.pool.query(
      `UPDATE payroll_runs SET status = 'locked', pay_date = '2026-10-31', locked_by_name = 'Fixture', locked_at = now()
        WHERE school_id = $1`,
      [SANDBOX_ID],
    )
    const ledger = (await one('SELECT count(*)::int AS n FROM ledger_entries WHERE school_id = $1', [SANDBOX_ID]))[0].n
    expect(ledger).toBeGreaterThan(0)
    const before = (await one('SELECT id FROM students WHERE school_id = $1', [SANDBOX_ID])).map((r) => r.id)
    const r = await p.owner.post<SandboxReset>(`/api/platform/schools/${SANDBOX_ID}/training-sandbox/reset`, {}, idem())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.deleted).toMatchObject({ students: before.length, guardians: before.length * 2 })
    expect(r.body.loaded.students).toBe(before.length)
    expect(r.body.deleted).toMatchObject({ import_batches: 1, import_rows: 1, import_records: 1 })
    expect(r.body.deleted).toMatchObject({ attendance_registers: 1, attendance_marks: 1, attendance_corrections: 1 })
    expect(r.body.deleted).toMatchObject({ section_headcounts: 1, student_leave_requests: 1, staff_attendance: 1 })
    expect(r.body.deleted).toMatchObject({
      staff_leave_days: 1,
      leave_balance_entries: 1,
      staff_leave_requests: 1,
      staff_claims: 1,
    })
    expect(r.body.deleted).toMatchObject({
      payslip_lines: 2,
      payslips: 1,
      payroll_adjustments: 1,
      payroll_runs: 1,
      staff_loans: 1,
      staff_salary_structures: 1,
      staff_bank_accounts: 1,
      // Prompt 30: the payslip's statutory record, the person's TDS entry and identifiers.
      payslip_statutory: 1,
      staff_tds_entries: 1,
      staff_statutory_ids: 1,
    })
    expect(r.body.deleted).toMatchObject({ data_requests: 1, privacy_exports: 1, retention_runs: 1 })
    expect(r.body.deleted.consent_events).toBeGreaterThan(0)
    expect((await one('SELECT count(*)::int AS n FROM retention_rules WHERE school_id = $1', [SANDBOX_ID]))[0].n).toBe(
      1,
    )
    expect((await one('SELECT count(*)::int AS n FROM privacy_settings WHERE school_id = $1', [SANDBOX_ID]))[0].n).toBe(
      1,
    )
    // The school's own statutory rule and registrations stay with the structure, like the salary templates.
    expect((await one('SELECT count(*)::int AS n FROM statutory_rules WHERE school_id = $1', [SANDBOX_ID]))[0].n).toBe(
      1,
    )
    expect(
      (await one('SELECT count(*)::int AS n FROM school_statutory_settings WHERE school_id = $1', [SANDBOX_ID]))[0].n,
    ).toBe(1)
    // The salary templates stay with the structure, like the leave types.
    expect(
      (await one('SELECT count(*)::int AS n FROM salary_template_versions WHERE school_id = $1', [SANDBOX_ID]))[0].n,
    ).toBe(1)
    // The leave types stay, like the holidays: they are structure.
    expect((await one('SELECT count(*)::int AS n FROM leave_types WHERE school_id = $1', [SANDBOX_ID]))[0].n).toBe(1)
    expect(r.body.deleted).toMatchObject({ ledger_entries: ledger, fee_accounts: before.length, route_fees: 1 })
    expect((await one('SELECT count(*)::int AS n FROM ledger_entries WHERE school_id = $1', [SANDBOX_ID]))[0].n).toBe(0)
    // That batch can never be undone afterwards: it is gone with the records it created.
    const undo = await importer.browser.post(`/api/v1/imports/students/${batchId}/undo`, {}, idem())
    expect(undo.status, JSON.stringify(undo.body)).toBe(404)
    // The trainee's own documents stay; only never-signed-in staff's go.
    expect((await one('SELECT count(*)::int AS n FROM staff_documents WHERE staff_id = $1', [st.id]))[0].n).toBe(1)
    const after = (await one('SELECT id FROM students WHERE school_id = $1', [SANDBOX_ID])).map((r) => r.id)
    expect(after.filter((id) => before.includes(id))).toEqual([])
    expect(await one('SELECT user_id IS NOT NULL AS linked FROM staff WHERE id = $1', [st.id])).toEqual([
      { linked: true },
    ])
    expect(
      (await one(`SELECT count(*)::int AS n FROM user_roles WHERE school_id = $1 AND role = 'admin'`, [SANDBOX_ID]))[0]
        .n,
    ).toBe(2)
    expect(
      await one(`SELECT action FROM platform_audit WHERE school_id = $1 AND action = 'school.training_sandbox_reset'`, [
        SANDBOX_ID,
      ]),
    ).toEqual([{ action: 'school.training_sandbox_reset' }])
  })

  it('is refused while an import is running in the sandbox', async () => {
    const [st] = await one(`SELECT user_id FROM staff WHERE school_id = $1 AND user_id IS NOT NULL LIMIT 1`, [
      SANDBOX_ID,
    ])
    const { batchId } = await loadImportFixture(h.appDb, SANDBOX_ID, st.user_id)
    await h.db.pool.query(`UPDATE import_batches SET status = 'committing' WHERE id = $1`, [batchId])
    expect((await p.owner.post(`/api/platform/schools/${SANDBOX_ID}/training-sandbox/reset`, {}, idem())).status).toBe(
      409,
    )
    await h.db.pool.query(`UPDATE import_batches SET status = 'committed' WHERE id = $1`, [batchId])
  })

  it('an offboarded sandbox is never reset, and frees the slot for a new one', async () => {
    await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'offboarded' WHERE id = $1`, [SANDBOX_ID])
    expect((await p.owner.post(`/api/platform/schools/${SANDBOX_ID}/training-sandbox/reset`, {}, idem())).status).toBe(
      409,
    )
    const again = await create(h.a.id, '0192f000-0000-7000-8000-00000000aa09')
    expect(again.status, JSON.stringify(again.body)).toBe(409) // the subdomain is still the old sandbox's
    expect(again.body).toMatchObject({ error: { code: 'subdomain_taken' } })
    await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'setup' WHERE id = $1`, [SANDBOX_ID])
  })

  it('refuses a real school (API and database), and support', async () => {
    const studentsA = (await one('SELECT count(*)::int AS n FROM students WHERE school_id = $1', [h.a.id]))[0].n
    expect((await p.owner.post(`/api/platform/schools/${h.a.id}/training-sandbox/reset`, {}, idem())).status).toBe(409)
    const direct = await h.db.platformPool
      .query(`SELECT reset_training_sandbox($1, $2, 'r', '{}'::jsonb, now())`, [h.a.id, p.ownerId])
      .catch((e: unknown) => e)
    expect(pgCode(direct)).toBe('TS003')
    expect((await one('SELECT count(*)::int AS n FROM students WHERE school_id = $1', [h.a.id]))[0].n).toBe(studentsA)
    expect(
      (await p.support.post(`/api/platform/schools/${SANDBOX_ID}/training-sandbox/reset`, {}, idem())).status,
    ).toBe(403)
  })

  it('every school table is either reset or deliberately kept by reset_training_sandbox', async () => {
    // Emptied (or, for staff and invites, emptied of everyone who never signed in), and kept on purpose.
    const RESET = [
      'ledger_entries', // fees (0017): the ledger, under its documented bypass (a sandbox), then what it refers to
      'fee_refund_decisions', // refunds, concession requests and late-fee rules (0022): named by the ledger
      'fee_refunds',
      'concession_decisions',
      'concession_requests',
      'late_fee_rules',
      'fee_account_notes', // the office's notes on accounts (0052, Hostel Task 7)
      'fee_reminders', // reminders (0025): they name the accounts and instalments
      'fee_reminder_runs',
      'fee_receipt_cancellations', // the counter (0019): what the ledger names, before the accounts
      'fee_receipts',
      'bank_deposits',
      'day_closings',
      'gateway_mismatch_resolutions', // online payments (0024): a resolution names the fee payment it posted
      'gateway_mismatches',
      'fee_payments',
      'gateway_settlements', // the gateway's records, which the fee payments named, before the accounts
      'gateway_payments',
      'gateway_events',
      'sim_gateway_payments',
      'gateway_orders',
      'gateway_reconciliation_runs',
      'gateway_accounts',
      'fee_accounts',
      'student_routes',
      'instalments',
      'fee_heads',
      'fee_structures',
      'route_fees',
      'one_time_heads',
      'concession_rules',
      'notifications', // Prompt 15: about the people reset; devices subscribe again at the next sign-in
      'push_subscriptions',
      'push_devices',
      'admission_visits', // Phase 4: leads and visits name the staff and students the reset deletes
      'admission_lead_notes',
      'admission_leads',
      'hostel_rollcall_corrections', // Hostel (0053): the night roll call names buildings, students and staff
      'hostel_rollcall_marks',
      'hostel_rollcall_submissions',
      'hostel_rollcalls',
      'hostel_allotments', // Hostel (0052): allotments name the students and beds the reset deletes
      'hostel_wardens', // Hostel (0051): a warden names the staff the reset deletes; beds, rooms, floors, buildings
      'hostel_beds',
      'hostel_rooms',
      'hostel_fee_categories', // Hostel (0052, Task 7): the categories the rooms named
      'hostel_floors',
      'hostel_buildings',
      'circular_recipients', // circulars name the guardians and staff the reset deletes (Prompt 22)
      'circulars',
      'homework_done', // homework's reads and ticks name the students and guardians the reset deletes (Prompt 24)
      'homework_reads',
      'homework',
      'syllabus_chapters', // syllabus plans name the staff the reset deletes (Prompt 24)
      'syllabus_plans',
      'report_cards', // report cards, notes and the moderation trail name the exams, papers and students (Prompt 26)
      'report_card_notes',
      'mark_moderations',
      'marks', // marks name the students; papers and exams the sections, subjects and staff (Prompt 25)
      'exam_papers',
      'exams',
      'past_marks', // last year's marks name the students (Prompt 25)
      'thread_messages', // messages, queries and PTM bookings name the people the reset deletes (Prompt 23)
      'message_threads',
      'query_messages',
      'parent_queries',
      'ptm_bookings',
      'ptm_setups',
      'import_records', // import history goes with the people it created
      'import_rows',
      'import_batches',
      'attendance_corrections', // attendance goes with the students it marks (Prompt 13)
      'attendance_marks',
      'attendance_registers',
      'section_headcounts', // head counts, leave and staff days go with the sections' people and staff (0015)
      'student_leave_requests',
      'staff_attendance',
      'payslip_statutory', // each payslip's statutory record names the payslip and the person (0032)
      'payslip_lines', // payroll names the claims and the staff the reset deletes (0029): lines first
      'payslips',
      'payroll_adjustments',
      'payroll_runs',
      'staff_loans',
      'staff_salary_structures',
      'staff_bank_accounts',
      'staff_tds_entries', // TDS entries and statutory identifiers name the staff the reset deletes (0032)
      'staff_statutory_ids',
      'staff_leave_days', // staff leave and claims name the staff the reset deletes (0027): days and ledger first
      'leave_balance_entries',
      'staff_leave_requests',
      'staff_claims',
      'rollover_fee_carries', // a rolled-over sandbox: carried balances name the ledger and accounts (Prompt 34)
      'student_certificates', // certificates, the lifecycle's history and a rollover's exceptions name the students
      'student_lifecycle_events',
      'rollover_decisions',
      'substitutions', // the timetable names the staff the reset deletes (0012)
      'timetable_slots',
      'subject_teachers',
      'student_notes',
      'student_health',
      'student_documents',
      'enrolments',
      'student_guardians',
      'students',
      'guardians',
      'school_setup_steps',
      'staff_invites',
      'staff_documents',
      'staff',
      'data_requests', // privacy (0034): they name the students and guardians deleted
      'privacy_exports',
      'consent_events',
      'retention_runs',
    ]
    const KEPT = [
      'academic_years', // the structure the sandbox trains on
      'rollover_runs', // a rollover stays with the years it went between (Prompt 34)
      'classes',
      'sections',
      'subjects',
      'bell_periods',
      'timetable_settings', // the builder's school day stays with the structure
      'holidays',
      'salary_templates', // the school's salary templates stay with the structure, like its leave types (Prompt 29)
      'salary_template_versions',
      'statutory_rules', // the school's own statutory rules and registrations stay too (Prompt 30)
      'school_statutory_settings',
      'leave_types', // the school's leave types stay with the structure, like its holidays (Prompt 28)
      'message_templates',
      'calendar_events', // the school calendar stays with the structure, like its holidays (Prompt 22)
      'number_series',
      'role_permissions', // the permission table
      'field_permissions',
      'user_roles', // trainees keep their access
      'audit_log', // append-only logs
      'message_log',
      'messaging_spend_holds', // transient cap reservations that expire on their own (Prompt 21)
      'handover_checklist', // a sandbox never has one
      'privacy_settings', // the grievance officer and the retention periods stay, like the other settings (Prompt 35)
      'retention_rules',
      // Prompt 33: the support record (who asked to look, what was raised) is kept like the audit log. These tables
      // name accounts (users, platform_users), never the staff, students or guardians a reset deletes.
      'support_grants',
      'support_sessions',
      'support_tickets',
      'support_ticket_messages',
      'platform_notice_schools', // which schools a platform notice is for: the platform's, not the sandbox's
    ]
    const tables = await schoolTables(h.db.pool, h.db.schema)
    expect(tables.filter((t) => !RESET.includes(t) && !KEPT.includes(t))).toEqual([])
    const [{ def }] = await one(
      `SELECT pg_get_functiondef('reset_training_sandbox(uuid,uuid,text,jsonb,timestamptz)'::regprocedure) AS def`,
      [],
    )
    for (const t of RESET) expect(def, t).toMatch(new RegExp(`DELETE FROM ${t}\\b`))
  })
})
