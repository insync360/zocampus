// Billing and GST invoices (Prompt 32; PRD BILL-3, BILL-4), end to end against Postgres: who may reach it (the platform
// team only), drafts from a closed usage month, the supplier's details (nothing is issued without them), the GST split
// within and between states, gapless numbers under concurrency, one invoice per school per month, an issued invoice's
// immutability by direct SQL, credit notes, payments and the balance, notices through the message gateway, the
// owner's Suspend action, and the usage page's revenue once a month is invoiced.
//
// The clock is the harness's: 10:00 IST on Friday 2 October 2026, so September 2026 has ended and can be closed.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  BillingMonth,
  InvoiceDraftView,
  InvoiceList,
  InvoiceView,
  SchoolBillingProfile,
  SupplierSettings,
  SupplierSettingsView,
} from '@shared/billing'
import { gstinProblem } from '@shared/onboarding'
import type { UsageReport } from '@shared/usage'
import { withPlatform, withSchool } from '../../db/school-scope'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { uuidv7 } from '../../lib/uuid'
import { invoiceDraft, prepareDrafts, runBillingDraftsJob } from '../../platform/billing-drafts'
import { issueInvoice, takeBillingNumber } from '../../platform/billing-invoices'
import { recordPayment } from '../../platform/billing-payments'
import { planInvoiceNotice, recordInvoiceNotice, suspendForInvoice } from '../../platform/billing-notices'
import { invoiceView } from '../../platform/billing-read'
import { recordUsage } from '../../platform/usage'
import { Browser, createAuthHarness, type Harness } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { idem, platformPeople, staffSignIn, type PlatformPeople } from './platform-harness'

let h: Harness
let p: PlatformPeople
let admin: Awaited<ReturnType<typeof staffSignIn>>
/** An annual-prepay school in the supplier's state, and a school whose billing starts next month. */
let annual: string
let later: string

type Failure = { error?: { code: string; message: string; details?: Record<string, unknown> } }

/** Obviously made-up supplier details (never a real entity): a GSTIN whose PAN part is ZZZZZ9999Z, in Karnataka. */
const SUPPLIER: SupplierSettings = {
  legalName: 'Example Supplier Private Limited',
  tradeName: 'ZoCampus (test)',
  address: '1 Example Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
  gstin: '29ZZZZZ9999Z1Z4',
  email: 'accounts@example.invalid',
  phone: null,
  bankAccountName: 'Example Supplier Private Limited',
  bankName: 'Example Bank',
  bankAccountNumber: '000000001234',
  bankIfsc: 'XXXX0000000',
  bankBranch: null,
  sacSubscription: '998314',
  sacMessaging: '998413',
  paymentTermsDays: 15,
  graceDays: 7,
}
/** A's GSTIN: Karnataka, with a valid check digit. */
const GSTIN_A = '29AAAPL1234C1ZA'

const monthView = (who: Browser, month = '2026-09') =>
  who.get<BillingMonth & Failure>(`/api/platform/billing/month?month=${month}`)
const prepare = (who: Browser, month = '2026-09') =>
  who.post<BillingMonth & Failure>('/api/platform/billing/drafts', { month }, idem())
const draft = (who: Browser, schoolId: string, month = '2026-09') =>
  who.get<InvoiceDraftView & Failure>(`/api/platform/billing/drafts/${schoolId}/${month}`)
const issue = (who: Browser, schoolId: string, contentHash: string, month = '2026-09') =>
  who.post<InvoiceView & Failure>('/api/platform/billing/invoices', { schoolId, month, contentHash }, idem())
const invoice = (who: Browser, id: string) => who.get<InvoiceView & Failure>(`/api/platform/billing/invoices/${id}`)
const pay = (who: Browser, id: string, body: Record<string, unknown>, options = idem()) =>
  who.post<InvoiceView & Failure>(`/api/platform/billing/invoices/${id}/payments`, body, options)
const credit = (who: Browser, id: string, body: Record<string, unknown>, options = idem()) =>
  who.post<InvoiceView & Failure>(`/api/platform/billing/invoices/${id}/credit-notes`, body, options)
const notice = (who: Browser, id: string, kind: 'invoice' | 'reminder') =>
  who.post<InvoiceView & Failure>(`/api/platform/billing/invoices/${id}/notices`, { kind }, idem())
const saveSupplier = (who: Browser, settings: SupplierSettings) =>
  who.request<SupplierSettingsView & Failure>('PUT', '/api/platform/billing/settings', settings, idem())
const saveProfile = (who: Browser, schoolId: string, body: Record<string, unknown>) =>
  who.request<SchoolBillingProfile & Failure>('PUT', `/api/platform/billing/schools/${schoolId}`, body, idem())

const rowOf = (m: BillingMonth, schoolId: string) => m.rows.find((r) => r.schoolId === schoolId)!
const count = async (table: string) =>
  Number((await h.db.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n)
const auditOf = async (action: string) =>
  (
    await h.db.pool.query<{
      actor_id: string
      school_id: string | null
      before: unknown
      after: unknown
      reason: string | null
    }>(
      `SELECT actor_id::text, school_id::text, before, after, reason FROM platform_audit WHERE action = $1
        ORDER BY occurred_at, id`,
      [action],
    )
  ).rows
const series = async (name: string) =>
  (
    await h.db.pool.query<{ next_value: number }>(
      `SELECT next_value FROM billing_number_series WHERE series = $1 AND financial_year = '2026-27'`,
      [name],
    )
  ).rows[0]?.next_value ?? null

let seq = 0
/** One message_log row, written as ground truth (the superuser), like the gateway's own rows. */
async function logMessage(
  schoolId: string,
  at: string,
  channel: 'sms' | 'whatsapp',
  costPaise: number,
  billedPaise: number,
) {
  await h.db.pool.query(
    `INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, provider,
                              provider_cost_paise, markup_pct, billed_paise)
     VALUES ($1, $2, $3, $4, 'circular', '••••2187', 'delivered', 'test-provider', $5, 20, $6)`,
    [uuidv7(Date.parse(at) + ++seq), schoolId, at, channel, costPaise, billedPaise],
  )
}

/** The issued invoices' ids by school. */
const issued: Record<string, string> = {}

beforeAll(async () => {
  h = await createAuthHarness()
  p = await platformPeople(h)
  admin = await staffSignIn(h, h.a, 'N-001', ['admin'])
  const load = async (key: string, name: string) =>
    (await loadSchool(h.appDb, h.platformDb, syntheticSchool({ key, name, students: 6, lifecycleState: 'live' })))
      .schoolId
  annual = await load('bill-annual', 'Annual Prepay School')
  later = await load('bill-later', 'Starts Later School')
  expect(gstinProblem(GSTIN_A, 'Karnataka')).toBeNull()
  // A: Karnataka (the supplier's state), monthly, billing from 12 September (a part first month), registered for GST.
  await h.db.pool.query(
    `UPDATE schools SET plan = 'monthly', monthly_price_paise = 1000000, billing_starts_on = '2026-09-12',
            address = '12 Temple Road', gstin = $2 WHERE id = $1`,
    [h.a.id, GSTIN_A],
  )
  // B: Maharashtra (another state), monthly, the whole of September, not registered for GST.
  await h.db.pool.query(
    `UPDATE schools SET plan = 'monthly', monthly_price_paise = 1000000, billing_starts_on = '2026-09-01',
            state = 'Maharashtra', city = 'Pune', address = '4 Station Road', gstin = NULL WHERE id = $1`,
    [h.b.id],
  )
  // C is the demo school; `annual` prepays a year at 10% off; `later` starts billing in October.
  await h.db.pool.query(`UPDATE schools SET is_demo = true WHERE id = $1`, [h.c.id])
  await h.db.pool.query(
    `UPDATE schools SET plan = 'annual', monthly_price_paise = 1000000, annual_discount_pct = 10,
            billing_starts_on = '2026-09-01', address = '9 Lake View' WHERE id = $1`,
    [annual],
  )
  await h.db.pool.query(
    `UPDATE schools SET plan = 'monthly', monthly_price_paise = 1000000, billing_starts_on = '2026-10-05',
            address = '2 Hill Road' WHERE id = $1`,
    [later],
  )
  // September (IST) messages: A on two channels, B on one, and the demo school (never invoiced).
  await logMessage(h.a.id, '2026-09-14T05:00:00.000Z', 'sms', 25, 30)
  await logMessage(h.a.id, '2026-09-30T18:29:59.000Z', 'whatsapp', 80, 96)
  await logMessage(h.b.id, '2026-09-10T05:00:00.000Z', 'sms', 25, 30)
  await logMessage(h.b.id, '2026-09-11T05:00:00.000Z', 'sms', 25, 30)
  await logMessage(h.c.id, '2026-09-11T05:00:00.000Z', 'sms', 25, 30)
  // A's message of 5 September, a week before its billing began (handover): billed in the log, never invoiced.
  await logMessage(h.a.id, '2026-09-05T05:00:00.000Z', 'sms', 40, 50)
  // October: a message of A's that September's invoice must not carry.
  await logMessage(h.a.id, '2026-09-30T18:30:00.000Z', 'sms', 25, 30)
  // The nightly job on the last night of September recorded the month's facts (price, billing started).
  await withPlatform(h.platformDb, (tx) =>
    recordUsage(tx, { from: '2026-09-01', to: '2026-09-30', now: new Date('2026-09-30T18:25:00.000Z') }),
  )
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

const BILLING_TABLES = [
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
const APPEND_ONLY = BILLING_TABLES.filter(
  (t) => !['billing_settings', 'billing_number_series', 'billing_invoice_drafts'].includes(t),
)

describe('who may reach it', () => {
  const id = '00000000-0000-4000-8000-00000000abcd'
  const calls = (b: Browser) => [
    b.get('/api/platform/billing/settings'),
    b.request('PUT', '/api/platform/billing/settings', SUPPLIER, idem()),
    b.get(`/api/platform/billing/schools/${h.a.id}`),
    b.request(
      'PUT',
      `/api/platform/billing/schools/${h.a.id}`,
      { plan: 'monthly', monthlyPricePaise: 1, annualDiscountPct: 0, billingEmail: null, gstin: null },
      idem(),
    ),
    b.get('/api/platform/billing/month'),
    b.post('/api/platform/billing/drafts', { month: '2026-09' }, idem()),
    b.get(`/api/platform/billing/drafts/${h.a.id}/2026-09`),
    b.post(
      '/api/platform/billing/invoices',
      { schoolId: h.a.id, month: '2026-09', contentHash: 'a'.repeat(64) },
      idem(),
    ),
    b.get('/api/platform/billing/invoices'),
    b.get(`/api/platform/billing/invoices/${id}`),
    b.post(
      `/api/platform/billing/invoices/${id}/payments`,
      { amountPaise: 1, paidOn: '2026-10-02', mode: 'upi', reference: 'x' },
      idem(),
    ),
    b.post(`/api/platform/billing/payments/${id}/reversal`, { reason: 'a mistake' }, idem()),
    b.post(`/api/platform/billing/invoices/${id}/credit-notes`, { reason: 'a mistake' }, idem()),
    b.get(`/api/platform/billing/credit-notes/${id}`),
    b.post(`/api/platform/billing/invoices/${id}/notices`, { kind: 'invoice' }, idem()),
    b.post(`/api/platform/billing/invoices/${id}/suspend-school`, { confirm: 'x' }, idem()),
  ]

  it('nobody signed in, and a school admin, get 401 on every billing route, and nothing is written', async () => {
    const anonymous = new Browser(h.app)
    await anonymous.get('/api/platform/me')
    for (const browser of [anonymous, admin.browser]) {
      for (const reply of await Promise.all(calls(browser))) {
        expect(reply.status).toBe(401)
        expect(JSON.stringify(reply.body)).not.toContain('Example Supplier')
      }
    }
    for (const table of BILLING_TABLES) expect(await count(table), table).toBe(0)
  })

  it('the school API has no billing route at all', async () => {
    for (const path of ['/api/v1/billing', '/api/v1/billing/invoices', '/api/v1/platform/billing/invoices']) {
      expect((await admin.browser.get(path)).status).toBe(404)
    }
  })

  it('app_user can’t read or write any billing table, with or without a school, nor call a billing function', async () => {
    const statements = [
      ...BILLING_TABLES.flatMap((t) => [
        sql`SELECT * FROM ${sql.identifier(t)}`,
        sql`DELETE FROM ${sql.identifier(t)}`,
      ]),
      sql`UPDATE billing_invoices SET total_paise = 0`,
      sql`UPDATE billing_settings SET legal_name = 'x'`,
      sql`INSERT INTO billing_number_series (series, financial_year) VALUES ('invoice', '2026-27')`,
      sql`INSERT INTO billing_payments (id, invoice_id, amount_paise, paid_on, mode, reference, recorded_at, recorded_by, idempotency_key)
          VALUES (gen_random_uuid(), gen_random_uuid(), 1, '2026-10-02', 'upi', 'x', now(), ${p.ownerId}, gen_random_uuid())`,
      sql`SELECT billing_lock('x')`,
      sql`SELECT billing_financial_year('2026-10-02')`,
      sql`SELECT billing_document_no('invoice', '2026-27', 1)`,
      sql`SELECT billing_rate_paise(100, 1800)`,
    ]
    for (const statement of statements) {
      const inSchool = await withSchool(h.appDb, h.a.id, ({ tx }) => tx.execute(statement)).catch((e: unknown) => e)
      expect(pgCode(inSchool)).toBe('42501')
      const noSchool = await h.appDb.execute(statement).catch((e: unknown) => e)
      expect(pgCode(noSchool)).toBe('42501')
    }
    // A school can't change where its invoices go either.
    const email = await withSchool(h.appDb, h.a.id, ({ tx }) =>
      tx.execute(sql`UPDATE schools SET billing_email = 'x@example.invalid' WHERE id = ${h.a.id}`),
    ).catch((e: unknown) => e)
    expect(pgCode(email)).toBe('42501')
  })

  it('every billing table is forced-RLS with policies for platform_app and migrator only, and no function is SECURITY DEFINER', async () => {
    const { rows: rls } = await h.db.pool.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = ANY($2::text[]) AND c.relrowsecurity AND c.relforcerowsecurity`,
      [h.db.schema, BILLING_TABLES],
    )
    expect(rls[0].n).toBe(BILLING_TABLES.length)
    const { rows: policies } = await h.db.pool.query<{ roles: string[] }>(
      `SELECT roles::text[] AS roles FROM pg_policies WHERE schemaname = $1 AND tablename = ANY($2::text[])`,
      [h.db.schema, BILLING_TABLES],
    )
    expect(policies.length).toBe(BILLING_TABLES.length * 2)
    for (const policy of policies) expect(['platform_app', 'migrator']).toContain(policy.roles.join(','))
    const { rows: functions } = await h.db.pool.query<{ name: string }>(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname LIKE 'billing%'
          AND (p.prosecdef OR has_function_privilege('app_user', p.oid, 'EXECUTE'))`,
      [h.db.schema],
    )
    expect(functions).toEqual([])
  })

  it('support reads billing, but every write is an owner’s', async () => {
    expect((await p.support.get('/api/platform/billing/settings')).status).toBe(200)
    expect((await monthView(p.support)).status).toBe(200)
    expect((await p.support.get('/api/platform/billing/invoices')).status).toBe(200)
    expect((await p.support.get(`/api/platform/billing/schools/${h.a.id}`)).status).toBe(200)
    expect((await saveSupplier(p.support, SUPPLIER)).status).toBe(403)
    expect((await prepare(p.support)).status).toBe(403)
    expect((await issue(p.support, h.a.id, 'a'.repeat(64))).status).toBe(403)
    expect(
      (
        await saveProfile(p.support, h.a.id, {
          plan: 'monthly',
          monthlyPricePaise: 1,
          annualDiscountPct: 0,
          billingEmail: null,
          gstin: null,
        })
      ).status,
    ).toBe(403)
    for (const table of BILLING_TABLES) expect(await count(table), table).toBe(0)
  })
})

describe('drafts come from a closed usage month', () => {
  it('nothing is drafted or issued while the month is open', async () => {
    const open = await monthView(p.owner)
    expect(open.status).toBe(200)
    expect(open.body.usageStatus).toBe('open')
    expect(rowOf(open.body, h.a.id).state).toBe('awaiting_close')
    expect(rowOf(open.body, h.c.id)).toMatchObject({ state: 'not_billable', notBillable: 'demo' })
    expect(rowOf(open.body, later)).toMatchObject({ state: 'not_billable', notBillable: 'not_started' })
    const refused = await prepare(p.owner)
    expect(refused.status).toBe(409)
    expect(refused.body.error?.message).toMatch(/still open in Usage & cost/)
    expect((await draft(p.owner, h.a.id)).status).toBe(409)
    expect((await issue(p.owner, h.a.id, 'a'.repeat(64))).status).toBe(409)
    expect(await count('billing_invoice_drafts')).toBe(0)
  })

  it('the owner closes September in Usage & cost', async () => {
    const cost = await p.owner.request(
      'PUT',
      '/api/platform/usage/costs',
      { month: '2026-09', category: 'aws', amountPaise: 900_000 },
      idem(),
    )
    expect(cost.status).toBe(200)
    const before = await p.owner.get<UsageReport>('/api/platform/usage?month=2026-09')
    const closed = await p.owner.post<UsageReport>(
      '/api/platform/usage/close',
      { month: '2026-09', confirm: '2026-09', acceptedWarnings: before.body.closeWarnings },
      idem(),
    )
    expect(closed.status, JSON.stringify(closed.body)).toBe(200)
    expect(closed.body.status).toBe('closed')
    // Before any invoice the usage page still shows the estimate: the full price, not prorated.
    const a = closed.body.schools.find((s) => s.schoolId === h.a.id)!
    expect(a).toMatchObject({ revenueSource: 'estimate', subscriptionPaise: 1_000_000, messagingRevenuePaise: 176 })
  })

  it('the nightly job prepares the drafts of the closed month, for review only', async () => {
    const result = await runBillingDraftsJob({
      platformDb: h.platformDb,
      clock: h.runtime.clock,
      log: h.runtime.deps.log,
    })
    expect(result).toEqual({ months: 1, prepared: 3, removed: 0 })
    expect(await count('billing_invoice_drafts')).toBe(3)
    expect(await count('billing_invoices')).toBe(0)
    // Again: nothing changed, so nothing is written.
    expect(
      await runBillingDraftsJob({ platformDb: h.platformDb, clock: h.runtime.clock, log: h.runtime.deps.log }),
    ).toEqual({ months: 1, prepared: 0, removed: 0 })
    // Without a platform database it records nothing and says so.
    expect(
      await runBillingDraftsJob({ platformDb: undefined, clock: h.runtime.clock, log: h.runtime.deps.log }),
    ).toEqual({ skipped: 1 })
  })

  it('a draft can be read before the supplier’s details exist, with no tax yet and no way to issue it', async () => {
    const view = await monthView(p.owner)
    expect(view.body.usageStatus).toBe('closed')
    expect(view.body.supplierMissing).toContain('GSTIN')
    const a = rowOf(view.body, h.a.id)
    expect(a.state).toBe('draft')
    expect(a.draft!.blockers).toContain('Supplier settings: GSTIN is missing')
    expect(a.draft!.blockers).toContain('Supplier settings: Legal name is missing')
    const d = await draft(p.owner, h.a.id)
    expect(d.status).toBe(200)
    expect(d.body.preparedBy).toBeNull() // the job
    expect(d.body.preparedAt).not.toBeNull()
    expect(d.body.document.regime).toBeNull()
    expect(d.body.document.supplier.gstin).toBeNull()
    // The lines are there, untaxed until the supplier's state is known.
    expect(
      d.body.document.lines.map((l) => [l.kind, l.channel, l.taxablePaise, l.cgstPaise + l.sgstPaise + l.igstPaise]),
    ).toEqual([
      ['subscription', null, 633_333, 0],
      ['messaging', 'sms', 30, 0],
      ['messaging', 'whatsapp', 96, 0],
    ])
    const refused = await issue(p.owner, h.a.id, d.body.contentHash)
    expect(refused.status).toBe(409)
    expect(refused.body.error?.message).toMatch(/can’t be issued yet/)
    expect(refused.body.error?.details).toMatchObject({
      blockers: expect.arrayContaining(['Supplier settings: GSTIN is missing']),
    })
    expect(await count('billing_invoices')).toBe(0)
    expect(await series('invoice')).toBeNull()
  })
})

describe('the supplier’s details', () => {
  it('are checked: the GSTIN’s format, check digit and state, and the other formats', async () => {
    const wrongDigit = await saveSupplier(p.owner, { ...SUPPLIER, gstin: '29ZZZZZ9999Z1Z5' })
    expect(wrongDigit.status).toBe(400)
    expect(JSON.stringify(wrongDigit.body)).toMatch(/check digit/)
    const wrongState = await saveSupplier(p.owner, { ...SUPPLIER, gstin: '27ZZZZZ9999Z1Z8' })
    expect(wrongState.status).toBe(400)
    expect(JSON.stringify(wrongState.body)).toMatch(/registered in Maharashtra/)
    expect((await saveSupplier(p.owner, { ...SUPPLIER, bankIfsc: 'NOPE' })).status).toBe(400)
    expect((await saveSupplier(p.owner, { ...SUPPLIER, sacSubscription: '123456' })).status).toBe(400)
    expect((await saveSupplier(p.owner, { ...SUPPLIER, paymentTermsDays: 120 })).status).toBe(400)
    expect(await count('billing_settings')).toBe(0)
  })

  it('an owner enters them; the change is audited with the account number masked', async () => {
    const saved = await saveSupplier(p.owner, { ...SUPPLIER, gstin: ' 29zzzzz9999z1z4 ' })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.settings).toEqual(SUPPLIER)
    expect(saved.body.missing).toEqual([])
    expect(saved.body.updatedBy).toBe('Platform Owner')
    const [entry] = await auditOf('billing.settings_changed')
    expect(entry!.actor_id).toBe(p.ownerId)
    expect(entry!.before).toBeNull()
    expect(entry!.after).toMatchObject({
      legalName: SUPPLIER.legalName,
      gstin: SUPPLIER.gstin,
      bankAccountNumber: '••••1234',
    })
    expect(JSON.stringify(entry)).not.toContain(SUPPLIER.bankAccountNumber)
    // Saving the same again writes nothing more.
    await saveSupplier(p.owner, SUPPLIER)
    expect((await auditOf('billing.settings_changed')).length).toBe(1)
    // One field changed: the audit holds just that field, before and after.
    await saveSupplier(p.owner, { ...SUPPLIER, graceDays: 10 })
    await saveSupplier(p.owner, SUPPLIER)
    const entries = await auditOf('billing.settings_changed')
    expect(entries.length).toBe(3)
    expect(entries[1]).toMatchObject({ before: { graceDays: 7 }, after: { graceDays: 10 } })
  })

  it('a draft prepared before the details changed can’t be issued: it must be prepared and read again', async () => {
    // The job's drafts were built without a supplier, so they no longer match what would be issued.
    const view = await monthView(p.owner)
    expect(rowOf(view.body, h.a.id)).toMatchObject({ state: 'needs_draft', draftChanged: true, draft: null })
    const stale = await draft(p.owner, h.a.id)
    expect(stale.body.preparedAt).toBeNull()
    const refused = await issue(p.owner, h.a.id, stale.body.contentHash)
    expect(refused.status).toBe(409)
    expect(refused.body.error?.details).toMatchObject({ draftChanged: true })
    expect(await count('billing_invoices')).toBe(0)
  })
})

describe('the GST invoice', () => {
  it('within the state: CGST + SGST on every line, a part first month charged by the day', async () => {
    const prepared = await prepare(p.owner)
    expect(prepared.status).toBe(200)
    expect(rowOf(prepared.body, h.a.id)).toMatchObject({
      state: 'draft',
      draft: { blockers: [], taxablePaise: 633_459, totalPaise: 747_483 },
    })
    const d = (await draft(p.owner, h.a.id)).body
    expect(d.preparedBy).toBe('Platform Owner')
    expect(d.blockers).toEqual([])
    expect(d.document).toMatchObject({
      regime: 'intra_state',
      revision: 1,
      placeOfSupply: { state: 'Karnataka', code: '29' },
      supplier: { name: SUPPLIER.legalName, gstin: SUPPLIER.gstin, stateCode: '29', pan: 'ZZZZZ9999Z' },
      buyer: { name: 'Auth School A', gstin: GSTIN_A, stateCode: '29' },
      bank: { accountNumber: SUPPLIER.bankAccountNumber, ifsc: SUPPLIER.bankIfsc },
      trace: { month: '2026-09', priceSource: 'recorded', usageBilledPaise: 126, messageLogBilledPaise: 126 },
    })
    // 19 of 30 days of ₹10,000 = ₹6,333.33; CGST and SGST 9% each = ₹570.00 (569.9997 rounded).
    expect(
      d.document.lines.map((l) => [
        l.kind,
        l.channel,
        l.sac,
        l.taxablePaise,
        l.cgstPaise,
        l.sgstPaise,
        l.igstPaise,
        l.totalPaise,
      ]),
    ).toEqual([
      ['subscription', null, '998314', 633_333, 57_000, 57_000, 0, 747_333],
      ['messaging', 'sms', '998413', 30, 3, 3, 0, 36],
      ['messaging', 'whatsapp', '998413', 96, 9, 9, 0, 114],
    ])
    expect(d.document.lines[0]).toMatchObject({
      coverFrom: '2026-09-12',
      coverTo: '2026-09-30',
      detail: { billedDays: 19, daysInMonth: 30 },
    })
    expect(d.document.totals).toEqual({
      taxablePaise: 633_459,
      cgstPaise: 57_012,
      sgstPaise: 57_012,
      igstPaise: 0,
      totalPaise: 747_483,
    })
    expect(d.document.amountInWords).toBe('Rupees seven thousand four hundred seventy-four and paise eighty-three only')
    expect(d.document.notes.join(' ')).toMatch(/Place of supply: Karnataka \(29\)/)
    expect(d.document.notes.join(' ')).toMatch(/A part month is charged by the day/)
  })

  it('between states: IGST, to a school with no GSTIN, for the whole month', async () => {
    const d = (await draft(p.owner, h.b.id)).body
    expect(d.blockers).toEqual([])
    expect(d.document).toMatchObject({
      regime: 'inter_state',
      placeOfSupply: { state: 'Maharashtra', code: '27' },
      buyer: { gstin: null, stateCode: '27' },
    })
    expect(d.document.lines.map((l) => [l.kind, l.taxablePaise, l.cgstPaise, l.sgstPaise, l.igstPaise])).toEqual([
      ['subscription', 1_000_000, 0, 0, 180_000],
      ['messaging', 60, 0, 0, 11],
    ])
    expect(d.document.totals).toEqual({
      taxablePaise: 1_000_060,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 180_011,
      totalPaise: 1_180_071,
    })
    expect(d.document.notes.join(' ')).toMatch(/no GSTIN on record/)
  })

  it('an annual prepay school is invoiced 12 months less its discount, once', async () => {
    const d = (await draft(p.owner, annual)).body
    expect(d.document.lines).toHaveLength(1)
    expect(d.document.lines[0]).toMatchObject({
      kind: 'subscription',
      taxablePaise: 10_800_000,
      cgstPaise: 972_000,
      sgstPaise: 972_000,
      coverFrom: '2026-09-01',
      coverTo: '2027-08-31',
      detail: { plan: 'annual', grossPaise: 12_000_000, discountPct: 10 },
    })
  })

  it('the demo school and a school whose billing has not started are never drafted', async () => {
    const view = (await monthView(p.owner)).body
    expect(rowOf(view, h.c.id)).toMatchObject({ state: 'not_billable', notBillable: 'demo', draft: null })
    expect(rowOf(view, later)).toMatchObject({ state: 'not_billable', notBillable: 'not_started', draft: null })
    expect((await draft(p.owner, h.c.id)).status).toBe(409)
    expect((await issue(p.owner, h.c.id, 'a'.repeat(64))).status).toBe(409)
    expect((await issue(p.owner, later, 'a'.repeat(64))).status).toBe(409)
    expect(await count('billing_invoice_drafts')).toBe(3)
  })

  it('a bad GSTIN on the school blocks its invoice until it is corrected', async () => {
    await h.db.pool.query(`UPDATE schools SET gstin = '29AAAPL1234C1ZB' WHERE id = $1`, [h.a.id])
    const d = (await draft(p.owner, h.a.id)).body
    expect(d.blockers.join(' ')).toMatch(/The school’s GSTIN: .*check digit/)
    await prepare(p.owner)
    const refused = await issue(p.owner, h.a.id, (await draft(p.owner, h.a.id)).body.contentHash)
    expect(refused.status).toBe(409)
    expect(await count('billing_invoices')).toBe(0)
    await h.db.pool.query(`UPDATE schools SET gstin = $2 WHERE id = $1`, [h.a.id, GSTIN_A])
    await prepare(p.owner)
  })
})

describe('issuing', () => {
  it('needs exactly the draft that was reviewed', async () => {
    const d = (await draft(p.owner, h.a.id)).body
    const wrong = await issue(p.owner, h.a.id, 'b'.repeat(64))
    expect(wrong.status).toBe(409)
    expect(wrong.body.error?.details).toMatchObject({ draftChanged: true })
    // The school's address changes after the draft was read: the old draft no longer stands.
    await h.db.pool.query(`UPDATE schools SET address = '14 Temple Road' WHERE id = $1`, [h.a.id])
    const stale = await issue(p.owner, h.a.id, d.contentHash)
    expect(stale.status).toBe(409)
    expect(stale.body.error?.details).toMatchObject({ draftChanged: true })
    await h.db.pool.query(`UPDATE schools SET address = '12 Temple Road' WHERE id = $1`, [h.a.id])
    expect(await count('billing_invoices')).toBe(0)
    expect(await series('invoice')).toBeNull()
  })

  it('gives the first number of the financial year, freezes the document and audits it', async () => {
    const d = (await draft(p.owner, h.a.id)).body
    const done = await issue(p.owner, h.a.id, d.contentHash)
    expect(done.status, JSON.stringify(done.body)).toBe(201)
    issued.a = done.body.summary.id
    expect(done.body.summary).toMatchObject({
      invoiceNo: 'INV/26-27/00001',
      month: '2026-09',
      revision: 1,
      issuedOn: '2026-10-02',
      dueOn: '2026-10-17',
      taxablePaise: 633_459,
      taxPaise: 114_024,
      totalPaise: 747_483,
      balance: {
        standing: 'unpaid',
        outstandingPaise: 747_483,
        paidPaise: 0,
        creditedPaise: 0,
        graceEndsOn: '2026-10-24',
      },
    })
    expect(done.body.issuedBy).toBe('Platform Owner')
    // What was issued is what was reviewed.
    expect(done.body.document.lines.map((l) => ({ ...l, id: null }))).toEqual(d.document.lines)
    expect(done.body.document.totals).toEqual({ ...d.document.totals })
    expect(done.body.document.supplier).toEqual(d.document.supplier)
    expect(done.body.document.buyer).toEqual(d.document.buyer)
    expect(done.body.document.amountInWords).toBe(
      'Rupees seven thousand four hundred seventy-four and paise eighty-three only',
    )
    expect(await series('invoice')).toBe(2)
    expect(await count('billing_invoice_drafts')).toBe(2)
    const [entry] = await auditOf('billing.invoice_issued')
    expect(entry).toMatchObject({
      actor_id: p.ownerId,
      school_id: h.a.id,
      after: { invoiceNo: 'INV/26-27/00001', month: '2026-09', totalPaise: 747_483, regime: 'intra_state' },
    })
    const view = (await monthView(p.owner)).body
    expect(rowOf(view, h.a.id)).toMatchObject({ state: 'invoiced', draft: null })
    expect(rowOf(view, h.a.id).invoices.map((i) => i.invoiceNo)).toEqual(['INV/26-27/00001'])
  })

  it('a second issue of the same month is refused, and nothing is billed twice', async () => {
    const again = await issue(p.owner, h.a.id, 'a'.repeat(64))
    expect(again.status).toBe(409)
    expect(again.body.error?.message).toMatch(/already invoiced for 2026-09 \(INV\/26-27\/00001\)/)
    expect((await draft(p.owner, h.a.id)).status).toBe(409)
    // Preparing drafts again doesn't bring one back for an invoiced school.
    await prepare(p.owner)
    expect(await count('billing_invoice_drafts')).toBe(2)
    expect(await count('billing_invoices')).toBe(1)
    expect(await series('invoice')).toBe(2)
  })

  it('concurrent issues: one invoice per school per month, and the numbers stay gapless', async () => {
    const b = (await draft(p.owner, h.b.id)).body
    const y = (await draft(p.owner, annual)).body
    // B's Issue pressed four times at once, and the annual school's twice.
    const replies = await Promise.all([
      issue(p.owner, h.b.id, b.contentHash),
      issue(p.owner, h.b.id, b.contentHash),
      issue(p.owner, annual, y.contentHash),
      issue(p.owner, h.b.id, b.contentHash),
      issue(p.owner, annual, y.contentHash),
      issue(p.owner, h.b.id, b.contentHash),
    ])
    expect(replies.map((r) => r.status).sort()).toEqual([201, 201, 409, 409, 409, 409])
    const ok = replies.filter((r) => r.status === 201).map((r) => r.body.summary)
    expect(ok.map((s) => s.schoolId).sort()).toEqual([h.b.id, annual].sort())
    expect(ok.map((s) => s.invoiceNo).sort()).toEqual(['INV/26-27/00002', 'INV/26-27/00003'])
    issued.b = ok.find((s) => s.schoolId === h.b.id)!.id
    issued.annual = ok.find((s) => s.schoolId === annual)!.id
    const { rows } = await h.db.pool.query<{ seq: number; n: number }>(
      `SELECT seq, count(*) OVER ()::int AS n FROM billing_invoices ORDER BY seq`,
    )
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3])
    expect(await series('invoice')).toBe(4)
    expect((await auditOf('billing.invoice_issued')).length).toBe(3)
    const { rows: perSchool } = await h.db.pool.query(
      `SELECT school_id FROM billing_invoices GROUP BY school_id, period_month HAVING count(*) > 1`,
    )
    expect(perSchool).toEqual([])
  })

  it('a number taken by an issue that then fails is given back: the series has no gap', async () => {
    const failed = await withPlatform(h.platformDb, async (tx) => {
      const { seq, no } = await takeBillingNumber(tx, 'invoice', '2026-27')
      expect([seq, no]).toEqual([4, 'INV/26-27/00004'])
      // The demo school: the database refuses it, and the whole transaction, the number included, rolls back.
      await tx.execute(sql`
        INSERT INTO billing_invoices (id, school_id, period_month, revision, financial_year, seq, invoice_no,
                                      issued_on, issued_at, issued_by, due_on, grace_days, regime,
                                      supplier_state_code, place_of_supply_code, supplier_gstin, particulars,
                                      taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words)
        SELECT gen_random_uuid(), ${h.c.id}, period_month, 1, '2026-27', ${seq}, ${no}, issued_on, issued_at,
               issued_by, due_on, grace_days, regime, supplier_state_code, place_of_supply_code, supplier_gstin,
               particulars, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words
          FROM billing_invoices WHERE id = ${issued.a!}`)
    }).catch((e: unknown) => e)
    expect(pgCode(failed)).toBe('BL001')
    expect(await series('invoice')).toBe(4)
    expect(await count('billing_invoices')).toBe(3)
  })

  it('the list shows every invoice with its standing in words, and filters by it', async () => {
    const all = await p.owner.get<InvoiceList>('/api/platform/billing/invoices')
    expect(all.body.total).toBe(3)
    expect(all.body.invoices.map((i) => i.invoiceNo)).toEqual(['INV/26-27/00003', 'INV/26-27/00002', 'INV/26-27/00001'])
    expect(all.body.totals.outstandingPaise).toBe(all.body.invoices.reduce((n, i) => n + i.totalPaise, 0))
    expect((await p.owner.get<InvoiceList>('/api/platform/billing/invoices?filter=overdue')).body.total).toBe(0)
    expect((await p.owner.get<InvoiceList>('/api/platform/billing/invoices?filter=paid')).body.total).toBe(0)
    const one = await p.owner.get<InvoiceList>(`/api/platform/billing/invoices?school=${h.b.id}&pageSize=1`)
    expect(one.body.invoices.map((i) => i.schoolName)).toEqual(['Auth School B'])
    expect((await invoice(p.owner, '00000000-0000-4000-8000-00000000abcd')).status).toBe(404)
  })
})

describe('an issued invoice never changes', () => {
  const asPlatform = (statement: ReturnType<typeof sql>) =>
    withPlatform(h.platformDb, (tx) => tx.execute(statement)).catch((e: unknown) => e)

  it('platform_app has no UPDATE or DELETE on any issued record', async () => {
    for (const table of APPEND_ONLY) {
      const t = sql.identifier(table)
      expect(pgCode(await asPlatform(sql`DELETE FROM ${t}`)), table).toBe('42501')
      expect(pgCode(await asPlatform(sql`UPDATE ${t} SET id = id`)), table).toBe('42501')
      expect(pgCode(await asPlatform(sql`TRUNCATE ${t}`)), table).toBe('42501')
    }
    expect(pgCode(await asPlatform(sql`UPDATE billing_invoices SET total_paise = 1 WHERE id = ${issued.a!}`))).toBe(
      '42501',
    )
    expect(pgCode(await asPlatform(sql`DELETE FROM billing_number_series`))).toBe('42501')
    expect(pgCode(await asPlatform(sql`UPDATE billing_number_series SET financial_year = '2025-26'`))).toBe('42501')
  })

  it('nor does anyone else: the triggers refuse the owner of the tables and a replica session too', async () => {
    for (const table of APPEND_ONLY) {
      for (const statement of [`UPDATE ${table} SET id = id`, `DELETE FROM ${table}`, `TRUNCATE ${table} CASCADE`]) {
        const error = await h.db.pool.query(statement).catch((e: unknown) => e)
        expect(pgCode(error), statement).toBe('23001')
      }
    }
    const client = await h.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(`SET LOCAL session_replication_role = replica`)
      const error = await client.query(`UPDATE billing_invoices SET total_paise = 1`).catch((e: unknown) => e)
      expect(pgCode(error)).toBe('23001')
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
    const { rows } = await h.db.pool.query(`SELECT total_paise::int AS total FROM billing_invoices WHERE id = $1`, [
      issued.a,
    ])
    expect(rows[0].total).toBe(747_483)
  })

  it('a series only moves one step forward, for every role', async () => {
    expect(pgCode(await asPlatform(sql`UPDATE billing_number_series SET next_value = next_value + 2`))).toBe('23001')
    expect(pgCode(await asPlatform(sql`UPDATE billing_number_series SET next_value = next_value - 1`))).toBe('23001')
    expect(
      pgCode(
        await asPlatform(
          sql`INSERT INTO billing_number_series (series, financial_year, next_value) VALUES ('invoice', '2027-28', 7)`,
        ),
      ),
    ).toBe('23001')
    for (const statement of [
      `UPDATE billing_number_series SET next_value = 1`,
      `DELETE FROM billing_number_series`,
      `TRUNCATE billing_number_series`,
    ]) {
      expect(pgCode(await h.db.pool.query(statement).catch((e: unknown) => e)), statement).toBe('23001')
    }
    expect(await series('invoice')).toBe(4)
  })

  it('a line can’t be added to an issued invoice, and a document’s totals must be the sums of its lines', async () => {
    // An email line nobody was billed for: the closed month says 0, so the database refuses it.
    const extra = await asPlatform(sql`
      INSERT INTO billing_invoice_lines (id, invoice_id, line_no, kind, channel, description, sac, taxable_paise, rate_bp,
                                         cgst_paise, sgst_paise, igst_paise, total_paise)
      VALUES (gen_random_uuid(), ${issued.a!}, 9, 'messaging', 'email', 'slipped in', '998413', 100, 1800, 9, 9, 0, 118)`)
    expect(pgCode(extra)).toBe('BL005')
    // A second subscription line: one per invoice.
    const second = await asPlatform(sql`
      INSERT INTO billing_invoice_lines (id, invoice_id, line_no, kind, description, sac, taxable_paise, rate_bp,
                                         cgst_paise, sgst_paise, igst_paise, total_paise, cover_from, cover_to)
      VALUES (gen_random_uuid(), ${issued.a!}, 9, 'subscription', 'slipped in', '998314', 100, 1800, 9, 9, 0, 118,
              '2026-09-01', '2026-09-02')`)
    expect(pgCode(second)).toBe('23505')
    // The annual school's invoice has no messaging line. One that matches the closed month (0 billed) can't exist
    // (a line is at least a paisa), and a subscription line is taken: its totals can never be changed by an insert.
    // Wrong arithmetic on a line is refused whoever writes it.
    const wrongTax = await asPlatform(sql`
      INSERT INTO billing_invoice_lines (id, invoice_id, line_no, kind, channel, description, sac, taxable_paise, rate_bp,
                                         cgst_paise, sgst_paise, igst_paise, total_paise)
      VALUES (gen_random_uuid(), ${issued.b!}, 9, 'messaging', 'whatsapp', 'wrong tax', '998413', 100, 1800, 9, 9, 0, 118)`)
    expect(pgCode(wrongTax)).toBe('BL005')
    // A credit note with no lines fails when its transaction commits.
    const hollow = await withPlatform(h.platformDb, async (tx) => {
      const { seq, no } = await takeBillingNumber(tx, 'credit_note', '2026-27')
      await tx.execute(sql`
        INSERT INTO billing_credit_notes (id, invoice_id, financial_year, seq, credit_note_no, issued_on, issued_at,
                                          issued_by, reason, taxable_paise, cgst_paise, sgst_paise, igst_paise,
                                          total_paise, amount_in_words, idempotency_key)
        VALUES (gen_random_uuid(), ${issued.a!}, '2026-27', ${seq}, ${no}, '2026-10-02', '2026-10-02T04:30:00Z',
                ${p.ownerId}, 'no lines at all', 100, 9, 9, 0, 118, 'Rupees one and eighteen paise only',
                gen_random_uuid())`)
    }).catch((e: unknown) => e)
    expect(pgCode(hollow)).toBe('BL004')
    expect(await series('credit_note')).toBeNull()
    expect(await count('billing_invoice_lines')).toBe(6)
  })

  it('the database refuses a number that isn’t the series’ own, an invoice for a school that isn’t billed, and an early replacement', async () => {
    const copy = (overrides: {
      school?: string
      seq?: number
      no?: string
      revision?: number
      replaces?: string | null
      month?: string
    }) =>
      asPlatform(sql`
        INSERT INTO billing_invoices (id, school_id, period_month, revision, replaces_invoice_id, financial_year, seq,
                                      invoice_no, issued_on, issued_at, issued_by, due_on, grace_days, regime,
                                      supplier_state_code, place_of_supply_code, supplier_gstin, buyer_gstin, particulars,
                                      taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words)
        SELECT gen_random_uuid(), ${overrides.school ?? h.a.id}, period_month, ${overrides.revision ?? 1},
               ${overrides.replaces ?? null}, financial_year, ${overrides.seq ?? 4}, ${overrides.no ?? 'INV/26-27/00004'},
               issued_on, issued_at, issued_by, due_on, grace_days, regime, supplier_state_code, place_of_supply_code,
               supplier_gstin, buyer_gstin, particulars, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise,
               amount_in_words
          FROM billing_invoices WHERE id = ${issued.a!}`)
    // Not taken from the series (its next number is still 4, not 5).
    expect(pgCode(await copy({ revision: 2, replaces: issued.a! }))).toBe('BL002')
    expect(pgCode(await copy({ seq: 9, no: 'INV/26-27/00009', revision: 2, replaces: issued.a! }))).toBe('BL002')
    expect(pgCode(await copy({ seq: 4, no: 'INV/26-27/4', revision: 2, replaces: issued.a! }))).toBe('BL002')
    expect(pgCode(await copy({ school: h.c.id }))).toBe('BL001')
    expect(pgCode(await copy({ school: later }))).toBe('BL001')
    // A replacement while the first invoice stands (number taken properly, in the same transaction).
    const early = await withPlatform(h.platformDb, async (tx) => {
      const { seq, no } = await takeBillingNumber(tx, 'invoice', '2026-27')
      await tx.execute(sql`
        INSERT INTO billing_invoices (id, school_id, period_month, revision, replaces_invoice_id, financial_year, seq,
                                      invoice_no, issued_on, issued_at, issued_by, due_on, grace_days, regime,
                                      supplier_state_code, place_of_supply_code, supplier_gstin, buyer_gstin, particulars,
                                      taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words)
        SELECT gen_random_uuid(), school_id, period_month, 2, id, financial_year, ${seq}, ${no}, issued_on, issued_at,
               issued_by, due_on, grace_days, regime, supplier_state_code, place_of_supply_code, supplier_gstin,
               buyer_gstin, particulars, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words
          FROM billing_invoices WHERE id = ${issued.a!}`)
    }).catch((e: unknown) => e)
    expect(pgCode(early)).toBe('BL003')
    // The same school and month again as revision 1: the UNIQUE.
    const twice = await withPlatform(h.platformDb, async (tx) => {
      const { seq, no } = await takeBillingNumber(tx, 'invoice', '2026-27')
      await tx.execute(sql`
        INSERT INTO billing_invoices (id, school_id, period_month, revision, financial_year, seq, invoice_no, issued_on,
                                      issued_at, issued_by, due_on, grace_days, regime, supplier_state_code,
                                      place_of_supply_code, supplier_gstin, buyer_gstin, particulars, taxable_paise,
                                      cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words)
        SELECT gen_random_uuid(), school_id, period_month, 1, financial_year, ${seq}, ${no}, issued_on, issued_at,
               issued_by, due_on, grace_days, regime, supplier_state_code, place_of_supply_code, supplier_gstin,
               buyer_gstin, particulars, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words
          FROM billing_invoices WHERE id = ${issued.a!}`)
    }).catch((e: unknown) => e)
    expect(pgCode(twice)).toBe('23505')
    expect(await series('invoice')).toBe(4)
    expect(await count('billing_invoices')).toBe(3)
  })

  it('later changes to the school or the supplier leave the issued invoice as it was', async () => {
    await h.db.pool.query(`UPDATE schools SET name = 'Renamed School A', address = 'Somewhere else' WHERE id = $1`, [
      h.a.id,
    ])
    await saveSupplier(p.owner, { ...SUPPLIER, legalName: 'Another Name Private Limited' })
    const view = (await invoice(p.owner, issued.a!)).body
    expect(view.document.buyer).toMatchObject({ name: 'Auth School A', address: '12 Temple Road' })
    expect(view.document.supplier.name).toBe(SUPPLIER.legalName)
    await h.db.pool.query(`UPDATE schools SET name = 'Auth School A', address = '12 Temple Road' WHERE id = $1`, [
      h.a.id,
    ])
    await saveSupplier(p.owner, SUPPLIER)
  })
})

describe('payments', () => {
  const base = { paidOn: '2026-10-02', mode: 'bank_transfer', reference: 'UTR0001' }

  it('are checked: the amount, the date and the reference', async () => {
    const id = issued.a!
    expect((await pay(p.owner, id, { ...base, amountPaise: 0 })).status).toBe(400)
    expect((await pay(p.owner, id, { ...base, amountPaise: 1.5 })).status).toBe(400)
    expect((await pay(p.owner, id, { ...base, amountPaise: 747_484 })).status).toBe(400)
    expect((await pay(p.owner, id, { ...base, amountPaise: 100, paidOn: '2026-10-03' })).status).toBe(400)
    expect((await pay(p.owner, id, { ...base, amountPaise: 100, paidOn: '2026-10-01' })).status).toBe(400)
    expect((await pay(p.owner, id, { ...base, amountPaise: 100, reference: '  ' })).status).toBe(400)
    expect((await pay(p.owner, id, { ...base, amountPaise: 100, mode: 'card' })).status).toBe(400)
    expect((await pay(p.support, id, { ...base, amountPaise: 100 })).status).toBe(403)
    expect(await count('billing_payments')).toBe(0)
  })

  it('a part payment leaves the invoice Part paid with the rest outstanding, and is audited', async () => {
    const key = idem()
    const part = await pay(p.owner, issued.a!, { ...base, amountPaise: 300_000, note: 'First instalment' }, key)
    expect(part.status, JSON.stringify(part.body)).toBe(200)
    expect(part.body.summary.balance).toMatchObject({
      standing: 'part_paid',
      paidPaise: 300_000,
      outstandingPaise: 447_483,
    })
    expect(part.body.payments).toHaveLength(1)
    expect(part.body.payments[0]).toMatchObject({
      amountPaise: 300_000,
      paidOn: '2026-10-02',
      mode: 'bank_transfer',
      reference: 'UTR0001',
      note: 'First instalment',
      recordedBy: 'Platform Owner',
      reversal: null,
    })
    // The same request again (a retry): still one payment.
    const replay = await pay(p.owner, issued.a!, { ...base, amountPaise: 300_000, note: 'First instalment' }, key)
    expect(replay.status).toBe(200)
    expect(await count('billing_payments')).toBe(1)
    const [entry] = await auditOf('billing.payment_recorded')
    expect(entry).toMatchObject({
      actor_id: p.ownerId,
      school_id: h.a.id,
      before: { invoiceNo: 'INV/26-27/00001', outstandingPaise: 747_483 },
      after: {
        amountPaise: 300_000,
        paidOn: '2026-10-02',
        mode: 'bank_transfer',
        reference: 'UTR0001',
        outstandingPaise: 447_483,
      },
    })
    expect((await auditOf('billing.payment_recorded')).length).toBe(1)
  })

  it('never more than is outstanding, by the API or by direct SQL', async () => {
    const over = await pay(p.owner, issued.a!, { ...base, amountPaise: 447_484, reference: 'UTR0002' })
    expect(over.status).toBe(400)
    expect(over.body.error?.message).toMatch(/Only ₹4,474\.83 is outstanding/)
    const direct = await withPlatform(h.platformDb, (tx) =>
      tx.execute(sql`
        INSERT INTO billing_payments (id, invoice_id, amount_paise, paid_on, mode, reference, recorded_at, recorded_by, idempotency_key)
        VALUES (gen_random_uuid(), ${issued.a!}, 447484, '2026-10-02', 'upi', 'x', '2026-10-02T05:00:00Z', ${p.ownerId}, gen_random_uuid())`),
    ).catch((e: unknown) => e)
    expect(pgCode(direct)).toBe('BL007')
    // Concurrent payments that together exceed the balance: the invoice's lock lets only what fits through.
    const both = await Promise.all([
      pay(p.owner, issued.a!, { ...base, amountPaise: 400_000, reference: 'UTR0003' }),
      pay(p.owner, issued.a!, { ...base, amountPaise: 400_000, reference: 'UTR0004' }),
    ])
    expect(both.map((r) => r.status).sort()).toEqual([200, 400])
    const now = (await invoice(p.owner, issued.a!)).body
    expect(now.summary.balance).toMatchObject({ paidPaise: 700_000, outstandingPaise: 47_483, standing: 'part_paid' })
  })

  it('a payment recorded by mistake is reversed with a reason, never deleted', async () => {
    const view = (await invoice(p.owner, issued.a!)).body
    const wrong = view.payments.find((x) => x.amountPaise === 400_000)!
    expect(
      (await p.owner.post(`/api/platform/billing/payments/${wrong.id}/reversal`, { reason: 'no' }, idem())).status,
    ).toBe(400)
    expect(
      (
        await p.support.post(
          `/api/platform/billing/payments/${wrong.id}/reversal`,
          { reason: 'Recorded against the wrong school' },
          idem(),
        )
      ).status,
    ).toBe(403)
    const reversed = await p.owner.post<InvoiceView>(
      `/api/platform/billing/payments/${wrong.id}/reversal`,
      { reason: 'Recorded against the wrong school' },
      idem(),
    )
    expect(reversed.status).toBe(200)
    expect(reversed.body.summary.balance).toMatchObject({ paidPaise: 300_000, outstandingPaise: 447_483 })
    expect(reversed.body.payments.find((x) => x.id === wrong.id)!.reversal).toMatchObject({
      reason: 'Recorded against the wrong school',
      reversedBy: 'Platform Owner',
    })
    // Again: nothing more.
    await p.owner.post(
      `/api/platform/billing/payments/${wrong.id}/reversal`,
      { reason: 'Recorded against the wrong school' },
      idem(),
    )
    expect(await count('billing_payment_reversals')).toBe(1)
    expect(await count('billing_payments')).toBe(2)
    expect((await auditOf('billing.payment_reversed'))[0]).toMatchObject({
      reason: 'Recorded against the wrong school',
      after: { amountPaise: 400_000 },
    })
  })

  it('paying the rest makes it Paid, and then nothing more can be recorded', async () => {
    const rest = await pay(p.owner, issued.a!, { ...base, amountPaise: 447_483, mode: 'upi', reference: 'UPI-77' })
    expect(rest.status).toBe(200)
    expect(rest.body.summary.balance).toMatchObject({ standing: 'paid', outstandingPaise: 0, paidPaise: 747_483 })
    const more = await pay(p.owner, issued.a!, { ...base, amountPaise: 1, reference: 'UTR0009' })
    expect(more.status).toBe(409)
    expect(
      (await p.owner.get<InvoiceList>('/api/platform/billing/invoices?filter=paid')).body.invoices.map(
        (i) => i.invoiceNo,
      ),
    ).toEqual(['INV/26-27/00001'])
    expect((await p.owner.get<InvoiceList>('/api/platform/billing/invoices?filter=outstanding')).body.total).toBe(2)
  })
})

describe('credit notes', () => {
  it('a part credit of one line carries that line’s tax, from its own gapless series', async () => {
    const view = (await invoice(p.owner, issued.b!)).body
    const subscription = view.document.lines.find((l) => l.kind === 'subscription')!
    expect((await credit(p.owner, issued.b!, { reason: 'ok' })).status).toBe(400)
    expect((await credit(p.support, issued.b!, { reason: 'Two days of downtime' })).status).toBe(403)
    expect(
      (
        await credit(p.owner, issued.b!, {
          reason: 'Too much',
          lines: [{ lineId: subscription.id, taxablePaise: 1_000_001 }],
        })
      ).status,
    ).toBe(400)
    expect(
      (await credit(p.owner, issued.b!, { reason: 'Not this invoice', lines: [{ lineId: uuidv7(), taxablePaise: 1 }] }))
        .status,
    ).toBe(400)
    expect(await series('credit_note')).toBeNull()
    const key = idem()
    const body = { reason: 'Two days of downtime', lines: [{ lineId: subscription.id, taxablePaise: 66_667 }] }
    const done = await credit(p.owner, issued.b!, body, key)
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(done.body.creditNotes).toHaveLength(1)
    // IGST 18% of ₹666.67 = ₹120.0006 → ₹120.00
    expect(done.body.creditNotes[0]).toMatchObject({
      creditNoteNo: 'CRN/26-27/00001',
      invoiceNo: 'INV/26-27/00002',
      issuedOn: '2026-10-02',
      reason: 'Two days of downtime',
      regime: 'inter_state',
      totals: { taxablePaise: 66_667, cgstPaise: 0, sgstPaise: 0, igstPaise: 12_000, totalPaise: 78_667 },
      amountInWords: 'Rupees seven hundred eighty-six and paise sixty-seven only',
    })
    expect(done.body.summary.balance).toMatchObject({
      creditedPaise: 78_667,
      netPaise: 1_180_071 - 78_667,
      outstandingPaise: 1_101_404,
      standing: 'unpaid',
    })
    expect(done.body.creditedByLine[subscription.id!]).toMatchObject({ taxablePaise: 66_667, igstPaise: 12_000 })
    // A retry with the same key: still one credit note.
    expect((await credit(p.owner, issued.b!, body, key)).status).toBe(200)
    expect(await count('billing_credit_notes')).toBe(1)
    expect(await series('credit_note')).toBe(2)
    const note = await p.owner.get<Record<string, unknown>>(
      `/api/platform/billing/credit-notes/${done.body.creditNotes[0]!.id}`,
    )
    expect(note.status).toBe(200)
    expect(note.body).toMatchObject({
      creditNoteNo: 'CRN/26-27/00001',
      supplier: { gstin: SUPPLIER.gstin },
      buyer: { name: 'Auth School B' },
    })
    expect((await auditOf('billing.credit_note_issued'))[0]).toMatchObject({
      school_id: h.b.id,
      reason: 'Two days of downtime',
      after: { creditNoteNo: 'CRN/26-27/00001', invoiceNo: 'INV/26-27/00002', totalPaise: 78_667, full: false },
    })
  })

  it('concurrent credit notes keep their numbers gapless and never credit more than a line has', async () => {
    const a = (await invoice(p.owner, issued.annual!)).body
    const line = a.document.lines[0]!
    // Eight credits of ₹20,000 at once on a line of ₹1,08,000: five fit, three are refused.
    const replies = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        credit(p.owner, issued.annual!, {
          reason: `Goodwill credit ${i + 1}`,
          lines: [{ lineId: line.id, taxablePaise: 2_000_000 }],
        }),
      ),
    )
    expect(replies.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 400, 400, 400])
    const { rows } = await h.db.pool.query<{ seq: number }>(`SELECT seq FROM billing_credit_notes ORDER BY seq`)
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6])
    expect(await series('credit_note')).toBe(7)
    const now = (await invoice(p.owner, issued.annual!)).body
    expect(now.creditedByLine[line.id!]).toMatchObject({
      taxablePaise: 10_000_000,
      cgstPaise: 900_000,
      sgstPaise: 900_000,
    })
    // More than is left, by direct SQL: the database's own check.
    const direct = await withPlatform(h.platformDb, async (tx) => {
      const { seq, no } = await takeBillingNumber(tx, 'credit_note', '2026-27')
      const id = uuidv7()
      await tx.execute(sql`
        INSERT INTO billing_credit_notes (id, invoice_id, financial_year, seq, credit_note_no, issued_on, issued_at,
                                          issued_by, reason, taxable_paise, cgst_paise, sgst_paise, igst_paise,
                                          total_paise, amount_in_words, idempotency_key)
        VALUES (${id}, ${issued.annual!}, '2026-27', ${seq}, ${no}, '2026-10-02', '2026-10-02T04:30:00Z', ${p.ownerId},
                'more than is left', 900000, 81000, 81000, 0, 1062000, 'Rupees ten thousand six hundred twenty only',
                gen_random_uuid())`)
      await tx.execute(sql`
        INSERT INTO billing_credit_note_lines (id, credit_note_id, invoice_line_id, taxable_paise, cgst_paise, sgst_paise,
                                               igst_paise, total_paise)
        VALUES (gen_random_uuid(), ${id}, ${line.id}, 900000, 81000, 81000, 0, 1062000)`)
    }).catch((e: unknown) => e)
    expect(pgCode(direct)).toBe('BL006')
    expect(await series('credit_note')).toBe(7)
  })

  it('a full credit reverses the invoice to the paisa; then nothing is left to credit', async () => {
    const before = (await invoice(p.owner, issued.b!)).body
    const full = await credit(p.owner, issued.b!, { reason: 'Invoiced with the wrong details; to be reissued' })
    expect(full.status, JSON.stringify(full.body)).toBe(200)
    expect(full.body.creditNotes).toHaveLength(2)
    const sum = (pick: (t: InvoiceView['document']['totals']) => number) =>
      full.body.creditNotes.reduce((n, c) => n + pick(c.totals), 0)
    expect(sum((t) => t.taxablePaise)).toBe(before.document.totals.taxablePaise)
    expect(sum((t) => t.igstPaise)).toBe(before.document.totals.igstPaise)
    expect(sum((t) => t.totalPaise)).toBe(before.document.totals.totalPaise)
    // What was left on the subscription line: ₹9,333.33 and exactly the IGST left (₹1,680.00), not a fresh rounding.
    expect(full.body.creditNotes[1]!.lines.map((l) => [l.taxablePaise, l.igstPaise])).toEqual([
      [933_333, 168_000],
      [60, 11],
    ])
    expect(full.body.summary.balance).toMatchObject({
      standing: 'credited',
      netPaise: 0,
      outstandingPaise: 0,
      creditDuePaise: 0,
    })
    expect((await auditOf('billing.credit_note_issued')).at(-1)).toMatchObject({
      after: { full: true, creditedPaise: 1_180_071 },
    })
    const again = await credit(p.owner, issued.b!, { reason: 'Nothing is left to credit' })
    expect(again.status).toBe(409)
    expect(
      (await pay(p.owner, issued.b!, { amountPaise: 1, paidOn: '2026-10-02', mode: 'upi', reference: 'x' })).status,
    ).toBe(409)
  })

  it('a credit note on a paid invoice leaves a credit due to the school', async () => {
    const view = (await invoice(p.owner, issued.a!)).body
    const sms = view.document.lines.find((l) => l.channel === 'sms')!
    const done = await credit(p.owner, issued.a!, {
      reason: 'SMS billed in error',
      lines: [{ lineId: sms.id, taxablePaise: 30 }],
    })
    expect(done.status).toBe(200)
    expect(done.body.creditNotes.at(-1)!.totals).toEqual({
      taxablePaise: 30,
      cgstPaise: 3,
      sgstPaise: 3,
      igstPaise: 0,
      totalPaise: 36,
    })
    expect(done.body.summary.balance).toMatchObject({ standing: 'paid', outstandingPaise: 0, creditDuePaise: 36 })
  })

  it('once credited in full, the month can be invoiced again as a new revision with a new number', async () => {
    const view = (await prepare(p.owner)).body
    expect(rowOf(view, h.b.id).state).toBe('draft')
    expect(rowOf(view, h.b.id).invoices).toHaveLength(1)
    // A and the annual school stand (not credited in full): no new draft for them.
    expect(rowOf(view, h.a.id).state).toBe('invoiced')
    expect(rowOf(view, annual).state).toBe('invoiced')
    const d = (await draft(p.owner, h.b.id)).body
    expect(d.document).toMatchObject({ revision: 2, replacesInvoiceNo: 'INV/26-27/00002' })
    expect(d.document.notes.join(' ')).toMatch(/replaces INV\/26-27\/00002, which was credited in full/)
    const done = await issue(p.owner, h.b.id, d.contentHash)
    expect(done.status, JSON.stringify(done.body)).toBe(201)
    expect(done.body.summary).toMatchObject({ invoiceNo: 'INV/26-27/00004', revision: 2, totalPaise: 1_180_071 })
    issued.b2 = done.body.summary.id
    expect((await issue(p.owner, h.b.id, d.contentHash)).status).toBe(409)
    expect(await series('invoice')).toBe(5)
    const { rows } = await h.db.pool.query<{ seq: number }>(`SELECT seq FROM billing_invoices ORDER BY seq`)
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4])
  })
})

describe('the school’s billing profile', () => {
  it('an owner sets the plan, the price, the discount, the billing email and the GSTIN; audited', async () => {
    const bad = await saveProfile(p.owner, h.b.id, {
      plan: 'monthly',
      monthlyPricePaise: 1_000_000,
      annualDiscountPct: 0,
      billingEmail: 'nope',
      gstin: null,
    })
    expect(bad.status).toBe(400)
    const wrongState = await saveProfile(p.owner, h.b.id, {
      plan: 'monthly',
      monthlyPricePaise: 1_000_000,
      annualDiscountPct: 0,
      billingEmail: null,
      gstin: GSTIN_A,
    })
    expect(wrongState.status).toBe(400)
    expect(wrongState.body.error?.message).toMatch(/registered in Karnataka \(29\), not Maharashtra \(27\)/)
    const saved = await saveProfile(p.owner, h.b.id, {
      plan: 'monthly',
      monthlyPricePaise: 1_000_000,
      annualDiscountPct: 15,
      billingEmail: ' Accounts@School-B.example ',
      gstin: null,
    })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    // A discount belongs to the annual plan only.
    expect(saved.body).toMatchObject({
      plan: 'monthly',
      annualDiscountPct: 0,
      billingEmail: 'accounts@school-b.example',
      billable: true,
      billingStartsOn: '2026-09-01',
    })
    expect((await auditOf('billing.school_plan_changed'))[0]).toMatchObject({
      school_id: h.b.id,
      before: { billingEmail: null },
      // Masked in the audit, like every other recipient.
      after: { billingEmail: 'a•••@school-b.example' },
    })
    const demo = await saveProfile(p.owner, h.c.id, {
      plan: 'monthly',
      monthlyPricePaise: 1_000_000,
      annualDiscountPct: 0,
      billingEmail: null,
      gstin: null,
    })
    expect(demo.status).toBe(409)
    // The issued invoices are untouched by a later price change.
    await saveProfile(p.owner, h.a.id, {
      plan: 'monthly',
      monthlyPricePaise: 1_200_000,
      annualDiscountPct: 0,
      billingEmail: null,
      gstin: GSTIN_A,
    })
    expect((await invoice(p.owner, issued.a!)).body.summary.totalPaise).toBe(747_483)
  })
})

describe('sending an invoice and reminders', () => {
  it('needs a billing email, goes through the message gateway, and is never billed to the school', async () => {
    const none = await notice(p.owner, issued.a!, 'invoice')
    expect(none.status).toBe(409)
    expect(none.body.error?.details).toMatchObject({ billingEmailMissing: true })
    expect((await notice(p.support, issued.b2!, 'invoice')).status).toBe(403)
    h.runtime.deps.auth.outbox?.clear()
    const sent = await notice(p.owner, issued.b2!, 'invoice')
    expect(sent.status, JSON.stringify(sent.body)).toBe(200)
    expect(sent.body.notices).toHaveLength(1)
    expect(sent.body.notices[0]).toMatchObject({
      kind: 'invoice',
      status: 'delivered',
      // The tests' email transport is the logging stub: handed over, but nothing reached the school.
      live: false,
      recipientMasked: 'a•••@school-b.example',
      sentBy: 'Platform Owner',
    })
    const mail = h.runtime.deps.auth.outbox?.latest('accounts@school-b.example')
    expect(mail).toMatchObject({ channel: 'email', purpose: 'platform_invoice' })
    expect(mail!.title).toBe('Invoice INV/26-27/00004 for September 2026: ₹11,800.71')
    expect(mail!.text).toContain(
      'Tax invoice INV/26-27/00004 from Example Supplier Private Limited (GSTIN 29ZZZZZ9999Z1Z4)',
    )
    expect(mail!.text).toContain('IGST 18%: ₹1,800.11')
    expect(mail!.text).toContain('Outstanding: ₹11,800.71')
    expect(mail!.text).toContain('account 000000001234, IFSC XXXX0000000')
    const { rows } = await h.db.pool.query(
      `SELECT channel, status, billed_paise::int AS billed, markup_pct, recipient_masked FROM message_log
        WHERE school_id = $1 AND purpose = 'platform_invoice'`,
      [h.b.id],
    )
    expect(rows).toEqual([
      { channel: 'email', status: 'delivered', billed: 0, markup_pct: null, recipient_masked: 'a•••@school-b.example' },
    ])
    expect((await auditOf('billing.invoice_sent'))[0]).toMatchObject({
      school_id: h.b.id,
      after: { invoiceNo: 'INV/26-27/00004', status: 'delivered', recipient: 'a•••@school-b.example' },
    })
    expect(JSON.stringify(await auditOf('billing.invoice_sent'))).not.toContain('accounts@school-b.example')
  })

  it('a reminder says what is outstanding, and is refused when nothing is', async () => {
    const reminder = await notice(p.owner, issued.b2!, 'reminder')
    expect(reminder.status).toBe(200)
    const mail = h.runtime.deps.auth.outbox?.latest('accounts@school-b.example')
    expect(mail!.title).toBe('Reminder: invoice INV/26-27/00004 for September 2026, ₹11,800.71 outstanding')
    expect(mail!.text).toContain('It is due on 17 Oct 2026.')
    await saveProfile(p.owner, h.a.id, {
      plan: 'monthly',
      monthlyPricePaise: 1_000_000,
      annualDiscountPct: 0,
      billingEmail: 'office@school-a.example',
      gstin: GSTIN_A,
    })
    const paid = await notice(p.owner, issued.a!, 'reminder')
    expect(paid.status).toBe(409)
    expect(paid.body.error?.message).toMatch(/Nothing is outstanding/)
    expect((await auditOf('billing.reminder_sent')).length).toBe(1)
  })
})

describe('overdue, the grace period and Suspend', () => {
  const ctx = (now: Date) => ({ platformUserId: p.ownerId, requestId: 'test', now })
  const REMINDER_ID = '00000000-0000-7000-8000-00000000beef'

  it('nothing suspends a school by itself, and the owner can’t either until the invoice allows it', async () => {
    const view = (await invoice(p.owner, issued.b2!)).body
    expect(view.suspendBlockers).toEqual([
      'The grace period runs until the end of 2026-10-24.',
      'Send a reminder after the due date first.',
    ])
    const refused = await p.owner.post<Failure>(
      `/api/platform/billing/invoices/${issued.b2!}/suspend-school`,
      { confirm: 'INV/26-27/00004' },
      idem(),
    )
    expect(refused.status).toBe(409)
    expect(
      (
        await p.support.post(
          `/api/platform/billing/invoices/${issued.b2!}/suspend-school`,
          { confirm: 'INV/26-27/00004' },
          idem(),
        )
      ).status,
    ).toBe(403)
    const wrong = await p.owner.post(
      `/api/platform/billing/invoices/${issued.b2!}/suspend-school`,
      { confirm: 'INV/26-27/00001' },
      idem(),
    )
    expect(wrong.status).toBe(400)
    const { rows } = await h.db.pool.query(`SELECT lifecycle_state FROM schools WHERE id = $1`, [h.b.id])
    expect(rows[0].lifecycle_state).toBe('live')
  })

  it('the day after the due date it is Overdue; after the grace period, with a reminder sent, the owner may suspend', async () => {
    const overdue = new Date('2026-10-18T04:30:00.000Z')
    const afterGrace = new Date('2026-10-25T04:30:00.000Z')
    const onDue = await withPlatform(h.platformDb, (tx) =>
      invoiceView(tx, issued.b2!, new Date('2026-10-17T04:30:00.000Z')),
    )
    expect(onDue.summary.balance).toMatchObject({ standing: 'unpaid', daysOverdue: 0 })
    const late = await withPlatform(h.platformDb, (tx) => invoiceView(tx, issued.b2!, overdue))
    expect(late.summary.balance).toMatchObject({ standing: 'overdue', daysOverdue: 1, graceOver: false })
    // Grace over, but the only reminder went out before the due date.
    const unreminded = await withPlatform(h.platformDb, (tx) => invoiceView(tx, issued.b2!, afterGrace))
    expect(unreminded.summary.balance).toMatchObject({ standing: 'overdue', daysOverdue: 8, graceOver: true })
    expect(unreminded.suspendBlockers).toEqual(['Send a reminder after the due date first.'])
    const blocked = await withPlatform(h.platformDb, (tx) =>
      suspendForInvoice(tx, { ...ctx(afterGrace), invoiceId: issued.b2!, confirm: 'INV/26-27/00004' }),
    ).catch((e: unknown) => e)
    expect((blocked as { code?: string }).code).toBe('conflict')
    // A reminder after the due date, through the same door as the button.
    const plan = await withPlatform(h.platformDb, (tx) =>
      planInvoiceNotice(tx, { invoiceId: issued.b2!, kind: 'reminder', platformUserId: p.ownerId, now: overdue }),
    )
    expect(plan.message.text).toContain('It was due on 17 Oct 2026 and is 1 day overdue.')
    await withPlatform(h.platformDb, (tx) =>
      recordInvoiceNotice(tx, {
        ...ctx(overdue),
        invoiceId: issued.b2!,
        kind: 'reminder',
        to: plan.to,
        status: 'delivered',
        live: false,
        noticeId: REMINDER_ID,
      }),
    )
    // Recorded again under the same id (a retry whose first answer was lost): still one notice, one audit entry.
    await withPlatform(h.platformDb, (tx) =>
      recordInvoiceNotice(tx, {
        ...ctx(overdue),
        invoiceId: issued.b2!,
        kind: 'reminder',
        to: plan.to,
        status: 'delivered',
        live: false,
        noticeId: REMINDER_ID,
      }),
    )
    expect(await count('billing_notices')).toBe(3)
    expect((await auditOf('billing.reminder_sent')).length).toBe(2)
    const ready = await withPlatform(h.platformDb, (tx) => invoiceView(tx, issued.b2!, afterGrace))
    expect(ready.suspendBlockers).toEqual([])
    // The reminder was only logged (no email provider): the owner has to vouch for having contacted the school.
    expect(ready.suspendNeedsContactConfirmed).toBe(true)
    const unvouched = await withPlatform(h.platformDb, (tx) =>
      suspendForInvoice(tx, { ...ctx(afterGrace), invoiceId: issued.b2!, confirm: 'INV/26-27/00004' }),
    ).catch((e: unknown) => e)
    expect(unvouched).toMatchObject({ code: 'conflict', details: { contactConfirmationNeeded: true } })
    // Support can't, even now.
    const { rows: support } = await h.db.pool.query<{ id: string }>(
      `SELECT id FROM platform_users WHERE role = 'support'`,
    )
    const notOwner = await withPlatform(h.platformDb, (tx) =>
      suspendForInvoice(tx, {
        ...ctx(afterGrace),
        platformUserId: support[0]!.id,
        invoiceId: issued.b2!,
        confirm: 'INV/26-27/00004',
      }),
    ).catch((e: unknown) => e)
    expect((notOwner as { code?: string }).code).toBe('forbidden')
    const done = await withPlatform(h.platformDb, (tx) =>
      suspendForInvoice(tx, {
        ...ctx(afterGrace),
        invoiceId: issued.b2!,
        confirm: 'INV/26-27/00004',
        contactConfirmed: true,
      }),
    )
    expect(done.school.lifecycleState).toBe('suspended')
    expect(done.suspendBlockers).toContain('The school is Suspended, not Live.')
    const { rows } = await h.db.pool.query<{ reason: string; after: { state: string } }>(
      `SELECT reason, after FROM platform_audit WHERE action = 'school.lifecycle_changed' AND school_id = $1`,
      [h.b.id],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]!.reason).toBe(
      'Unpaid invoice INV/26-27/00004: ₹11,800.71 outstanding, due 17 Oct 2026, grace period ended 24 Oct 2026. The reminder was only logged (no email provider); the owner confirmed having contacted the school.',
    )
    // A suspended school still owes, and can still be sent its invoice and pay.
    const paid = await pay(p.owner, issued.b2!, {
      amountPaise: 1_180_071,
      paidOn: '2026-10-02',
      mode: 'bank_transfer',
      reference: 'UTR-B',
    })
    expect(paid.status).toBe(200)
    expect(paid.body.summary.balance.standing).toBe('paid')
  })
})

describe('months are invoiced in order, and no day twice', () => {
  let gap: string
  let august: string

  it('a later month waits for an earlier one that still has something to invoice', async () => {
    gap = (
      await loadSchool(
        h.appDb,
        h.platformDb,
        syntheticSchool({ key: 'bill-gap', name: 'Out Of Order School', students: 4, lifecycleState: 'live' }),
      )
    ).schoolId
    // An annual school billing since 10 August, and August closed (as the owner would have, a month ago).
    await h.db.pool.query(
      `UPDATE schools SET plan = 'annual', monthly_price_paise = 1000000, annual_discount_pct = 0,
              billing_starts_on = '2026-08-10', address = '7 Canal Road' WHERE id = $1`,
      [gap],
    )
    await h.db.pool.query(
      `INSERT INTO usage_months (month, closed_at, closed_by) VALUES ('2026-08-01', '2026-09-02T04:30:00Z', $1)`,
      [p.ownerId],
    )
    // September, opened first (the page's default month): it would start an annual term on 1 September while
    // August's is still to be invoiced. It can be read, never issued.
    await prepare(p.owner, '2026-09')
    const september = (await draft(p.owner, gap, '2026-09')).body
    expect(september.blockers).toEqual([
      expect.stringMatching(/^2026-08 comes first: its subscription has not been invoiced/),
    ])
    const refused = await issue(p.owner, gap, september.contentHash, '2026-09')
    expect(refused.status).toBe(409)
    expect(refused.body.error?.details).toMatchObject({
      blockers: [expect.stringMatching(/^2026-08 comes first/)],
    })
    // August: the term starts on the billing start date.
    await prepare(p.owner, '2026-08')
    const first = (await draft(p.owner, gap, '2026-08')).body
    expect(first.blockers).toEqual([])
    expect(first.document.lines[0]).toMatchObject({
      kind: 'subscription',
      coverFrom: '2026-08-10',
      coverTo: '2027-08-09',
    })
    const done = await issue(p.owner, gap, first.contentHash, '2026-08')
    expect(done.status, JSON.stringify(done.body)).toBe(201)
    august = done.body.summary.id
    // September is now inside the term and sent no paid messages: nothing to invoice, and its draft is gone.
    const view = (await prepare(p.owner, '2026-09')).body
    expect(rowOf(view, gap)).toMatchObject({ state: 'not_billable', notBillable: 'nothing_to_bill', draft: null })
    expect((await issue(p.owner, gap, september.contentHash, '2026-09')).status).toBe(409)
  })

  it('the database refuses a subscription line over days another standing invoice covers', async () => {
    const before = await series('invoice')
    const overlapping = await withPlatform(h.platformDb, async (tx) => {
      const { seq, no } = await takeBillingNumber(tx, 'invoice', '2026-27')
      const id = uuidv7()
      // September for the same school, by hand, with a second annual line starting 1 September.
      await tx.execute(sql`
        INSERT INTO billing_invoices (id, school_id, period_month, revision, financial_year, seq, invoice_no, issued_on,
                                      issued_at, issued_by, due_on, grace_days, regime, supplier_state_code,
                                      place_of_supply_code, supplier_gstin, buyer_gstin, particulars, taxable_paise,
                                      cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words)
        SELECT ${id}, school_id, DATE '2026-09-01', 1, financial_year, ${seq}, ${no}, issued_on, issued_at, issued_by,
               due_on, grace_days, regime, supplier_state_code, place_of_supply_code, supplier_gstin, buyer_gstin,
               particulars, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, amount_in_words
          FROM billing_invoices WHERE id = ${august}`)
      await tx.execute(sql`
        INSERT INTO billing_invoice_lines (id, invoice_id, line_no, kind, description, sac, taxable_paise, rate_bp,
                                           cgst_paise, sgst_paise, igst_paise, total_paise, cover_from, cover_to)
        SELECT gen_random_uuid(), ${id}, 1, 'subscription', 'a second term', sac, taxable_paise, rate_bp, cgst_paise,
               sgst_paise, igst_paise, total_paise, DATE '2026-09-01', DATE '2027-08-31'
          FROM billing_invoice_lines WHERE invoice_id = ${august}`)
    }).catch((e: unknown) => e)
    expect(pgCode(overlapping)).toBe('BL008')
    expect(await series('invoice')).toBe(before)
  })

  it('a monthly school is not held up by an earlier month; an annual term that would overlap a later invoice is refused', async () => {
    const mono = (
      await loadSchool(
        h.appDb,
        h.platformDb,
        syntheticSchool({ key: 'bill-mono', name: 'Monthly Then Annual', students: 4, lifecycleState: 'live' }),
      )
    ).schoolId
    await h.db.pool.query(
      `UPDATE schools SET plan = 'monthly', monthly_price_paise = 1000000, billing_starts_on = '2026-08-20',
              address = '3 Mill Road' WHERE id = $1`,
      [mono],
    )
    // August was never invoiced, and September can still be: a monthly month stands on its own.
    await prepare(p.owner, '2026-09')
    const september = (await draft(p.owner, mono, '2026-09')).body
    expect(september.blockers).toEqual([])
    expect((await issue(p.owner, mono, september.contentHash, '2026-09')).status).toBe(201)
    // The plan becomes annual. August would now start a 12-month term on 20 August, over September's invoiced days:
    // it is refused with its reason, whether or not it has messaging to bill, and never silently dropped.
    await h.db.pool.query(`UPDATE schools SET plan = 'annual' WHERE id = $1`, [mono])
    const view = (await prepare(p.owner, '2026-08')).body
    expect(rowOf(view, mono)).toMatchObject({
      state: 'not_billable',
      notBillable: 'subscription_conflict',
      draft: null,
    })
    const refused = await draft(p.owner, mono, '2026-08')
    expect(refused.status).toBe(409)
    expect(refused.body.error?.details).toMatchObject({ reason: 'subscription_conflict' })
    expect((await issue(p.owner, mono, 'a'.repeat(64), '2026-08')).status).toBe(409)
  })

  it('a replacement issued days later takes a payment dated from the month’s first invoice, not before it', async () => {
    // August's invoice (2 October) is credited in full and replaced on 5 October.
    expect((await credit(p.owner, august, { reason: 'Issued with the wrong address' })).status).toBe(200)
    const on5th = new Date('2026-10-05T04:30:00.000Z')
    const ctx = { platformUserId: p.ownerId, requestId: 'test', now: on5th }
    const replacement = await withPlatform(h.platformDb, async (tx) => {
      await prepareDrafts(tx, { month: '2026-08', now: on5th, preparedBy: p.ownerId })
      const d = await invoiceDraft(tx, { schoolId: gap, month: '2026-08', now: on5th })
      expect(d.document.revision).toBe(2)
      return issueInvoice(tx, { ...ctx, schoolId: gap, month: '2026-08', contentHash: d.contentHash })
    })
    expect(replacement.summary).toMatchObject({ revision: 2, issuedOn: '2026-10-05' })
    expect(replacement.paymentsFrom).toBe('2026-10-02')
    const on6th = new Date('2026-10-06T04:30:00.000Z')
    const payOn = (paidOn: string, key: string) =>
      withPlatform(h.platformDb, (tx) =>
        recordPayment(tx, {
          platformUserId: p.ownerId,
          requestId: 'test',
          now: on6th,
          invoiceId: replacement.summary.id,
          idempotencyKey: key,
          request: { amountPaise: 100_000, paidOn, mode: 'bank_transfer', reference: 'UTR-GAP' },
        }),
      ).catch((e: unknown) => e)
    // Paid on 3 October against the first invoice: before the replacement's date, on or after the first's.
    const paid = (await payOn('2026-10-03', '00000000-0000-4000-8000-0000000a0001')) as InvoiceView
    expect(paid.summary.balance.paidPaise).toBe(100_000)
    // Before the first invoice existed: refused by the API and by the database.
    expect(await payOn('2026-10-01', '00000000-0000-4000-8000-0000000a0002')).toMatchObject({
      code: 'validation_failed',
    })
    const direct = (paidOn: string) =>
      withPlatform(h.platformDb, (tx) =>
        tx.execute(sql`
          INSERT INTO billing_payments (id, invoice_id, amount_paise, paid_on, mode, reference, recorded_at, recorded_by,
                                        idempotency_key)
          VALUES (gen_random_uuid(), ${replacement.summary.id}, 1, ${paidOn}::date, 'upi', 'x', ${on6th.toISOString()}::timestamptz,
                  ${p.ownerId}, gen_random_uuid())`),
      ).catch((e: unknown) => e)
    expect(pgCode(await direct('2026-10-01'))).toBe('BL007')
    expect(pgCode(await direct('2026-10-07'))).toBe('BL007')
    expect((await direct('2026-10-04')) instanceof Error).toBe(false)
  })
})

describe('the usage page reads its revenue from the invoices', () => {
  it('September: each invoiced school shows what its invoices charged, net of credit notes, and the totals still add up', async () => {
    const report = (await p.owner.get<UsageReport>('/api/platform/usage?month=2026-09')).body
    const row = (id: string) => report.schools.find((s) => s.schoolId === id)!
    // A: the part month, not the full price; its SMS line was credited.
    expect(row(h.a.id)).toMatchObject({
      revenueSource: 'invoiced',
      subscriptionPaise: 633_333,
      messagingRevenuePaise: 96,
      revenuePaise: 633_429,
      estimatedRevenuePaise: 1_000_176,
      invoiceNos: ['INV/26-27/00001'],
      reconciled: true,
    })
    // B: the first invoice credited in full, the second standing: the month's revenue is the second's.
    expect(row(h.b.id)).toMatchObject({
      revenueSource: 'invoiced',
      subscriptionPaise: 1_000_000,
      messagingRevenuePaise: 60,
      invoiceNos: ['INV/26-27/00002', 'INV/26-27/00004'],
    })
    // The annual school: 30 of the term's 365 days of what is left after its credit notes (₹8,000).
    expect(row(annual)).toMatchObject({
      revenueSource: 'invoiced',
      subscriptionPaise: Math.round((800_000 * 30) / 365),
      messagingRevenuePaise: 0,
    })
    // The demo school earns nothing, as before.
    expect(row(h.c.id)).toMatchObject({ revenueSource: 'none', revenuePaise: 0 })
    expect(report.totals.revenuePaise).toBe(report.schools.reduce((n, s) => n + s.revenuePaise, 0))
    expect(report.totals.marginPaise).toBe(report.schools.reduce((n, s) => n + s.marginPaise, 0))
    expect(report.totals.subscriptionPaise).toBe(report.schools.reduce((n, s) => n + s.subscriptionPaise, 0))
    // The messaging reconciliation with message_log is untouched.
    expect(report.reconciled).toBe(true)
  })

  it('October (open, not invoiced): the annual term already covers it; the others are still an estimate', async () => {
    await p.owner.post('/api/platform/usage/refresh', { month: '2026-10' }, idem())
    const report = (await p.owner.get<UsageReport>('/api/platform/usage?month=2026-10')).body
    const row = (id: string) => report.schools.find((s) => s.schoolId === id)!
    expect(row(annual)).toMatchObject({ revenueSource: 'invoiced', invoiceNos: ['INV/26-27/00003'] })
    expect(row(annual).subscriptionPaise).toBe(Math.round((800_000 * 61) / 365) - Math.round((800_000 * 30) / 365))
    expect(row(h.a.id)).toMatchObject({ revenueSource: 'estimate', subscriptionPaise: 1_000_000 })
    expect(report.totals.revenuePaise).toBe(report.schools.reduce((n, s) => n + s.revenuePaise, 0))
  })
})
