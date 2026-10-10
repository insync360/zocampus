// The fee counter end to end against Postgres (Prompt 17; PRD FEE-2, FEE-3, FEE-4, FEE-5): collecting in one
// transaction (payment, ledger entries to the oldest dues first, a gapless receipt), real concurrency on the receipt
// counter (20 collections at once, some failing inside their transaction, give consecutive numbers with no gap or
// duplicate), the financial-year boundary of the series, idempotent replays, cancelling a receipt (approval and a
// reason; reversal entries restore the balance; the number is never reused), closing the day (frozen totals; a closed
// day refuses collections), bank deposits matched to closings, a parent reading their own child's account and receipt,
// append-only records, the counter's one-step rule, audit, and school B never reaching school A's counter.
//
// School A (people harness): classes 1 and 2, two students each (Asha and Chitra in 1-A, Bharat and Dev in 2-A), each
// charged ₹10,000 a term for three terms (10 Jun, 10 Jul, 15 Sep). The test clock is Friday 2 October 2026, 10:00 IST,
// so every term is overdue: a payment goes to Term 1 first.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiClosingsPage, ApiDayClosing, ApiDayEnd, ApiReceipt, CollectBody } from '@shared/fee-counter'
import type { ApiFeeAccount } from '@shared/fee-setup'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { collectPayment } from '../../fees/counter'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const rupees = (n: number) => n * 100
const TODAY = '2026-10-02'
let students: Record<'asha' | 'bharat' | 'chitra' | 'dev', string>
/** The parent's (phoneA) child at school A. */
let parentChild: string

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

async function collect(body: CollectBody, headers = key()) {
  const accountant = await p.as('accountant')
  return accountant.request<ApiReceipt>('POST', '/api/v1/fees/counter/collect', body, headers)
}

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

const seqs = async (financialYear = '2026-27') =>
  (
    await q<{ seq: string }>(`SELECT seq FROM fee_receipts WHERE school_id = $1 AND financial_year = $2 ORDER BY seq`, [
      p.h.a.id,
      financialYear,
    ])
  ).map((r) => Number(r.seq))

const nextValue = async (financialYear = '2026-27') =>
  Number(
    (
      await q<{ n: string }>(
        `SELECT next_value AS n FROM number_series WHERE school_id = $1 AND kind = 'receipt' AND financial_year = $2`,
        [p.h.a.id, financialYear],
      )
    )[0]?.n ?? 0,
  )

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; first_name: string }>(
    `SELECT id, first_name FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [p.h.a.id],
  )
  const of = (name: string) => rows.find((r) => r.first_name === name)!.id
  students = { asha: of('Asha'), bharat: of('Bharat'), chitra: of('Chitra'), dev: of('Dev') }
  parentChild = (
    await q<{ id: string }>(
      `SELECT sg.student_id AS id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
        WHERE g.school_id = $1 AND g.phone = $2 ORDER BY sg.student_id LIMIT 1`,
      [p.h.a.id, p.h.phoneA],
    )
  )[0]!.id
  for (const schoolId of [p.h.a.id, p.h.b.id]) {
    await withSchool(p.h.appDb, schoolId, async (scope) => {
      const year = (await feeYear(scope))!
      const actor = { userId: null, name: 'Counter Test' }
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

describe('collecting at the counter', () => {
  it('the accountant collects: one payment, entries to the oldest dues first, receipt AY26-0001; audited', async () => {
    const before = await ledgerSum(students.asha)
    const r = await collect({
      studentId: students.asha,
      amountPaise: rupees(15_000),
      mode: 'cash',
      remarks: 'Paid by uncle',
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      receiptNo: 'AY26-0001',
      financialYear: '2026-27',
      issuedOn: TODAY,
      amountPaise: rupees(15_000),
      mode: 'cash',
      head: 'Term 1, Term 2 (part)',
      lines: [
        { label: 'Term 1', amountPaise: rupees(10_000) },
        { label: 'Term 2 (part)', amountPaise: rupees(5_000) },
      ],
      balanceAfterPaise: rupees(15_000),
      status: 'issued',
      remarks: 'Paid by uncle',
      instrumentStatus: null,
    })
    expect(r.body.student).toMatchObject({ id: students.asha, name: expect.stringContaining('Asha') })
    expect(await ledgerSum(students.asha)).toBe(before - rupees(15_000))
    const entries = await q<{ entry_type: string; amount_paise: string; payment_id: string | null }>(
      `SELECT e.entry_type, e.amount_paise, e.payment_id FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id
        WHERE a.student_id = $1 AND e.entry_type = 'payment' ORDER BY e.amount_paise`,
      [students.asha],
    )
    expect(entries.map((e) => Number(e.amount_paise))).toEqual([-rupees(10_000), -rupees(5_000)])
    expect(new Set(entries.map((e) => e.payment_id)).size).toBe(1)
    const acc = await account(students.asha)
    expect(acc.balancePaise).toBe(rupees(15_000))
    expect(acc.instalments.map((i) => [i.name, i.status, i.paidPaise, i.receiptNo])).toEqual([
      ['Term 1', 'paid', rupees(10_000), 'AY26-0001'],
      ['Term 2', 'overdue', rupees(5_000), 'AY26-0001'],
      ['Term 3', 'overdue', 0, null],
    ])
    expect(acc.payments[0]).toMatchObject({ kind: 'receipt', receiptNo: 'AY26-0001', status: 'issued', mode: 'cash' })
    const audit = await q<{ action: string; entity_key: string; after: Record<string, unknown> }>(
      `SELECT action, entity_key, after FROM audit_log WHERE school_id = $1 AND action = 'fee_payment.collect'`,
      [p.h.a.id],
    )
    expect(audit).toEqual([
      expect.objectContaining({ entity_key: 'AY26-0001', after: expect.objectContaining({ amount: '₹15,000' }) }),
    ])
  })

  it('a cheque carries its number and bank, and starts as received (pending clearance)', async () => {
    const r = await collect({
      studentId: students.bharat,
      amountPaise: rupees(10_000),
      mode: 'cheque',
      reference: '458812',
      bank: 'Canara Bank',
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({ receiptNo: 'AY26-0002', reference: '458812', bank: 'Canara Bank' })
    expect(r.body.instrumentStatus).toBe('received')
  })

  it('refuses what the mode needs, a payer who isn’t a guardian, a student without an account; nothing is numbered', async () => {
    const before = await nextValue()
    const cases: [CollectBody, number, RegExp][] = [
      [{ studentId: students.chitra, amountPaise: rupees(100), mode: 'cheque', reference: '1' }, 400, /bank/],
      [{ studentId: students.chitra, amountPaise: rupees(100), mode: 'upi' }, 400, /UPI transaction ID/],
      [{ studentId: students.chitra, amountPaise: rupees(100), mode: 'cash', bank: 'SBI' }, 400, /cheques and DDs/],
      // More than is due is no longer refused (Prompt 18 holds it as credit: fees-concessions.test.ts); a payer who
      // isn't the student's guardian is.
      [
        {
          studentId: students.chitra,
          amountPaise: rupees(100),
          mode: 'cash',
          payerGuardianId: '00000000-0000-4000-8000-000000000001',
        },
        400,
        /one of this student/,
      ],
      [
        { studentId: '00000000-0000-4000-8000-000000000000', amountPaise: rupees(100), mode: 'cash' },
        404,
        /no fee account/,
      ],
    ]
    for (const [body, status, message] of cases) {
      const r = await collect(body)
      expect(r.status, JSON.stringify(r.body)).toBe(status)
      expect(JSON.stringify(r.body)).toMatch(message)
    }
    const bad = await collect({ studentId: students.chitra, amountPaise: 0, mode: 'cash' })
    expect(bad.status).toBe(400)
    expect(await nextValue()).toBe(before)
  })

  it('only Finance edit collects: the admin and principal view, a teacher and a parent get 403', async () => {
    const body = { studentId: students.chitra, amountPaise: rupees(100), mode: 'cash' }
    for (const person of ['admin', 'principal', 'teacher'] as const) {
      const b = await p.as(person)
      expect((await b.post('/api/v1/fees/counter/collect', body, key())).status, person).toBe(403)
    }
    const parent = await p.asParent()
    expect((await parent.post('/api/v1/fees/counter/collect', body, key())).status).toBe(403)
  })

  it('an idempotent replay returns the same receipt, also after the key store has forgotten the key', async () => {
    const headers = key()
    const body: CollectBody = { studentId: students.dev, amountPaise: rupees(2_000), mode: 'upi', reference: 'UPI-77' }
    const first = await collect(body, headers)
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const again = await collect(body, headers)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.body).toEqual(first.body)
    // The 24-hour key store forgets; the payment keeps its key, so the retry still finds the first payment.
    await q(`DELETE FROM idempotency_keys WHERE key = $1`, [headers.headers['idempotency-key']])
    const late = await collect(body, headers)
    expect(late.status).toBe(201)
    expect(late.body.id).toBe(first.body.id)
    expect(late.body.receiptNo).toBe(first.body.receiptNo)
    expect(
      await q(`SELECT count(*)::int AS n FROM fee_payments WHERE idempotency_key = $1`, [
        headers.headers['idempotency-key'],
      ]),
    ).toEqual([{ n: 1 }])
    // The same key for a different payment is refused.
    await q(`DELETE FROM idempotency_keys WHERE key = $1`, [headers.headers['idempotency-key']])
    const other = await collect({ ...body, amountPaise: rupees(3_000) }, headers)
    expect(other.status).toBe(422)
    const otherRef = await collect({ ...body, reference: 'UPI-78' }, headers)
    expect(otherRef.status).toBe(422)
  })
})

describe('the receipt counter under real concurrency', () => {
  it('20 collections at once, some failing inside their transaction: consecutive numbers, no gap, no duplicate', async () => {
    const start = await nextValue()
    const accountant = await p.as('accountant')
    const people = [students.asha, students.bharat, students.chitra, students.dev]
    const tasks: Promise<'ok' | 'failed'>[] = []
    // Strict: every collection answers once, and no committed one may answer 5xx (idempotency.test.ts has the
    // regression for the 500 a committed write used to give under load).
    const send = (body: CollectBody) =>
      accountant.request<ApiReceipt>('POST', '/api/v1/fees/counter/collect', body, key())
    for (let i = 0; i < 20; i++) {
      const studentId = people[i % 4]!
      if (i % 7 === 3) {
        // Refused inside the transaction after the account lock, before a number is taken: the payment's split
        // (allocatePayment) refuses nothing to pay (the route's zod never lets 0 through; this calls the repository).
        tasks.push(
          withSchool(p.h.appDb, p.h.a.id, (scope) =>
            collectPayment(scope, {
              studentId,
              amountPaise: 0,
              mode: 'cash',
              actor: { userId: null, name: 'Concurrency' },
              idempotencyKey: null,
              now: p.h.runtime.clock.now(),
            }),
          ).then(
            () => `unexpected success` as never,
            (error: Error) => (/more than nothing/.test(error.message) ? ('failed' as const) : Promise.reject(error)),
          ),
        )
      } else if (i % 7 === 5) {
        // Takes a number, then the transaction fails: the number must come back.
        tasks.push(
          withSchool(p.h.appDb, p.h.a.id, async (scope) => {
            await collectPayment(scope, {
              studentId,
              amountPaise: rupees(10),
              mode: 'cash',
              actor: { userId: null, name: 'Concurrency' },
              idempotencyKey: null,
              now: p.h.runtime.clock.now(),
            })
            throw new Error('the printer jammed')
          }).then(
            () => 'ok' as const,
            (error: Error) => (error.message === 'the printer jammed' ? ('failed' as const) : Promise.reject(error)),
          ),
        )
      } else {
        tasks.push(
          send({ studentId, amountPaise: rupees(10), mode: 'cash' }).then((r) =>
            r.status === 201 ? 'ok' : (`unexpected ${r.status} ${JSON.stringify(r.body)}` as never),
          ),
        )
      }
    }
    const results = await Promise.all(tasks)
    const ok = results.filter((r) => r === 'ok').length
    // On a surprise, say why: the server's error logs.
    const errors = p.h.runtime.logs
      .filter((l) => l.level === 'error' || l.level === 'fatal')
      .map((l) => JSON.stringify(l.err ?? l.msg))
    expect(
      results.filter((r) => r !== 'ok' && r !== 'failed'),
      errors.join(' | '),
    ).toEqual([])
    expect(ok).toBe(14)
    // Every number from 1 to the last, once each; the series' next number follows the last.
    const all = await seqs()
    expect(all).toEqual(Array.from({ length: all.length }, (_, i) => i + 1))
    expect(all[all.length - 1]).toBe(start - 1 + ok)
    expect(await nextValue()).toBe(start + ok)
    // Every account still adds up: its balance is the sum of its ledger.
    for (const id of people) expect((await account(id)).balancePaise).toBe(await ledgerSum(id))
  }, 60_000)

  it('the series is per financial year: 31 March is AY26, 1 April opens AY27 at 0001', async () => {
    const at = (iso: string) =>
      withSchool(p.h.appDb, p.h.a.id, (scope) =>
        collectPayment(scope, {
          studentId: students.chitra,
          amountPaise: rupees(10),
          mode: 'cash',
          actor: { userId: null, name: 'Year end' },
          idempotencyKey: null,
          now: new Date(iso),
        }),
      )
    const last = await nextValue()
    // 31 March 2027, 11:59 PM IST, is still 2026-27; 1 April 2027, 12:01 AM IST, is 2027-28.
    expect((await at('2027-03-31T18:29:00.000Z')).receipt).toMatchObject({
      financialYear: '2026-27',
      receiptNo: `AY26-${String(last).padStart(4, '0')}`,
      issuedOn: '2027-03-31',
    })
    expect((await at('2027-03-31T18:31:00.000Z')).receipt).toMatchObject({
      financialYear: '2027-28',
      receiptNo: 'AY27-0001',
      issuedOn: '2027-04-01',
    })
    expect((await at('2027-04-01T05:00:00.000Z')).receipt.receiptNo).toBe('AY27-0002')
    expect(await seqs('2027-28')).toEqual([1, 2])
    expect(await nextValue('2026-27')).toBe(last + 1)
  })

  it('a receipt format without the year repeats its printed numbers each year, never within one', async () => {
    await q(`UPDATE schools SET number_formats = jsonb_set(number_formats, '{receipt}', '"R-{SEQ4}"') WHERE id = $1`, [
      p.h.a.id,
    ])
    try {
      const at = (iso: string) =>
        withSchool(p.h.appDb, p.h.a.id, (scope) =>
          collectPayment(scope, {
            studentId: students.chitra,
            amountPaise: rupees(10),
            mode: 'cash',
            actor: { userId: null, name: 'Format' },
            idempotencyKey: null,
            now: new Date(iso),
          }),
        )
      expect((await at('2028-04-03T05:00:00.000Z')).receipt.receiptNo).toBe('R-0001')
      expect((await at('2029-04-03T05:00:00.000Z')).receipt).toMatchObject({
        receiptNo: 'R-0001',
        financialYear: '2029-30',
      })
    } finally {
      await q(
        `UPDATE schools SET number_formats = jsonb_set(number_formats, '{receipt}', '"AY{YY}-{SEQ4}"') WHERE id = $1`,
        [p.h.a.id],
      )
    }
  })

  it('a series only moves one step forward: no role can rewind it, skip numbers or start a live school past 1', async () => {
    const statements = [
      `UPDATE number_series SET next_value = next_value - 1 WHERE school_id = '${p.h.a.id}'`,
      `UPDATE number_series SET next_value = next_value + 2 WHERE school_id = '${p.h.a.id}'`,
      `UPDATE number_series SET financial_year = '2030-31' WHERE school_id = '${p.h.a.id}'`,
      `SET LOCAL session_replication_role = replica; UPDATE number_series SET next_value = 1 WHERE school_id = '${p.h.a.id}'`,
    ]
    for (const statement of statements) {
      const client = await p.h.db.pool.connect()
      try {
        await client.query('BEGIN')
        const error = await client.query(statement).catch((e: { code?: string }) => e)
        expect((error as { code?: string }).code, statement).toBe('23001')
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    }
    // app_user has UPDATE on next_value only, and opens a live school's series at 1.
    for (const statement of [
      sql`UPDATE number_series SET kind = 'tc' WHERE false`,
      sql`INSERT INTO number_series (id, school_id, kind, financial_year, next_value)
          VALUES (gen_random_uuid(), ${p.h.a.id}, 'receipt', '2031-32', 40)`,
    ]) {
      const refused = await withSchool(p.h.appDb, p.h.a.id, ({ tx }) => tx.execute(statement)).catch(
        (e: { cause?: { code?: string } }) => e,
      )
      expect((refused as { cause?: { code?: string } }).cause?.code).toBe('42501')
    }
  })
})

describe('cancelling a receipt', () => {
  let receipt: ApiReceipt

  beforeAll(async () => {
    const r = await collect({ studentId: students.chitra, amountPaise: rupees(5_000), mode: 'cash' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    receipt = r.body
  })

  it('needs the approval permission: the admin (view) and a teacher get 403; a parent too', async () => {
    for (const person of ['admin', 'teacher'] as const) {
      const b = await p.as(person)
      const r = await b.post(`/api/v1/fees/receipts/${receipt.id}/cancel`, { reason: 'Entered twice' }, key())
      expect(r.status, person).toBe(403)
    }
    const parent = await p.asParent()
    expect(
      (await parent.post(`/api/v1/fees/receipts/${receipt.id}/cancel`, { reason: 'Entered twice' }, key())).status,
    ).toBe(403)
  })

  it('needs a reason', async () => {
    const accountant = await p.as('accountant')
    for (const body of [{}, { reason: '' }, { reason: 'no' }]) {
      expect((await accountant.post(`/api/v1/fees/receipts/${receipt.id}/cancel`, body, key())).status).toBe(400)
    }
  })

  it('reverses the payment: the balance is restored (= sum of the ledger), the receipt stays as cancelled; audited', async () => {
    const before = await account(students.chitra)
    const principal = await p.as('principal')
    const r = await principal.post<ApiReceipt>(
      `/api/v1/fees/receipts/${receipt.id}/cancel`,
      { reason: 'Collected against the wrong student' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({
      id: receipt.id,
      receiptNo: receipt.receiptNo,
      status: 'cancelled',
      cancellation: { reason: 'Collected against the wrong student' },
    })
    const after = await account(students.chitra)
    expect(after.balancePaise).toBe(before.balancePaise + rupees(5_000))
    expect(after.balancePaise).toBe(await ledgerSum(students.chitra))
    expect(after.payments.find((x) => x.id === receipt.id)).toMatchObject({ status: 'cancelled' })
    const reversals = after.ledger.filter((e) => e.type === 'reversal')
    expect(reversals.reduce((s, e) => s + e.amountPaise, 0)).toBe(rupees(5_000))
    expect(reversals.every((e) => e.reason === 'Collected against the wrong student')).toBe(true)
    // Still there, by its id, for anyone who may read it.
    const accountant = await p.as('accountant')
    expect((await accountant.get<ApiReceipt>(`/api/v1/fees/receipts/${receipt.id}`)).body.status).toBe('cancelled')
    const audit = await q<{ before: Record<string, unknown>; after: Record<string, unknown> }>(
      `SELECT before, after FROM audit_log WHERE school_id = $1 AND action = 'fee_receipt.cancel'`,
      [p.h.a.id],
    )
    expect(audit).toEqual([
      expect.objectContaining({
        before: expect.objectContaining({ status: 'issued' }),
        after: expect.objectContaining({ status: 'cancelled', reason: 'Collected against the wrong student' }),
      }),
    ])
  })

  it('a receipt is cancelled once, and its number is never used again', async () => {
    const accountant = await p.as('accountant')
    const again = await accountant.post(
      `/api/v1/fees/receipts/${receipt.id}/cancel`,
      { reason: 'Once more please' },
      key(),
    )
    expect(again.status).toBe(409)
    const next = await collect({ studentId: students.chitra, amountPaise: rupees(100), mode: 'cash' })
    expect(next.status).toBe(201)
    expect(next.body.receiptNo).not.toBe(receipt.receiptNo)
    expect(await q(`SELECT count(*)::int AS n FROM fee_receipts WHERE receipt_no = $1`, [receipt.receiptNo])).toEqual([
      { n: 1 },
    ])
  })
})

describe('the parent portal reads its own child', () => {
  it('a parent reads their child’s account (instalment status from the ledger) and receipt, and no one else’s', async () => {
    const r = await collect({ studentId: parentChild, amountPaise: rupees(1_000), mode: 'cash' })
    expect(r.status).toBe(201)
    const parent = await p.asParent()
    const acc = await parent.get<ApiFeeAccount>(`/api/v1/fees/accounts/${parentChild}`)
    expect(acc.status, JSON.stringify(acc.body)).toBe(200)
    expect(acc.body.payments.some((x) => x.receiptNo === r.body.receiptNo)).toBe(true)
    const own = await parent.get<ApiReceipt>(`/api/v1/fees/receipts/${r.body.id}`)
    expect(own.status).toBe(200)
    expect(own.body.balanceAfterPaise).toBeTypeOf('number')
    const other = Object.values(students).find((id) => id !== parentChild)!
    expect((await parent.get(`/api/v1/fees/accounts/${other}`)).status).toBe(404)
    const otherReceipt = (
      await q<{ id: string }>(
        `SELECT r.id FROM fee_receipts r JOIN fee_payments x ON x.id = r.payment_id JOIN fee_accounts a ON a.id = x.account_id
        WHERE a.student_id = $1 LIMIT 1`,
        [other],
      )
    )[0]!.id
    expect((await parent.get(`/api/v1/fees/receipts/${otherReceipt}`)).status).toBe(404)
    expect((await parent.get('/api/v1/fees/day-end')).status).toBe(403)
  })
})

describe('day-end', () => {
  it('totals by mode and expected cash match the day’s receipts (cancelled ones don’t count)', async () => {
    const accountant = await p.as('accountant')
    const r = await accountant.get<ApiDayEnd>('/api/v1/fees/day-end')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.date).toBe(TODAY)
    expect(r.body.open).toBe(true)
    const live = r.body.receipts.filter((x) => x.status === 'issued')
    expect(r.body.receipts.some((x) => x.status === 'cancelled')).toBe(true)
    expect(r.body.totals.count).toBe(live.length)
    expect(r.body.totals.totalPaise).toBe(live.reduce((s, x) => s + x.amountPaise, 0))
    expect(r.body.totals.cashPaise).toBe(live.filter((x) => x.mode === 'cash').reduce((s, x) => s + x.amountPaise, 0))
    expect(r.body.totals.instrumentsPaise).toBe(rupees(10_000))
    const rows = await q<{ s: string }>(
      `SELECT coalesce(sum(p.amount_paise), 0) AS s FROM fee_payments p JOIN fee_receipts r ON r.payment_id = p.id
        WHERE p.school_id = $1 AND p.paid_on = $2
          AND NOT EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id)`,
      [p.h.a.id, TODAY],
    )
    expect(r.body.totals.totalPaise).toBe(Number(rows[0]!.s))
  })

  it('only the office closes: the admin and principal view, a teacher gets 403', async () => {
    for (const person of ['admin', 'principal'] as const) {
      const b = await p.as(person)
      expect((await b.get('/api/v1/fees/day-end')).status, person).toBe(200)
      expect((await b.post('/api/v1/fees/day-end/close', {}, key())).status, person).toBe(403)
    }
    expect((await (await p.as('teacher')).get('/api/v1/fees/day-end')).status).toBe(403)
  })

  it('closing freezes the totals and locks the counter: a closed day refuses collections; closing twice is 409', async () => {
    const accountant = await p.as('accountant')
    const open = (await accountant.get<ApiDayEnd>('/api/v1/fees/day-end')).body
    const r = await accountant.post<ApiDayEnd>('/api/v1/fees/day-end/close', {}, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.open).toBe(false)
    expect(r.body.closing).toMatchObject({ date: TODAY, slipNo: 'DS-261002', depositedPaise: 0 })
    expect(r.body.closing!.totals).toEqual(open.totals)
    expect(r.body.closing!.toDepositPaise).toBe(open.totals.cashPaise + open.totals.instrumentsPaise)
    // The cheque taken today is now with the bank.
    expect(r.body.receipts.find((x) => x.mode === 'cheque')?.instrumentStatus).toBe('in_clearing')

    const before = await nextValue()
    const refused = await collect({ studentId: students.dev, amountPaise: rupees(100), mode: 'cash' })
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ error: { code: 'counter_closed' } })
    expect(await nextValue()).toBe(before)
    expect((await accountant.post('/api/v1/fees/day-end/close', {}, key())).status).toBe(409)
    const audit = await q(`SELECT 1 FROM audit_log WHERE school_id = $1 AND action = 'day.close'`, [p.h.a.id])
    expect(audit).toHaveLength(1)
  })

  it('after the close only a bounced cheque or DD can be cancelled (cash handed back is a refund); totals stay frozen', async () => {
    const accountant = await p.as('accountant')
    const before = (await accountant.get<ApiDayEnd>('/api/v1/fees/day-end')).body
    const cash = before.receipts.find((x) => x.mode === 'cash' && x.status === 'issued')!
    const refused = await accountant.post(
      `/api/v1/fees/receipts/${cash.id}/cancel`,
      { reason: 'Parent asked back' },
      key(),
    )
    expect(refused.status).toBe(409)
    expect(JSON.stringify(refused.body)).toMatch(/refund/)
    const cheque = before.receipts.find((x) => x.mode === 'cheque')!
    const bounced = await accountant.post<ApiReceipt>(
      `/api/v1/fees/receipts/${cheque.id}/cancel`,
      { reason: 'Cheque returned unpaid' },
      key(),
    )
    expect(bounced.status, JSON.stringify(bounced.body)).toBe(200)
    expect(bounced.body.status).toBe('cancelled')
    const after = (await accountant.get<ApiDayEnd>('/api/v1/fees/day-end')).body
    expect(after.totals).toEqual(before.totals)
  })

  it('an earlier day nobody closed can still be closed; a future day can’t', async () => {
    const accountant = await p.as('accountant')
    // A day that took no money isn't closed after the fact.
    expect((await accountant.post('/api/v1/fees/day-end/close', { date: '2026-09-30' }, key())).status).toBe(400)
    // 1 October: a receipt was taken (as if before School OS's clock moved on) and nobody closed the day.
    await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      collectPayment(scope, {
        studentId: students.dev,
        amountPaise: rupees(10),
        mode: 'cash',
        actor: { userId: null, name: 'Yesterday' },
        idempotencyKey: null,
        now: new Date('2026-10-01T06:00:00.000Z'),
      }),
    )
    const missed = await accountant.post<ApiDayEnd>('/api/v1/fees/day-end/close', { date: '2026-10-01' }, key())
    expect(missed.status, JSON.stringify(missed.body)).toBe(200)
    expect(missed.body).toMatchObject({ date: '2026-10-01', open: false, closing: { slipNo: 'DS-261001' } })
    expect((await accountant.post('/api/v1/fees/day-end/close', { date: '2026-10-01' }, key())).status).toBe(409)
    expect((await accountant.post('/api/v1/fees/day-end/close', { date: '2026-10-03' }, key())).status).toBe(400)
  })

  it('bank deposits are matched to the closing, never more than it had to deposit, dated from the closing to today', async () => {
    const accountant = await p.as('accountant')
    const list = await accountant.get<ApiClosingsPage>('/api/v1/fees/day-closings')
    expect(list.status).toBe(200)
    const closing = list.body.closings.find((c) => c.date === TODAY)!
    expect(closing).toBeDefined()
    const path = `/api/v1/fees/day-closings/${closing.id}/deposits`
    const too = await accountant.post(
      path,
      {
        depositedOn: TODAY,
        amountPaise: closing.toDepositPaise + 1,
        reference: 'SLIP-1',
      },
      key(),
    )
    expect(too.status).toBe(400)
    const early = await accountant.post(
      path,
      { depositedOn: '2026-10-01', amountPaise: 100, reference: 'SLIP-1' },
      key(),
    )
    expect(early.status).toBe(400)
    const future = await accountant.post(
      path,
      { depositedOn: '2026-10-03', amountPaise: 100, reference: 'SLIP-1' },
      key(),
    )
    expect(future.status).toBe(400)
    const cash = await accountant.post<ApiDayClosing>(
      path,
      { depositedOn: TODAY, amountPaise: closing.totals.cashPaise, reference: 'CANARA-0042', note: 'Cash' },
      key(),
    )
    expect(cash.status, JSON.stringify(cash.body)).toBe(201)
    expect(cash.body.depositedPaise).toBe(closing.totals.cashPaise)
    const rest = await accountant.post<ApiDayClosing>(
      path,
      { depositedOn: TODAY, amountPaise: closing.totals.instrumentsPaise, reference: 'CANARA-0043' },
      key(),
    )
    expect(rest.body.depositedPaise).toBe(closing.toDepositPaise)
    expect(rest.body.deposits.map((d) => d.reference)).toEqual(['CANARA-0042', 'CANARA-0043'])
    expect((await accountant.post(path, { depositedOn: TODAY, amountPaise: 1, reference: 'X' }, key())).status).toBe(
      400,
    )
    const admin = await p.as('admin')
    expect((await admin.post(path, { depositedOn: TODAY, amountPaise: 1, reference: 'X' }, key())).status).toBe(403)
  })
})

describe('append-only and school isolation', () => {
  it('payments, receipts, cancellations, closings and deposits refuse UPDATE, DELETE and TRUNCATE for every role', async () => {
    for (const table of [
      'fee_payments',
      'fee_receipts',
      'fee_receipt_cancellations',
      'day_closings',
      'bank_deposits',
    ]) {
      for (const statement of [
        `UPDATE ${table} SET created_at = now() WHERE false`,
        `DELETE FROM ${table} WHERE school_id = '${p.h.a.id}'`,
        `TRUNCATE ${table} CASCADE`,
        `SET LOCAL session_replication_role = replica; DELETE FROM ${table} WHERE school_id = '${p.h.a.id}'`,
        `SELECT set_config('app.ledger_purge', '${p.h.a.id}', true); DELETE FROM ${table} WHERE school_id = '${p.h.a.id}'`,
      ]) {
        const client = await p.h.db.pool.connect()
        try {
          await client.query('BEGIN')
          const error = await client.query(statement).catch((e: { code?: string }) => e)
          expect((error as { code?: string }).code, statement).toBe('23001')
        } finally {
          await client.query('ROLLBACK')
          client.release()
        }
      }
    }
  })

  it('school B never reaches school A’s counter', async () => {
    const adminB = await p.as('adminB')
    const [receipt] = await q<{ id: string }>(`SELECT id FROM fee_receipts WHERE school_id = $1 LIMIT 1`, [p.h.a.id])
    expect((await adminB.get(`/api/v1/fees/receipts/${receipt!.id}`)).status).toBe(404)
    const dayB = await adminB.get<ApiDayEnd>('/api/v1/fees/day-end')
    expect(dayB.status).toBe(200)
    expect(dayB.body.receipts).toEqual([])
    expect(dayB.body.closing).toBeNull()
    expect(dayB.body.open).toBe(true)
    expect((await adminB.get<ApiClosingsPage>('/api/v1/fees/day-closings')).body.closings).toEqual([])
    // As school B, inside the database: none of A's rows, and no write reaches them.
    await withSchool(p.h.appDb, p.h.b.id, async ({ tx }) => {
      for (const table of [
        'fee_payments',
        'fee_receipts',
        'fee_receipt_cancellations',
        'day_closings',
        'bank_deposits',
      ]) {
        const { rows } = await tx.execute<{ n: number }>(sql.raw(`SELECT count(*)::int AS n FROM ${table}`))
        expect(rows[0]!.n, table).toBe(0)
      }
      const { rows } = await tx.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM number_series WHERE school_id = ${p.h.a.id}`,
      )
      expect(rows[0]!.n).toBe(0)
    })
  })
})
