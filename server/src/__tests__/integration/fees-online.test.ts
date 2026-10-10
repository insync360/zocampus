// Online payment through the school's gateway, end to end against Postgres (Prompt 19; PRD FEE-8), on the simulated
// gateway (no test ever calls a real one): connecting the gateway in Settings without a secret ever coming back; a
// parent's order; a payment recorded only from a webhook whose signature checks out, once, however many times and from
// wherever it is reported (the same webhook five times at once, five different events for one payment, the browser's
// return, reconciliation); a wrong signature; an amount that doesn't match the order (held for the office, then posted
// by the office); a webhook for another school's order; a payment arriving after the dues were paid at the counter
// (held as credit); the browser returning without a webhook, then reconciliation; a failed payment; a closed counter
// day; mismatches found by reconciliation; permissions; and what the database itself refuses.
//
// School A (people harness): classes 1 and 2, two students each, each charged ₹10,000 a term for three terms (all
// overdue on the test clock, Friday 2 October 2026, 10:00 IST). The parent (phoneA) has one child at school A.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiDayEnd, ApiReceipt } from '@shared/fee-counter'
import type {
  ApiGatewayAccount,
  ApiGatewaySettings,
  ApiGatewayTest,
  ApiOnlineOrder,
  ApiOnlineOrderCreated,
  ApiReconciliation,
  ApiReconciliationRun,
  OnlinePayConfig,
  ResolveMismatchResult,
} from '@shared/fee-online'
import type { ApiFeeAccount } from '@shared/fee-setup'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { accountOfMode, activeAccount, credentialsOf, saveAccount } from '../../payments/accounts'
import { hmacHex } from '../../payments/gateway'
import { paymentModeFor } from '../../payments/mode'
import type { GatewayCredentials, GatewayPayment } from '../../payments/gateway'
import { prepareOrder } from '../../payments/orders'
import { reconcileSchool, runReconciliationJob } from '../../payments/reconcile'
import { simId, simWebhookFor } from '../../payments/simulated'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const rupees = (n: number) => n * 100
let students: Record<'asha' | 'bharat' | 'chitra' | 'dev', string>
/** The parent's (phoneA) child at school A, and a student who isn't theirs. */
let child: string
let notMine: string
let credsA: GatewayCredentials
let credsB: GatewayCredentials

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
const now = () => p.h.runtime.clock.now()

async function account(studentId: string) {
  const accountant = await p.as('accountant')
  const r = await accountant.get<ApiFeeAccount>(`/api/v1/fees/accounts/${studentId}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

const ledgerSum = async (studentId: string) =>
  Number(
    (
      await q<{ s: string }>(
        `SELECT coalesce(sum(e.amount_paise), 0) AS s FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id
          WHERE a.student_id = $1`,
        [studentId],
      )
    )[0]!.s,
  )

const receiptCount = async (studentId: string) =>
  (
    await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM fee_receipts r JOIN fee_payments fp ON fp.id = r.payment_id
         JOIN fee_accounts a ON a.id = fp.account_id WHERE a.student_id = $1`,
      [studentId],
    )
  )[0]!.n

/** The parent starts a payment. */
async function newOrder(studentId: string, amountPaise: number) {
  const parent = await p.asParent()
  const r = await parent.request<ApiOnlineOrderCreated>(
    'POST',
    '/api/v1/fees/online/orders',
    { studentId, amountPaise },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  const [row] = await q<{ provider_order_id: string }>(`SELECT provider_order_id FROM gateway_orders WHERE id = $1`, [
    r.body.order.id,
  ])
  return { ...r.body, providerOrderId: row!.provider_order_id }
}

async function orderStatus(id: string) {
  const parent = await p.asParent()
  const r = await parent.get<ApiOnlineOrder>(`/api/v1/fees/online/orders/${id}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

/** A payment as the gateway would report it. */
const gatewayPayment = (
  providerOrderId: string,
  amountPaise: number,
  over: Partial<GatewayPayment> = {},
): GatewayPayment => ({
  id: simId('pay_sim_'),
  orderId: providerOrderId,
  amountPaise,
  currency: 'INR',
  status: 'captured',
  method: 'upi',
  refundedPaise: 0,
  at: now(),
  ...over,
})

/** Sends a webhook to our endpoint as the gateway does: no session, no cookie, just the signed body. */
async function deliver(
  creds: GatewayCredentials,
  payment: GatewayPayment,
  opts: { eventId?: string; signature?: string; token?: string; body?: string } = {},
) {
  const hook = simWebhookFor(creds, payment, opts.eventId)
  const res = await p.h.app.request(opts.token ? hook.path.replace(creds.webhookToken, opts.token) : hook.path, {
    method: 'POST',
    headers: { ...hook.headers, ...(opts.signature ? { 'x-sim-signature': opts.signature } : {}) },
    body: opts.body ?? hook.body,
  })
  return { status: res.status, body: (await res.json()) as { outcome?: string; error?: { code: string } } }
}

/** The simulated gateway's pay page: Pay or Fail, with its webhook sent (or lost). */
async function simPay(
  created: { checkout: ApiOnlineOrderCreated['checkout'] },
  body: { outcome: 'success' | 'failure'; webhook?: 'send' | 'drop'; method?: string },
) {
  if (created.checkout.provider !== 'simulated') throw new Error('expected the simulated gateway')
  const query = created.checkout.url.slice(created.checkout.url.indexOf('?'))
  const res = await p.h.app.request(`/api/sim-gateway/pay${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return {
    status: res.status,
    body: (await res.json()) as {
      orderId: string
      providerPaymentId: string
      status: string
      signature: string | null
    },
  }
}

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; first_name: string }>(
    `SELECT id, first_name FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [p.h.a.id],
  )
  const of = (name: string) => rows.find((r) => r.first_name === name)!.id
  students = { asha: of('Asha'), bharat: of('Bharat'), chitra: of('Chitra'), dev: of('Dev') }
  child = (
    await q<{ id: string }>(
      `SELECT sg.student_id AS id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
        WHERE g.school_id = $1 AND g.phone = $2 ORDER BY sg.student_id LIMIT 1`,
      [p.h.a.id, p.h.phoneA],
    )
  )[0]!.id
  notMine = Object.values(students).find((id) => id !== child)!
  for (const schoolId of [p.h.a.id, p.h.b.id]) {
    await withSchool(p.h.appDb, schoolId, async (scope) => {
      const year = (await feeYear(scope))!
      const actor = { userId: null, name: 'Online Test' }
      const { rows: classes } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
      for (const c of classes) {
        await writeStructureVersion(scope, {
          yearId: year.id,
          classId: c.id,
          baseVersion: null,
          heads: [{ name: 'Tuition', category: 'tuition', amountPaise: rupees(30_000), frequency: 'termly' }],
          instalments: [
            { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
            { seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
            { seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
          ],
          source: 'edit',
          actor,
        })
      }
      await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
    })
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('Settings → Integrations: the school connects its gateway', () => {
  it('nobody but the admin connects it; a teacher and a parent see nothing', async () => {
    const body = { provider: 'simulated', enabled: true }
    for (const person of ['principal', 'accountant', 'teacher'] as const) {
      const r = await (await p.as(person)).request('PUT', '/api/v1/settings/payment-gateway/test', body, key())
      expect(r.status, person).toBe(403)
    }
    expect((await (await p.asParent()).get('/api/v1/settings/payment-gateway')).status).toBe(403)
    expect((await (await p.as('teacher')).get('/api/v1/settings/payment-gateway')).status).toBe(403)
  })

  it('before it is connected the school takes no online payment, and says so', async () => {
    const config = await (await p.asParent()).get<OnlinePayConfig>('/api/v1/fees/online/config')
    expect(config.body).toEqual({ enabled: false, provider: null, mode: 'test' })
    const parent = await p.asParent()
    const r = await parent.request(
      'POST',
      '/api/v1/fees/online/orders',
      { studentId: child, amountPaise: rupees(100) },
      key(),
    )
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('fee counter')
  })

  it('Razorpay is refused here (no test or local run reaches a real gateway), and the simulated gateway is test only', async () => {
    const admin = await p.as('admin')
    const razorpay = await admin.request(
      'PUT',
      '/api/v1/settings/payment-gateway/test',
      {
        provider: 'razorpay',
        keyId: 'rzp_test_AbCdEfGh123456',
        keySecret: 'not-a-real-secret',
        webhookSecret: 'not-a-real-hook',
        enabled: true,
      },
      key(),
    )
    expect(razorpay.status).toBe(400)
    expect(JSON.stringify(razorpay.body)).toContain('staging and production')
    const live = await admin.request(
      'PUT',
      '/api/v1/settings/payment-gateway/live',
      { provider: 'simulated', enabled: true },
      key(),
    )
    expect(live.status).toBe(400)
    expect(await q(`SELECT 1 FROM gateway_accounts WHERE school_id = $1`, [p.h.a.id])).toHaveLength(0)
  })

  it('the admin connects the simulated gateway: sealed secrets in the database, none in any answer or audit entry', async () => {
    const admin = await p.as('admin')
    const r = await admin.request<ApiGatewayAccount>(
      'PUT',
      '/api/v1/settings/payment-gateway/test',
      { provider: 'simulated', enabled: true },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ mode: 'test', provider: 'simulated', enabled: true, lastTestedAt: null })
    expect(r.body.keyIdMasked).toMatch(/^sim_•+[0-9a-f]{4}$/)
    expect(r.body.webhookUrl).toMatch(/\/api\/webhooks\/payments\/simulated\/[A-Za-z0-9_-]{32,64}$/)

    const [row] = await q<{ key_secret_sealed: string; webhook_secret_sealed: string; key_id: string }>(
      `SELECT key_secret_sealed, webhook_secret_sealed, key_id FROM gateway_accounts WHERE school_id = $1`,
      [p.h.a.id],
    )
    expect(row!.key_secret_sealed).toMatch(/^v1:[0-9a-f]{8}:/)
    expect(row!.webhook_secret_sealed).toMatch(/^v1:[0-9a-f]{8}:/)
    credsA = await withSchool(p.h.appDb, p.h.a.id, async (scope) =>
      credentialsOf(p.h.runtime.deps.auth.secrets, (await accountOfMode(scope, 'test'))!),
    )
    // The secrets are nowhere a person can read: not in the answers, not in the audit log, not in the server's log.
    const everything = [
      JSON.stringify(r.body),
      JSON.stringify((await admin.get('/api/v1/settings/payment-gateway')).body),
      JSON.stringify(
        await q(`SELECT before, after FROM audit_log WHERE school_id = $1 AND action LIKE 'gateway_account.%'`, [
          p.h.a.id,
        ]),
      ),
      JSON.stringify(p.h.runtime.logs),
    ].join('\n')
    for (const secret of [credsA.keySecret, credsA.webhookSecret, row!.key_secret_sealed, row!.webhook_secret_sealed]) {
      expect(everything).not.toContain(secret)
    }
    expect(everything).not.toContain(row!.key_id.slice(4, -4))

    const audit = await q<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'gateway_account.connect'`,
      [p.h.a.id],
    )
    expect(audit[0]!.after).toMatchObject({ mode: 'test', provider: 'simulated', enabled: true, secrets: 'changed' })
  })

  it('the principal and the accountant see that it is connected; "test connection" records its answer', async () => {
    for (const person of ['principal', 'accountant'] as const) {
      const r = await (await p.as(person)).get<ApiGatewaySettings>('/api/v1/settings/payment-gateway')
      expect(r.status, person).toBe(200)
      expect(r.body).toMatchObject({ effectiveMode: 'test', live: null, providers: ['simulated'] })
      expect(Object.keys(r.body.test!).sort()).toEqual(
        [
          'enabled',
          'keyIdMasked',
          'lastTestMessage',
          'lastTestOk',
          'lastTestedAt',
          'mode',
          'provider',
          'updatedAt',
          'updatedByName',
          'webhookUrl',
        ].sort(),
      )
    }
    const admin = await p.as('admin')
    const test = await admin.request<ApiGatewayTest>('POST', '/api/v1/settings/payment-gateway/test/test')
    expect(test.status, JSON.stringify(test.body)).toBe(200)
    expect(test.body).toMatchObject({ ok: true, account: { lastTestOk: true } })
    expect(
      (await (await p.as('accountant')).request('POST', '/api/v1/settings/payment-gateway/test/test')).status,
    ).toBe(403)
    expect((await admin.request('POST', '/api/v1/settings/payment-gateway/live/test')).status).toBe(404)
  })

  it('switching it off stops new orders; switching it on again keeps the same secrets and webhook address', async () => {
    const admin = await p.as('admin')
    const off = await admin.request<ApiGatewayAccount>(
      'PUT',
      '/api/v1/settings/payment-gateway/test',
      { provider: 'simulated', enabled: false },
      key(),
    )
    expect(off.body.enabled).toBe(false)
    const config = await (await p.asParent()).get<OnlinePayConfig>('/api/v1/fees/online/config')
    expect(config.body.enabled).toBe(false)
    const on = await admin.request<ApiGatewayAccount>(
      'PUT',
      '/api/v1/settings/payment-gateway/test',
      { provider: 'simulated', enabled: true },
      key(),
    )
    expect(on.body.enabled).toBe(true)
    const again = await withSchool(p.h.appDb, p.h.a.id, async (scope) =>
      credentialsOf(p.h.runtime.deps.auth.secrets, (await accountOfMode(scope, 'test'))!),
    )
    expect(again).toEqual(credsA)
    expect((await (await p.asParent()).get<OnlinePayConfig>('/api/v1/fees/online/config')).body).toEqual({
      enabled: true,
      provider: 'simulated',
      mode: 'test',
    })
  })
})

describe('a parent pays online', () => {
  it('only a parent, only for their own child, only up to what is due', async () => {
    const parent = await p.asParent()
    const post = (body: unknown) => parent.request('POST', '/api/v1/fees/online/orders', body, key())
    expect((await post({ studentId: notMine, amountPaise: rupees(100) })).status).toBe(404)
    expect((await post({ studentId: child, amountPaise: rupees(30_001) })).status).toBe(400)
    expect((await post({ studentId: child, amountPaise: 50 })).status).toBe(400)
    expect((await post({ studentId: child, amountPaise: rupees(100), schoolId: p.h.b.id })).status).toBe(400)
    for (const person of ['accountant', 'admin', 'teacher'] as const) {
      const r = await (
        await p.as(person)
      ).request('POST', '/api/v1/fees/online/orders', { studentId: child, amountPaise: rupees(100) }, key())
      expect(r.status, person).toBe(403)
    }
    expect(await q(`SELECT 1 FROM gateway_orders WHERE school_id = $1`, [p.h.a.id])).toHaveLength(0)
  })

  it('the order is the server’s record; a retry with the same key is the same order', async () => {
    const parent = await p.asParent()
    const headers = key()
    const first = await parent.request<ApiOnlineOrderCreated>(
      'POST',
      '/api/v1/fees/online/orders',
      { studentId: child, amountPaise: rupees(10_000) },
      headers,
    )
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    expect(first.body.order).toMatchObject({
      studentId: child,
      amountPaise: rupees(10_000),
      status: 'created',
      provider: 'simulated',
      mode: 'test',
      receiptId: null,
    })
    expect(first.body.checkout).toMatchObject({ provider: 'simulated' })
    const again = await parent.request<ApiOnlineOrderCreated>(
      'POST',
      '/api/v1/fees/online/orders',
      { studentId: child, amountPaise: rupees(10_000) },
      headers,
    )
    expect(again.status).toBe(201)
    expect(again.body.order.id).toBe(first.body.order.id)
    expect(await q(`SELECT 1 FROM gateway_orders WHERE school_id = $1`, [p.h.a.id])).toHaveLength(1)
    // Another family's parent can't even learn the order exists; staff have no business with it either.
    expect((await (await p.as('accountant')).get(`/api/v1/fees/online/orders/${first.body.order.id}`)).status).toBe(403)
  })

  it('Pay on the gateway’s page: the signed webhook records it once, with a receipt; the family is told', async () => {
    const before = await ledgerSum(child)
    const [existing] = await q<{ id: string }>(`SELECT id FROM gateway_orders WHERE school_id = $1`, [p.h.a.id])
    const created = await (async () => {
      const parent = await p.asParent()
      const r = await parent.get<ApiOnlineOrder>(`/api/v1/fees/online/orders/${existing!.id}`)
      expect(r.body.status).toBe('created')
      // The checkout of the order made above.
      const headers = key()
      const made = await parent.request<ApiOnlineOrderCreated>(
        'POST',
        '/api/v1/fees/online/orders',
        { studentId: child, amountPaise: rupees(10_000) },
        headers,
      )
      return made.body
    })()
    const paid = await simPay(created, { outcome: 'success' })
    expect(paid.status, JSON.stringify(paid.body)).toBe(200)
    expect(paid.body.status).toBe('captured')

    const order = await orderStatus(created.order.id)
    expect(order).toMatchObject({ status: 'paid', amountPaise: rupees(10_000) })
    expect(order.receiptNo).toBe('AY26-0001')
    expect(await ledgerSum(child)).toBe(before - rupees(10_000))

    const parent = await p.asParent()
    const receipt = await parent.get<ApiReceipt>(`/api/v1/fees/receipts/${order.receiptId}`)
    expect(receipt.status).toBe(200)
    expect(receipt.body).toMatchObject({
      receiptNo: 'AY26-0001',
      channel: 'online',
      mode: 'upi',
      amountPaise: rupees(10_000),
      head: 'Term 1',
      reference: paid.body.providerPaymentId,
      collectedByName: 'Online payment',
      status: 'issued',
    })
    const acct = await account(child)
    expect(acct.instalments[0]).toMatchObject({ name: 'Term 1', status: 'paid', receiptNo: 'AY26-0001' })

    const bell = await q<{ title_key: string; title_vars: Record<string, string>; link: string }>(
      `SELECT title_key, title_vars, link FROM notifications WHERE school_id = $1 AND title_key = 'notice.feePaid'`,
      [p.h.a.id],
    )
    expect(bell).toHaveLength(1)
    expect(bell[0]!.title_vars).toMatchObject({ amount: '₹10,000', receipt: 'AY26-0001' })
    expect(bell[0]!.link).toBe(`/parent/fees?child=${child}`)
    const audit = await q<{ actor_type: string; after: Record<string, unknown> }>(
      `SELECT actor_type, after FROM audit_log WHERE school_id = $1 AND action = 'fee_payment.online'`,
      [p.h.a.id],
    )
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ actor_type: 'system', after: { receiptNo: 'AY26-0001', source: 'webhook' } })
  })

  it('the accountant sees it on the day-end as online money, and can’t cancel its receipt', async () => {
    const accountant = await p.as('accountant')
    const day = await accountant.get<ApiDayEnd>('/api/v1/fees/day-end')
    expect(day.body.totals).toMatchObject({
      count: 1,
      totalPaise: rupees(10_000),
      digitalPaise: rupees(10_000),
      onlinePaise: rupees(10_000),
      onlineCount: 1,
      cashPaise: 0,
    })
    expect(day.body.receipts[0]).toMatchObject({ receiptNo: 'AY26-0001', channel: 'online' })
    const cancel = await accountant.request(
      'POST',
      `/api/v1/fees/receipts/${day.body.receipts[0]!.id}/cancel`,
      { reason: 'Trying to undo an online payment' },
      key(),
    )
    expect(cancel.status).toBe(409)
    expect(JSON.stringify(cancel.body)).toContain('Refund it instead')
  })
})

describe('recorded exactly once', () => {
  it('the same webhook five times at once: one receipt, one ledger credit', async () => {
    const created = await newOrder(child, rupees(4_000))
    const payment = gatewayPayment(created.providerOrderId, rupees(4_000))
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    const eventId = simId('evt_sim_')
    const answers = await Promise.all(Array.from({ length: 5 }, () => deliver(credsA, payment, { eventId })))
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200])
    expect(answers.filter((a) => a.body.outcome === 'recorded')).toHaveLength(1)
    expect(answers.filter((a) => a.body.outcome === 'duplicate')).toHaveLength(4)
    expect(await receiptCount(child)).toBe(before.receipts + 1)
    expect(await ledgerSum(child)).toBe(before.ledger - rupees(4_000))
    expect(await q(`SELECT 1 FROM gateway_payments WHERE provider_payment_id = $1`, [payment.id])).toHaveLength(1)
    expect(await q(`SELECT 1 FROM gateway_events WHERE event_id = $1`, [eventId])).toHaveLength(1)
    // A week later the gateway sends it again.
    expect((await deliver(credsA, payment, { eventId })).body.outcome).toBe('duplicate')
    expect(await receiptCount(child)).toBe(before.receipts + 1)
  })

  it('five different events for one payment at once (captured, order.paid, retries): still one receipt', async () => {
    const created = await newOrder(child, rupees(1_000))
    const payment = gatewayPayment(created.providerOrderId, rupees(1_000))
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    const answers = await Promise.all(Array.from({ length: 5 }, () => deliver(credsA, payment)))
    expect(answers.every((a) => a.status === 200)).toBe(true)
    expect(answers.filter((a) => a.body.outcome === 'recorded')).toHaveLength(1)
    expect(await receiptCount(child)).toBe(before.receipts + 1)
    expect(await ledgerSum(child)).toBe(before.ledger - rupees(1_000))
    expect(await q(`SELECT 1 FROM fee_payments WHERE reference = $1`, [payment.id])).toHaveLength(1)
    // Receipt numbers stayed gapless through all of it.
    const seqs = (
      await q<{ seq: string }>(`SELECT seq FROM fee_receipts WHERE school_id = $1 ORDER BY seq`, [p.h.a.id])
    ).map((r) => Number(r.seq))
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    const [series] = await q<{ n: string }>(
      `SELECT next_value AS n FROM number_series WHERE school_id = $1 AND kind = 'receipt'`,
      [p.h.a.id],
    )
    expect(Number(series!.n)).toBe(seqs.length + 1)
  })

  it('a second captured payment on an order already paid is held, never posted', async () => {
    const created = await newOrder(child, rupees(500))
    expect((await deliver(credsA, gatewayPayment(created.providerOrderId, rupees(500)))).body.outcome).toBe('recorded')
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    const second = gatewayPayment(created.providerOrderId, rupees(500))
    expect((await deliver(credsA, second)).body.outcome).toBe('held')
    expect(await receiptCount(child)).toBe(before.receipts)
    expect(await ledgerSum(child)).toBe(before.ledger)
    const [held] = await q<{ status: string; hold_reason: string }>(
      `SELECT status, hold_reason FROM gateway_payments WHERE provider_payment_id = $1`,
      [second.id],
    )
    expect(held).toEqual({ status: 'held', hold_reason: 'order_already_paid' })
  })
})

describe('the signature is the permission', () => {
  it('a wrong signature, a body changed after signing, an unknown address: refused, nothing stored', async () => {
    const created = await newOrder(child, rupees(700))
    const payment = gatewayPayment(created.providerOrderId, rupees(700))
    const before = { ledger: await ledgerSum(child), events: (await q(`SELECT 1 FROM gateway_events`)).length }
    const wrong = await deliver(credsA, payment, { signature: 'ab'.repeat(32) })
    expect(wrong.status).toBe(401)
    expect((await deliver(credsA, payment, { signature: 'not-hex' })).status).toBe(401)
    // Signed for ₹700, then the body says ₹7: the signature no longer matches the bytes.
    const hook = simWebhookFor(credsA, payment)
    const tampered = await deliver(credsA, payment, {
      signature: hook.headers['x-sim-signature'],
      body: hook.body.replace('"amount":70000', '"amount":700'),
    })
    expect(tampered.status).toBe(401)
    expect((await deliver(credsA, payment, { token: 'x'.repeat(43) })).status).toBe(404)
    // No signature header at all.
    const bare = await p.h.app.request(hook.path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: hook.body,
    })
    expect(bare.status).toBe(401)
    // A provider this server doesn't have.
    const razorpay = await p.h.app.request(hook.path.replace('/simulated/', '/razorpay/'), {
      method: 'POST',
      headers: hook.headers,
      body: hook.body,
    })
    expect(razorpay.status).toBe(404)
    expect(await ledgerSum(child)).toBe(before.ledger)
    expect((await q(`SELECT 1 FROM gateway_events`)).length).toBe(before.events)
    expect((await orderStatus(created.order.id)).status).toBe('created')
    expect(JSON.stringify(p.h.runtime.logs)).toContain('payment webhook refused: bad signature')
  })

  it('a webhook for another school’s order, signed by a different school, finds nothing and records nothing', async () => {
    // School B connects its own (simulated) gateway.
    credsB = await withSchool(p.h.appDb, p.h.b.id, async (scope) => {
      const { after } = await saveAccount(scope, {
        mode: 'test',
        body: { provider: 'simulated', enabled: true },
        providers: ['simulated'],
        secrets: p.h.runtime.deps.auth.secrets,
        actor: { userId: null, name: 'Online Test' },
      })
      return credentialsOf(p.h.runtime.deps.auth.secrets, after)
    })
    const created = await newOrder(child, rupees(900))
    const payment = gatewayPayment(created.providerOrderId, rupees(900))
    const before = await ledgerSum(child)
    // School B's gateway account, B's secret, B's webhook address: school A's order id is not among B's orders.
    const viaB = await deliver(credsB, payment)
    expect(viaB).toMatchObject({ status: 200, body: { outcome: 'ignored' } })
    // School A's address with school B's signature: not A's secret.
    const mixed = simWebhookFor(credsB, payment)
    const res = await p.h.app.request(mixed.path.replace(credsB.webhookToken, credsA.webhookToken), {
      method: 'POST',
      headers: mixed.headers,
      body: mixed.body,
    })
    expect(res.status).toBe(401)
    expect(await ledgerSum(child)).toBe(before)
    expect((await orderStatus(created.order.id)).status).toBe('created')
    expect(await q(`SELECT 1 FROM gateway_payments WHERE provider_payment_id = $1`, [payment.id])).toHaveLength(0)
    expect(await q(`SELECT 1 FROM fee_payments WHERE school_id = $1`, [p.h.b.id])).toHaveLength(0)
    // The event is on B's books as ignored, and nowhere on A's.
    const events = await q<{ school_id: string; outcome: string }>(
      `SELECT school_id, outcome FROM gateway_events WHERE provider_payment_id = $1`,
      [payment.id],
    )
    expect(events).toEqual([{ school_id: p.h.b.id, outcome: 'ignored' }])
    // The real one, from school A's gateway, still records it.
    expect((await deliver(credsA, payment)).body.outcome).toBe('recorded')
  })

  it('school B without a gateway of its own in that mode takes no order', async () => {
    await withSchool(p.h.appDb, p.h.c.id, async (scope) => {
      const { rows } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM students LIMIT 1`)
      await expect(
        prepareOrder(scope, {
          studentId: rows[0]!.id,
          amountPaise: rupees(100),
          payerPhone: null,
          today: '2026-10-02',
          now: now(),
        }),
      ).rejects.toMatchObject({ code: 'conflict' })
    })
  })
})

describe('the amount is the order’s', () => {
  it('a captured amount that differs from the order is held for the office; the office posts it after checking', async () => {
    const created = await newOrder(child, rupees(2_000))
    const payment = gatewayPayment(created.providerOrderId, rupees(1_500))
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    expect((await deliver(credsA, payment)).body.outcome).toBe('held')
    expect(await ledgerSum(child)).toBe(before.ledger)
    expect(await receiptCount(child)).toBe(before.receipts)
    expect((await orderStatus(created.order.id)).status).toBe('held')
    // Sent again: still held, still once.
    expect((await deliver(credsA, payment)).body.outcome).toBe('duplicate')

    const accountant = await p.as('accountant')
    const list = await accountant.get<ApiReconciliation>('/api/v1/fees/online/reconciliation')
    expect(list.status).toBe(200)
    const mismatch = list.body.mismatches.find((m) => m.providerPaymentId === payment.id)!
    expect(mismatch).toMatchObject({
      kind: 'amount_mismatch',
      held: true,
      gatewayAmountPaise: rupees(1_500),
      expectedAmountPaise: rupees(2_000),
      foundBy: 'webhook',
      resolution: null,
      receiptNo: null,
    })
    expect(mismatch.student.id).toBe(child)
    const held = await q(`SELECT 1 FROM notifications WHERE school_id = $1 AND title_key = 'notice.feePaymentHeld'`, [
      p.h.a.id,
    ])
    expect(held.length).toBeGreaterThan(0)

    // Posting needs Finance approve, and a note.
    const admin = await p.as('admin')
    expect(
      (
        await admin.request(
          'POST',
          `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
          { action: 'post', note: 'Checked on the dashboard' },
          key(),
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await accountant.request(
          'POST',
          `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
          { action: 'post', note: 'ok' },
          key(),
        )
      ).status,
    ).toBe(400)
    const posted = await accountant.request<ResolveMismatchResult>(
      'POST',
      `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
      { action: 'post', note: 'Checked on the gateway dashboard: ₹1,500 was captured' },
      key(),
    )
    expect(posted.status, JSON.stringify(posted.body)).toBe(200)
    expect(posted.body.receipt).toMatchObject({ amountPaise: rupees(1_500), channel: 'online', reference: payment.id })
    expect(posted.body.mismatch).toMatchObject({ held: false, resolution: { action: 'posted' } })
    expect(await ledgerSum(child)).toBe(before.ledger - rupees(1_500))
    // Once: a second resolution is refused, and the webhook arriving yet again changes nothing.
    const again = await accountant.request(
      'POST',
      `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
      { action: 'post', note: 'Posting it a second time' },
      key(),
    )
    expect(again.status).toBe(409)
    expect((await deliver(credsA, payment)).body.outcome).toBe('duplicate')
    expect(await receiptCount(child)).toBe(before.receipts + 1)
    expect((await orderStatus(created.order.id)).status).toBe('paid')
  })
})

describe('the browser is never proof', () => {
  it('a failed payment: nothing is recorded, the balance is unchanged, the family is told', async () => {
    const created = await newOrder(child, rupees(3_000))
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    const failed = await simPay(created, { outcome: 'failure' })
    expect(failed.body).toMatchObject({ status: 'failed', signature: null })
    expect((await orderStatus(created.order.id)).status).toBe('failed')
    expect(await ledgerSum(child)).toBe(before.ledger)
    expect(await receiptCount(child)).toBe(before.receipts)
    const bell = await q<{ title_vars: Record<string, string> }>(
      `SELECT title_vars FROM notifications WHERE school_id = $1 AND title_key = 'notice.feePaymentFailed'`,
      [p.h.a.id],
    )
    expect(bell).toHaveLength(1)
    expect(bell[0]!.title_vars.amount).toBe('₹3,000')
    // The same order can still be paid: the retry succeeds.
    const retry = await simPay(created, { outcome: 'success' })
    expect(retry.body.status).toBe('captured')
    expect((await orderStatus(created.order.id)).status).toBe('paid')
  })

  it('the browser returns saying "paid" but no webhook came: nothing is recorded until reconciliation asks the gateway', async () => {
    const created = await newOrder(child, rupees(600))
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    // The gateway captured it, and its webhook was lost.
    const paid = await simPay(created, { outcome: 'success', webhook: 'drop' })
    expect(paid.body.status).toBe('captured')
    const parent = await p.asParent()
    // A made-up "success" from the browser is ignored outright.
    const forged = await parent.post<ApiOnlineOrder>(`/api/v1/fees/online/orders/${created.order.id}/return`, {
      providerPaymentId: paid.body.providerPaymentId,
      signature: 'cd'.repeat(32),
    })
    expect(forged.body.status).toBe('created')
    // The signed return is noted, and still proves nothing.
    const back = await parent.post<ApiOnlineOrder>(`/api/v1/fees/online/orders/${created.order.id}/return`, {
      providerPaymentId: paid.body.providerPaymentId,
      signature: paid.body.signature,
    })
    expect(back.status, JSON.stringify(back.body)).toBe(200)
    expect(back.body).toMatchObject({ status: 'processing', receiptId: null })
    expect(await ledgerSum(child)).toBe(before.ledger)
    expect(await receiptCount(child)).toBe(before.receipts)

    // The accountant reconciles (the nightly job does the same).
    const accountant = await p.as('accountant')
    expect(
      (await (await p.as('admin')).request('POST', '/api/v1/fees/online/reconcile', undefined, key())).status,
    ).toBe(403)
    const run = await accountant.request<ApiReconciliationRun>(
      'POST',
      '/api/v1/fees/online/reconcile',
      undefined,
      key(),
    )
    expect(run.status, JSON.stringify(run.body)).toBe(200)
    expect(run.body).toMatchObject({ status: 'ok', triggeredBy: 'manual', recovered: 1, held: 0 })
    expect(await ledgerSum(child)).toBe(before.ledger - rupees(600))
    expect(await receiptCount(child)).toBe(before.receipts + 1)
    expect((await orderStatus(created.order.id)).status).toBe('paid')
    const [row] = await q<{ source: string }>(`SELECT source FROM gateway_payments WHERE provider_payment_id = $1`, [
      paid.body.providerPaymentId,
    ])
    expect(row!.source).toBe('reconciliation')
    // Reconciling again, the job running, and the late webhook finally arriving: nothing more.
    const second = await accountant.request<ApiReconciliationRun>(
      'POST',
      '/api/v1/fees/online/reconcile',
      undefined,
      key(),
    )
    expect(second.body.recovered).toBe(0)
    const deps = p.h.runtime.deps
    await runReconciliationJob({
      db: deps.db,
      clock: deps.clock,
      log: deps.log,
      payments: deps.payments,
      secrets: deps.auth.secrets,
      gateway: deps.messaging.gateway,
      enqueue: deps.jobs.enqueue,
    })
    const late = gatewayPayment(created.providerOrderId, rupees(600), { id: paid.body.providerPaymentId })
    expect((await deliver(credsA, late)).body.outcome).toBe('duplicate')
    expect(await receiptCount(child)).toBe(before.receipts + 1)
  })
})

describe('what the counter did meanwhile', () => {
  it('a payment that arrives after the dues were paid at the counter is recorded and held as credit', async () => {
    const acct = await account(notMine)
    expect(acct.balancePaise).toBe(rupees(30_000))
    // An order for everything due (made straight through the service: this student's parent isn't signed in here).
    const order = await withSchool(p.h.appDb, p.h.a.id, async (scope) => {
      const { prepareOrder: prepare, saveOrder } = await import('../../payments/orders')
      const prepared = await prepare(scope, {
        studentId: notMine,
        amountPaise: rupees(30_000),
        payerPhone: null,
        today: '2026-10-02',
        now: now(),
      })
      const providerOrderId = simId('order_sim_')
      const api = await saveOrder(scope, prepared, {
        providerOrderId,
        createdBy: '00000000-0000-4000-8000-000000000001',
        idempotencyKey: null,
        now: now(),
      })
      return { api, providerOrderId }
    })
    // Before the gateway confirms, the family pays the whole year at the counter.
    const accountant = await p.as('accountant')
    const counter = await accountant.request<ApiReceipt>(
      'POST',
      '/api/v1/fees/counter/collect',
      { studentId: notMine, amountPaise: rupees(30_000), mode: 'cash' },
      key(),
    )
    expect(counter.status, JSON.stringify(counter.body)).toBe(201)
    expect((await account(notMine)).balancePaise).toBe(0)

    const payment = gatewayPayment(order.providerOrderId, rupees(30_000), { method: 'netbanking' })
    expect((await deliver(credsA, payment)).body.outcome).toBe('recorded')
    const after = await account(notMine)
    expect(after.balancePaise).toBe(-rupees(30_000))
    expect(after.advancePaise).toBe(rupees(30_000))
    const [receipt] = await q<{ head: string; balance_after_paise: string }>(
      `SELECT r.head, r.balance_after_paise FROM fee_receipts r JOIN fee_payments fp ON fp.id = r.payment_id WHERE fp.reference = $1`,
      [payment.id],
    )
    expect(receipt).toEqual({ head: 'Advance (credit)', balance_after_paise: String(-rupees(30_000)) })
    expect(await ledgerSum(notMine)).toBe(-rupees(30_000))
  })

  it('a payment that arrives after the day was closed goes on the next day’s receipts, not into the frozen totals', async () => {
    const created = await newOrder(child, rupees(800))
    const accountant = await p.as('accountant')
    const closed = await accountant.request<ApiDayEnd>('POST', '/api/v1/fees/day-end/close', {}, key())
    expect(closed.status, JSON.stringify(closed.body)).toBe(200)
    const frozen = closed.body.totals
    expect(frozen.onlinePaise).toBeGreaterThan(0)
    const payment = gatewayPayment(created.providerOrderId, rupees(800))
    expect((await deliver(credsA, payment)).body.outcome).toBe('recorded')
    const [row] = await q<{ issued_on: string; paid_on: string; financial_year: string }>(
      `SELECT r.issued_on::text AS issued_on, fp.paid_on::text AS paid_on, r.financial_year
         FROM fee_receipts r JOIN fee_payments fp ON fp.id = r.payment_id WHERE fp.reference = $1`,
      [payment.id],
    )
    expect(row).toEqual({ issued_on: '2026-10-03', paid_on: '2026-10-03', financial_year: '2026-27' })
    const today = await accountant.get<ApiDayEnd>('/api/v1/fees/day-end')
    expect(today.body.totals).toEqual(frozen)
    expect(today.body.receipts.some((r) => r.reference === payment.id)).toBe(false)
    const tomorrow = await accountant.get<ApiDayEnd>('/api/v1/fees/day-end?date=2026-10-03')
    expect(tomorrow.body.receipts.map((r) => r.reference)).toEqual([payment.id])
    expect(tomorrow.body.totals).toMatchObject({ count: 1, onlinePaise: rupees(800) })
  })
})

describe('reconciliation with the gateway', () => {
  it('finds a recorded payment the gateway doesn’t list, once, and the accountant dismisses it with a note', async () => {
    // Every payment above made with a hand-signed webhook isn't in the simulated gateway's own book.
    p.h.runtime.clock.advance(15 * 60_000)
    const accountant = await p.as('accountant')
    const run = await accountant.request<ApiReconciliationRun>(
      'POST',
      '/api/v1/fees/online/reconcile',
      undefined,
      key(),
    )
    expect(run.body.status).toBe('ok')
    expect(run.body.mismatches).toBeGreaterThan(0)
    const list = await accountant.get<ApiReconciliation>('/api/v1/fees/online/reconciliation')
    const missing = list.body.mismatches.filter((m) => m.kind === 'missing_at_gateway')
    expect(missing.length).toBe(run.body.mismatches)
    expect(missing.every((m) => m.receiptNo !== null && !m.held && m.foundBy === 'reconciliation')).toBe(true)
    // The payments made on the gateway's own page are not among them.
    const simBook = (await q<{ id: string }>(`SELECT provider_payment_id AS id FROM sim_gateway_payments`)).map(
      (r) => r.id,
    )
    expect(missing.some((m) => simBook.includes(m.providerPaymentId))).toBe(false)
    // A second run finds nothing new.
    const again = await accountant.request<ApiReconciliationRun>(
      'POST',
      '/api/v1/fees/online/reconcile',
      undefined,
      key(),
    )
    expect(again.body.mismatches).toBe(0)
    expect(list.body.runs.length).toBeGreaterThan(1)

    const before = await ledgerSum(child)
    const dismissed = await accountant.request<ResolveMismatchResult>(
      'POST',
      `/api/v1/fees/online/mismatches/${missing[0]!.id}/resolve`,
      { action: 'dismiss', note: 'Found on the gateway under a different date' },
      key(),
    )
    expect(dismissed.status, JSON.stringify(dismissed.body)).toBe(200)
    expect(dismissed.body).toMatchObject({ receipt: null, mismatch: { resolution: { action: 'dismissed' } } })
    expect(await ledgerSum(child)).toBe(before)
    // A payment that is on the account can't be "posted" again.
    const post = await accountant.request(
      'POST',
      `/api/v1/fees/online/mismatches/${missing[1]!.id}/resolve`,
      { action: 'post', note: 'Posting a recorded payment' },
      key(),
    )
    expect(post.status).toBe(400)
  })

  it('notes settlements, and flags a payment still unsettled three days on', async () => {
    // Four days on (sign-in sessions would have idled out by then, so the job's own entry point is used).
    const clock = p.h.runtime.clock
    const today = clock.now()
    clock.advance(4 * 86_400_000)
    const deps = p.h.runtime.deps
    try {
      const run = await reconcileSchool(
        {
          db: deps.db,
          clock: deps.clock,
          log: deps.log,
          payments: deps.payments,
          secrets: deps.auth.secrets,
          gateway: deps.messaging.gateway,
          enqueue: deps.jobs.enqueue,
        },
        p.h.a.id,
        { triggeredBy: 'job', actor: { userId: null, name: 'Reconciliation job' } },
      )
      expect(run).toMatchObject({ status: 'ok', triggeredBy: 'job' })
      // The payments made on the simulated gateway's page settled the day after they were made.
      expect(run!.settled).toBeGreaterThan(0)
      const settled = await q<{ fee_paise: string; amount_paise: string; settlement_id: string }>(
        `SELECT fee_paise, amount_paise, settlement_id FROM gateway_settlements WHERE school_id = $1`,
        [p.h.a.id],
      )
      expect(settled.length).toBe(run!.settled)
      expect(settled.every((s) => Number(s.fee_paise) === Math.round(Number(s.amount_paise) * 0.02))).toBe(true)
      expect(run!.mismatches).toBeGreaterThan(0)
    } finally {
      clock.set(today)
    }
    const accountant = await p.as('accountant')
    const list = await accountant.get<ApiReconciliation>('/api/v1/fees/online/reconciliation')
    const unsettled = list.body.mismatches.filter((m) => m.kind === 'unsettled')
    expect(unsettled.length).toBeGreaterThan(0)
    // Never one of the settled payments.
    const settledIds = (await q<{ id: string }>(`SELECT provider_payment_id AS id FROM gateway_settlements`)).map(
      (r) => r.id,
    )
    expect(unsettled.some((m) => settledIds.includes(m.providerPaymentId))).toBe(false)
  })

  it('a parent and a teacher never see the office’s list; school B sees only its own', async () => {
    expect((await (await p.asParent()).get('/api/v1/fees/online/reconciliation')).status).toBe(403)
    expect((await (await p.as('teacher')).get('/api/v1/fees/online/reconciliation')).status).toBe(403)
    const b = await (await p.as('adminB')).get<ApiReconciliation>('/api/v1/fees/online/reconciliation')
    expect(b.status).toBe(200)
    expect(b.body.mismatches).toEqual([])
    // Only the nightly job's run over school B itself; none of school A's manual runs.
    expect(b.body.runs.map((r) => r.triggeredBy)).toEqual(['job'])
    expect(b.body.runs[0]).toMatchObject({ gatewayPayments: 0, recovered: 0, mismatches: 0 })
    const a = await (await p.as('principal')).get<ApiReconciliation>('/api/v1/fees/online/reconciliation')
    expect(a.body.mismatches.length).toBeGreaterThan(0)
  })
})

describe('review fixes: mode, pending payments, refunds', () => {
  it('a second order is refused while an earlier payment is still being confirmed; it clears once the gateway confirms', async () => {
    const created = await newOrder(child, rupees(300))
    const paid = await simPay(created, { outcome: 'success', webhook: 'drop' })
    const parent = await p.asParent()
    const back = await parent.post<ApiOnlineOrder>(`/api/v1/fees/online/orders/${created.order.id}/return`, {
      providerPaymentId: paid.body.providerPaymentId,
      signature: paid.body.signature,
    })
    expect(back.body.status).toBe('processing')
    const again = await parent.request<{ error: { code: string; message: string } }>(
      'POST',
      '/api/v1/fees/online/orders',
      { studentId: child, amountPaise: rupees(300) },
      key(),
    )
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('payment_pending')
    expect(again.body.error.message).toContain('₹300')
    // The gateway confirms (reconciliation here): the family can pay again.
    const accountant = await p.as('accountant')
    const run = await accountant.request<ApiReconciliationRun>(
      'POST',
      '/api/v1/fees/online/reconcile',
      undefined,
      key(),
    )
    expect(run.body.recovered).toBe(1)
    await newOrder(child, rupees(100))
  })

  it('a refund that only started, or failed, at the gateway is not a refund; one that was processed is flagged once', async () => {
    const created = await newOrder(child, rupees(400))
    const payment = gatewayPayment(created.providerOrderId, rupees(400))
    expect((await deliver(credsA, payment)).body.outcome).toBe('recorded')
    const before = await ledgerSum(child)
    const refundEvent = async (type: string, refundedPaise: number) => {
      const body = JSON.stringify({
        entity: 'event',
        event: type,
        payload: {
          payment: {
            entity: {
              id: payment.id,
              order_id: payment.orderId,
              amount: payment.amountPaise,
              currency: 'INR',
              status: 'captured',
              method: 'upi',
              amount_refunded: refundedPaise,
              created_at: Math.floor(now().getTime() / 1000),
            },
          },
        },
      })
      const res = await p.h.app.request(`/api/webhooks/payments/simulated/${credsA.webhookToken}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-sim-signature': hmacHex(credsA.webhookSecret, body),
          'x-sim-event-id': simId('evt_sim_'),
        },
        body,
      })
      return { status: res.status, body: (await res.json()) as { outcome: string } }
    }
    const flagged = () =>
      q(`SELECT 1 FROM gateway_mismatches WHERE kind = 'refunded_at_gateway' AND provider_payment_id = $1`, [
        payment.id,
      ])
    expect(await refundEvent('refund.created', 0)).toEqual({ status: 200, body: { outcome: 'ignored' } })
    expect(await refundEvent('refund.failed', 0)).toEqual({ status: 200, body: { outcome: 'ignored' } })
    expect(await flagged()).toHaveLength(0)
    expect((await refundEvent('refund.processed', rupees(150))).body.outcome).toBe('noted')
    expect((await refundEvent('refund.processed', rupees(150))).body.outcome).toBe('noted')
    expect(await flagged()).toHaveLength(1)
    const [m] = await q<{ detail: string; gateway_amount_paise: string }>(
      `SELECT detail, gateway_amount_paise FROM gateway_mismatches WHERE kind = 'refunded_at_gateway' AND provider_payment_id = $1`,
      [payment.id],
    )
    expect(m!.detail).toContain('₹150')
    expect(Number(m!.gateway_amount_paise)).toBe(rupees(250))
    // The ledger is the office's to change (a refund against the receipt), never a webhook's.
    expect(await ledgerSum(child)).toBe(before)
  })

  it('an earlier attempt’s failure arriving late never cancels a later attempt the parent came back from', async () => {
    const created = await newOrder(child, rupees(250))
    // Attempt 1 fails at the gateway; its webhook is delayed.
    const first = gatewayPayment(created.providerOrderId, rupees(250), { status: 'failed' })
    // Attempt 2 is captured (webhook lost for now) and the parent comes back with its signed hand-back.
    const second = await simPay(created, { outcome: 'success', webhook: 'drop' })
    const parent = await p.asParent()
    const back = await parent.post<ApiOnlineOrder>(`/api/v1/fees/online/orders/${created.order.id}/return`, {
      providerPaymentId: second.body.providerPaymentId,
      signature: second.body.signature,
    })
    expect(back.body.status).toBe('processing')
    // Now attempt 1's failure lands, after the return.
    p.h.runtime.clock.advance(5_000)
    expect((await deliver(credsA, first)).body.outcome).toBe('failed')
    expect((await orderStatus(created.order.id)).status).toBe('processing')
    const again = await parent.request<{ error: { code: string } }>(
      'POST',
      '/api/v1/fees/online/orders',
      { studentId: child, amountPaise: rupees(250) },
      key(),
    )
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('payment_pending')
    // The capture of attempt 2 arrives: paid, once.
    const capture = gatewayPayment(created.providerOrderId, rupees(250), { id: second.body.providerPaymentId })
    expect((await deliver(credsA, capture)).body.outcome).toBe('recorded')
    expect((await orderStatus(created.order.id)).status).toBe('paid')
  })

  it('a payment held in test mode for any reason can’t be posted once the school is live', async () => {
    const created = await newOrder(child, rupees(350))
    const payment = gatewayPayment(created.providerOrderId, rupees(300))
    expect((await deliver(credsA, payment)).body.outcome).toBe('held')
    const accountant = await p.as('accountant')
    const list = await accountant.get<ApiReconciliation>('/api/v1/fees/online/reconciliation')
    const mismatch = list.body.mismatches.find((x) => x.providerPaymentId === payment.id)!
    expect(mismatch.kind).toBe('amount_mismatch')
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    await p.h.db.pool.query(
      `UPDATE schools SET payment_mode = 'live', handover_signed_at = now(),
              handover_signed_by = (SELECT user_id FROM user_roles WHERE school_id = $1 AND role = 'admin' LIMIT 1)
        WHERE id = $1`,
      [p.h.a.id],
    )
    try {
      const post = await accountant.request<{ error: { message: string } }>(
        'POST',
        `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
        { action: 'post', note: 'Posting test money after go-live' },
        key(),
      )
      expect(post.status).toBe(400)
      expect(post.body.error.message).toContain('no real money moved')
      expect(await ledgerSum(child)).toBe(before.ledger)
      expect(await receiptCount(child)).toBe(before.receipts)
    } finally {
      await p.h.db.pool.query(
        `UPDATE schools SET payment_mode = 'test', handover_signed_at = NULL, handover_signed_by = NULL WHERE id = $1`,
        [p.h.a.id],
      )
    }
    // Back in test mode (as the order was made), the office may post it.
    const posted = await accountant.request(
      'POST',
      `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
      { action: 'post', note: 'Checked: 300 rupees captured in test mode' },
      key(),
    )
    expect(posted.status).toBe(200)
    expect(await receiptCount(child)).toBe(before.receipts + 1)
  })

  it('a signed body that is not an event is answered 200 and ignored (the gateway would only resend the same bytes)', async () => {
    const body = JSON.stringify({ hello: 'world' })
    const res = await p.h.app.request(`/api/webhooks/payments/simulated/${credsA.webhookToken}`, {
      method: 'POST',
      headers: { 'x-sim-signature': hmacHex(credsA.webhookSecret, body), 'x-sim-event-id': simId('evt_sim_') },
      body,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ outcome: 'ignored' })
  })

  it('a test-mode order paid after the school went live is held, never posted, and can only be dismissed', async () => {
    const created = await newOrder(child, rupees(200))
    const before = { ledger: await ledgerSum(child), receipts: await receiptCount(child) }
    // The school goes live (the admin's handover sign-off and the platform's live mode).
    await p.h.db.pool.query(
      `UPDATE schools SET payment_mode = 'live', handover_signed_at = now(),
              handover_signed_by = (SELECT user_id FROM user_roles WHERE school_id = $1 AND role = 'admin' LIMIT 1)
        WHERE id = $1`,
      [p.h.a.id],
    )
    try {
      const [school] = await q<{ m: string }>(`SELECT payment_mode_effective AS m FROM schools WHERE id = $1`, [
        p.h.a.id,
      ])
      expect(school!.m).toBe('live')
      // No live account: the school takes no online payment now, and its test account is not offered.
      const config = await (await p.asParent()).get<OnlinePayConfig>('/api/v1/fees/online/config')
      expect(config.body).toEqual({ enabled: false, provider: null, mode: 'live' })
      // A validly signed test webhook for the order made before go-live.
      const payment = gatewayPayment(created.providerOrderId, rupees(200))
      expect((await deliver(credsA, payment)).body.outcome).toBe('held')
      expect(await ledgerSum(child)).toBe(before.ledger)
      expect(await receiptCount(child)).toBe(before.receipts)
      const [held] = await q<{ status: string; hold_reason: string }>(
        `SELECT status, hold_reason FROM gateway_payments WHERE provider_payment_id = $1`,
        [payment.id],
      )
      expect(held).toEqual({ status: 'held', hold_reason: 'mode_mismatch' })
      const accountant = await p.as('accountant')
      const list = await accountant.get<ApiReconciliation>('/api/v1/fees/online/reconciliation')
      const mismatch = list.body.mismatches.find((x) => x.providerPaymentId === payment.id)!
      expect(mismatch).toMatchObject({ kind: 'mode_mismatch', held: true })
      const post = await accountant.request(
        'POST',
        `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
        { action: 'post', note: 'Trying to post test money' },
        key(),
      )
      expect(post.status).toBe(400)
      expect(await receiptCount(child)).toBe(before.receipts)
      const dismiss = await accountant.request(
        'POST',
        `/api/v1/fees/online/mismatches/${mismatch.id}/resolve`,
        { action: 'dismiss', note: 'A test payment from before go-live' },
        key(),
      )
      expect(dismiss.status).toBe(200)
      // Staging: test mode whatever the school is in, and no live account can be connected.
      await withSchool(p.h.appDb, p.h.a.id, async (scope) => {
        expect(await paymentModeFor(scope)).toBe('live')
        expect(await paymentModeFor(scope, { forceTest: true })).toBe('test')
        expect((await activeAccount(scope, { forceTest: true }))?.mode).toBe('test')
        await expect(
          saveAccount(scope, {
            mode: 'live',
            body: {
              provider: 'razorpay',
              keyId: 'rzp_live_AbCdEfGh123456',
              keySecret: 'not-a-real-secret',
              webhookSecret: 'not-a-real-hook',
              enabled: true,
            },
            providers: ['razorpay'],
            secrets: p.h.runtime.deps.auth.secrets,
            actor: { userId: null, name: 'Online Test' },
            forceTest: true,
          }),
        ).rejects.toMatchObject({ code: 'bad_request' })
      })
    } finally {
      await p.h.db.pool.query(
        `UPDATE schools SET payment_mode = 'test', handover_signed_at = NULL, handover_signed_by = NULL WHERE id = $1`,
        [p.h.a.id],
      )
    }
  })

  it('changing to another Razorpay key needs both of the new secrets', async () => {
    await withSchool(p.h.appDb, p.h.c.id, async (scope) => {
      const save = (body: Record<string, unknown>) =>
        saveAccount(scope, {
          mode: 'test',
          body: { provider: 'razorpay', enabled: true, ...body },
          providers: ['razorpay'],
          secrets: p.h.runtime.deps.auth.secrets,
          actor: { userId: null, name: 'Online Test' },
        })
      await save({
        keyId: 'rzp_test_AbCdEfGh123456',
        keySecret: 'first-key-secret',
        webhookSecret: 'first-hook-secret',
      })
      // Switching it off keeps everything.
      const off = await save({ enabled: false })
      expect(off.secretsChanged).toBe(false)
      await expect(save({ keyId: 'rzp_test_ZyXwVuTs987654', keySecret: 'second-key-secret' })).rejects.toMatchObject({
        code: 'bad_request',
      })
      await expect(
        save({ keyId: 'rzp_test_ZyXwVuTs987654', webhookSecret: 'second-hook-secret' }),
      ).rejects.toMatchObject({
        code: 'bad_request',
      })
      const changed = await save({
        keyId: 'rzp_test_ZyXwVuTs987654',
        keySecret: 'second-key-secret',
        webhookSecret: 'second-hook-secret',
      })
      expect(credentialsOf(p.h.runtime.deps.auth.secrets, changed.after)).toMatchObject({
        keySecret: 'second-key-secret',
        webhookSecret: 'second-hook-secret',
      })
      throw new Error('rollback')
    }).catch((error: Error) => expect(error.message).toBe('rollback'))
  })
})

describe('what the database itself refuses', () => {
  it('a second fee payment for one gateway payment, an online payment without one, any change to the records', async () => {
    const [fp] = await q<{ id: string; gateway_payment_id: string; account_id: string }>(
      `SELECT id, gateway_payment_id, account_id FROM fee_payments WHERE school_id = $1 AND channel = 'online' LIMIT 1`,
      [p.h.a.id],
    )
    const insert = (id: string, gatewayPaymentId: string | null) =>
      p.h.db.pool.query(
        `INSERT INTO fee_payments (id, school_id, account_id, amount_paise, mode, channel, reference, paid_on, collected_at, collected_by_name, gateway_payment_id)
         VALUES ($1, $2, $3, 100, 'upi', 'online', 'pay_dup_1234567', '2026-10-02', now(), 'Test', $4)`,
        [id, p.h.a.id, fp!.account_id, gatewayPaymentId],
      )
    await expect(insert('00000000-0000-7000-8000-00000000aaaa', fp!.gateway_payment_id)).rejects.toMatchObject({
      constraint: 'fee_payments_one_per_gateway_payment',
    })
    await expect(insert('00000000-0000-7000-8000-00000000aaab', null)).rejects.toMatchObject({
      constraint: 'fee_payments_online_shape',
    })
    for (const table of [
      'gateway_orders',
      'gateway_payments',
      'gateway_events',
      'gateway_mismatches',
      'gateway_settlements',
      'gateway_reconciliation_runs',
    ]) {
      await expect(p.h.db.pool.query(`UPDATE ${table} SET school_id = school_id`), table).rejects.toThrow(/append-only/)
      // (Row-level: every one of these has rows by now.)
      await expect(p.h.db.pool.query(`DELETE FROM ${table}`), table).rejects.toThrow(/financial record/)
    }
    // The simulated gateway can never be a live account, and a Razorpay key belongs to its mode.
    const account = (mode: string, provider: string, keyId: string) =>
      p.h.db.pool.query(
        `INSERT INTO gateway_accounts (id, school_id, mode, provider, key_id, key_secret_sealed, webhook_secret_sealed, webhook_token, updated_by_name)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'v1:00000000:x', 'v1:00000000:y', $5, 'Test')`,
        [p.h.c.id, mode, provider, keyId, 'z'.repeat(40)],
      )
    await expect(account('live', 'simulated', 'sim_0123456789abcdef01')).rejects.toMatchObject({
      constraint: 'gateway_accounts_simulated_is_test',
    })
    await expect(account('test', 'razorpay', 'rzp_live_AbCdEfGh123456')).rejects.toMatchObject({
      constraint: 'gateway_accounts_razorpay_key_mode',
    })
    await expect(account('live', 'razorpay', 'rzp_test_AbCdEfGh123456')).rejects.toMatchObject({
      constraint: 'gateway_accounts_razorpay_key_mode',
    })
  })

  it('the platform console can see that a school has a gateway, never its sealed secrets', async () => {
    const client = await p.h.db.platformPool.connect()
    try {
      const seen = await client.query(`SELECT provider, mode, enabled FROM gateway_accounts WHERE school_id = $1`, [
        p.h.a.id,
      ])
      expect(seen.rows).toEqual([{ provider: 'simulated', mode: 'test', enabled: true }])
      await expect(client.query(`SELECT key_secret_sealed FROM gateway_accounts`)).rejects.toThrow(/permission denied/)
      await expect(client.query(`SELECT webhook_secret_sealed FROM gateway_accounts`)).rejects.toThrow(
        /permission denied/,
      )
      await expect(client.query(`SELECT * FROM gateway_events`)).rejects.toThrow(/permission denied/)
    } finally {
      client.release()
    }
  })

  it('a secret sealed for one school opens for no other', async () => {
    const [a] = await q<{ key_secret_sealed: string; webhook_secret_sealed: string }>(
      `SELECT key_secret_sealed, webhook_secret_sealed FROM gateway_accounts WHERE school_id = $1`,
      [p.h.a.id],
    )
    await withSchool(p.h.appDb, p.h.b.id, async (scope) => {
      const row = (await accountOfMode(scope, 'test'))!
      expect(() =>
        credentialsOf(p.h.runtime.deps.auth.secrets, {
          ...row,
          keySecretSealed: a!.key_secret_sealed,
          webhookSecretSealed: a!.webhook_secret_sealed,
        }),
      ).toThrow(/can’t be read/)
    })
  })
})
