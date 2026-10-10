// Concessions, late fees, credits and refunds end to end against Postgres (Prompt 18; PRD FEE-6, FEE-7): a request and
// its approval taking the amount off the unpaid instalments latest first (Finance approve, audited, once); the rule
// switches (versioned); the daily late-fee job (exactly one charge when run twice the same day or at the same moment,
// holidays skipped, the cap); an overpayment held as credit and used up by the next charge; refunds (approval, a
// ledger entry naming the original receipt, money handed back after the day closed); two guardians paying parts of one
// instalment; concurrent writers on one account; and school B never reaching any of it.
//
// School A (people harness): Asha and Chitra in 1-A, Bharat and Dev in 2-A, each charged ₹10,000 a term for three
// terms (10 Jun, 10 Jul, 15 Sep). The clock starts on Friday 2 October 2026, 10:00 IST: every term is overdue.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiReceipt, CollectBody } from '@shared/fee-counter'
import type {
  ApiConcessionRequest,
  ApiConcessionRule,
  ApiConcessions,
  ApiLateFeeRule,
  ApiLateFeeRun,
  ApiRefund,
} from '@shared/fee-concessions'
import type { ApiFeeAccount } from '@shared/fee-setup'
import { concessionRules } from '../../db/fees-schema'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { runLateFeeJob } from '../../fees/late-fee-job'
import { runLateFeesInChunks } from '../../fees/late-fees'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { uuidv7 } from '../../lib/uuid'
import { csv, ImportClient } from './imports-harness'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
const rupees = (n: number) => n * 100
let students: Record<'asha' | 'bharat' | 'chitra' | 'dev', string>
let admission: Record<'asha' | 'bharat' | 'chitra' | 'dev', string>

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
/** Moves the clock to 10:00 IST on a day; sessions are signed in again (days ahead, the old ones have ended). */
const at = (iso: string) => {
  p.h.runtime.clock.set(`${iso}T04:30:00.000Z`)
  sessions.clear()
}

const sessions = new Map<Person, Browser>()
/** A signed-in browser for a person (the people harness's people), signed in again after the clock moves. */
async function as(person: Person): Promise<Browser> {
  const known = sessions.get(person)
  if (known) return known
  const browser = new Browser(p.h.app, person === 'adminB' ? p.h.b.subdomain : p.h.a.subdomain)
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', {
    identifier: `${person.toLowerCase()}@people.example`,
    password: PASSWORD,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  sessions.set(person, browser)
  return browser
}

async function write<T>(person: Person, method: 'POST' | 'PUT', path: string, body: unknown, headers = key()) {
  return (await as(person)).request<T>(method, `/api/v1${path}`, body, headers)
}

async function account(studentId: string): Promise<ApiFeeAccount> {
  const r = await (await as('accountant')).get<ApiFeeAccount>(`/api/v1/fees/accounts/${studentId}`)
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

const terms = (a: ApiFeeAccount) =>
  a.instalments.filter((i) => i.kind === 'instalment').map((i) => [i.name, i.amountPaise, i.remainingPaise])

async function collect(body: CollectBody) {
  const r = await write<ApiReceipt>('accountant', 'POST', '/fees/counter/collect', body)
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

async function ask(person: Person, body: Record<string, unknown>) {
  return write<ApiConcessionRequest>(person, 'POST', '/fees/concessions/requests', body)
}

async function decide(person: Person, id: string, decision: 'approved' | 'rejected', note?: string) {
  return write<ApiConcessionRequest>(person, 'POST', `/fees/concessions/requests/${id}/decide`, {
    decision,
    ...(note ? { note } : {}),
  })
}

async function runNow() {
  const r = await write<ApiLateFeeRun>('accountant', 'POST', '/fees/late-fees/run', {})
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

const lateFees = (studentId: string) =>
  q<{ instalment: string; period: string; amount: number; on: string }>(
    `SELECT i.name AS instalment, e.late_fee_period::text AS period, e.amount_paise::int AS amount,
            e.effective_on::text AS on
       FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id JOIN instalments i ON i.id = e.instalment_id
      WHERE a.student_id = $1 AND e.entry_type = 'late_fee' ORDER BY i.seq, e.late_fee_period`,
    [studentId],
  )

const auditOf = (action: string) =>
  q<{ actor_type: string; entity_key: string | null; before: Record<string, unknown>; after: Record<string, unknown> }>(
    `SELECT actor_type, entity_key, before, after FROM audit_log WHERE school_id = $1 AND action = $2 ORDER BY occurred_at, id`,
    [p.h.a.id, action],
  )

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; first_name: string; admission_no: string }>(
    `SELECT id, first_name, admission_no FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [p.h.a.id],
  )
  const of = (name: string) => rows.find((r) => r.first_name === name)!
  students = { asha: of('Asha').id, bharat: of('Bharat').id, chitra: of('Chitra').id, dev: of('Dev').id }
  admission = {
    asha: of('Asha').admission_no,
    bharat: of('Bharat').admission_no,
    chitra: of('Chitra').admission_no,
    dev: of('Dev').admission_no,
  }
  for (const schoolId of [p.h.a.id, p.h.b.id]) {
    await withSchool(p.h.appDb, schoolId, async (scope) => {
      const year = (await feeYear(scope))!
      const actor = { userId: null, name: 'Concessions Test' }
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
      const base = { schoolId, academicYearId: year.id, version: 1, createdByName: 'Concessions Test' }
      const made = Date.parse('2026-04-01T00:00:00Z')
      await scope.tx.insert(concessionRules).values([
        {
          ...base,
          id: uuidv7(),
          ruleKey: 'sibling',
          name: 'Sibling discount',
          kind: 'percent',
          percentBp: 1_000,
          capPaise: rupees(3_000),
          appliesTo: 'tuition',
          automatic: 'sibling',
          eligibility: 'Younger siblings',
          approverRole: 'accountant',
          active: true,
          createdAt: new Date(made),
        },
        {
          ...base,
          id: uuidv7(),
          ruleKey: 'staff',
          name: 'Staff ward',
          kind: 'percent',
          percentBp: 5_000,
          appliesTo: 'tuition',
          eligibility: 'Children of staff',
          approverRole: 'principal',
          active: true,
          createdAt: new Date(made + 1),
        },
        {
          ...base,
          id: uuidv7(),
          ruleKey: 'merit',
          name: 'Merit scholarship',
          kind: 'fixed',
          amountPaise: rupees(5_000),
          appliesTo: 'all',
          eligibility: 'Top performers',
          approverRole: 'principal',
          active: true,
          createdAt: new Date(made + 2),
        },
        {
          ...base,
          id: uuidv7(),
          ruleKey: 'mgmt',
          name: 'Management discretionary',
          kind: 'discretionary',
          appliesTo: 'all',
          eligibility: 'Case by case',
          approverRole: 'principal',
          active: true,
          createdAt: new Date(made + 3),
        },
      ])
    })
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('concessions: request, approval latest first, the rule switches', { timeout: 30_000 }, () => {
  it('Merit for Asha: asked by the accountant, approved by the principal, ₹5,000 off Term 3; audited', async () => {
    const asked = await ask('accountant', {
      studentId: students.asha,
      ruleKey: 'merit',
      reason: 'Science Olympiad winner',
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect(asked.body).toMatchObject({
      ruleKey: 'merit',
      ruleName: 'Merit scholarship',
      amountPaise: rupees(5_000),
      status: 'pending',
      decision: null,
      student: { id: students.asha, admissionNo: admission.asha, sectionLabel: '1-A' },
    })
    const before = await account(students.asha)
    expect(before.balancePaise).toBe(rupees(30_000))
    // Nothing comes off until it is approved.
    expect(await ledgerSum(students.asha)).toBe(rupees(30_000))

    const approved = await decide('principal', asked.body.id, 'approved', 'Well done')
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(approved.body).toMatchObject({
      status: 'approved',
      decision: { appliedPaise: rupees(5_000), note: 'Well done', on: '2026-10-02' },
    })
    const after = await account(students.asha)
    expect(terms(after)).toEqual([
      ['Term 1', rupees(10_000), rupees(10_000)],
      ['Term 2', rupees(10_000), rupees(10_000)],
      ['Term 3', rupees(5_000), rupees(5_000)],
    ])
    expect(after.balancePaise).toBe(rupees(25_000))
    expect(after.balancePaise).toBe(await ledgerSum(students.asha))
    expect(after.concessions).toEqual([{ name: 'Merit scholarship', amountPaise: rupees(5_000) }])
    const entries = await q<{ amount: number; request: string; rule_key: string }>(
      `SELECT e.amount_paise::int AS amount, e.concession_request_id AS request, r.rule_key
         FROM ledger_entries e JOIN concession_rules r ON r.id = e.concession_rule_id
        WHERE e.entry_type = 'concession' AND e.concession_request_id IS NOT NULL`,
    )
    expect(entries).toEqual([{ amount: -rupees(5_000), request: asked.body.id, rule_key: 'merit' }])
    expect((await auditOf('concession.request')).at(-1)?.after).toMatchObject({ rule: 'merit', amount: '₹5,000' })
    expect((await auditOf('concession.approve')).at(-1)).toMatchObject({
      actor_type: 'user',
      before: { status: 'pending' },
      after: { status: 'approved', applied: '₹5,000' },
    })
    const tab = await (await as('accountant')).get<ApiConcessions>('/api/v1/fees/concessions')
    expect(tab.body.register).toEqual([
      expect.objectContaining({
        ruleKey: 'merit',
        amountPaise: rupees(5_000),
        student: expect.objectContaining({ id: students.asha }),
      }),
    ])
    expect(tab.body.rules.map((r) => [r.key, r.students])).toEqual([
      ['sibling', 0],
      ['staff', 0],
      ['merit', 1],
      ['mgmt', 0],
    ])
  })

  it('Staff ward works out its own amount (50% of tuition) and runs back from Term 3 into Term 2', async () => {
    const asked = await ask('accountant', {
      studentId: students.bharat,
      ruleKey: 'staff',
      reason: 'Mother joined as lab assistant',
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect(asked.body.amountPaise).toBe(rupees(15_000))
    expect((await decide('accountant', asked.body.id, 'approved')).status).toBe(200)
    expect(terms(await account(students.bharat))).toEqual([
      ['Term 1', rupees(10_000), rupees(10_000)],
      ['Term 2', rupees(5_000), rupees(5_000)],
      ['Term 3', 0, 0],
    ])
  })

  it('never more than is unpaid: Chitra paid ₹25,000, so ₹8,000 asked comes to ₹5,000 off Term 3', async () => {
    await collect({ studentId: students.chitra, amountPaise: rupees(25_000), mode: 'cash' })
    const asked = await ask('accountant', {
      studentId: students.chitra,
      ruleKey: 'mgmt',
      amountPaise: rupees(8_000),
      reason: 'Father lost his job in August',
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    const done = await decide('principal', asked.body.id, 'approved')
    expect(done.body.decision).toMatchObject({ appliedPaise: rupees(5_000) })
    const after = await account(students.chitra)
    expect(after.balancePaise).toBe(0)
    expect(after.instalments.every((i) => i.status === 'paid')).toBe(true)
  })

  it('a rejection writes nothing to the ledger; a request is decided once', async () => {
    const asked = await ask('accountant', {
      studentId: students.dev,
      ruleKey: 'mgmt',
      amountPaise: rupees(2_000),
      reason: 'Family asked for relief',
    })
    const before = await ledgerSum(students.dev)
    const rejected = await decide('principal', asked.body.id, 'rejected', 'Not eligible this term')
    expect(rejected.body).toMatchObject({ status: 'rejected', decision: { appliedPaise: null } })
    expect(await ledgerSum(students.dev)).toBe(before)
    const again = await decide('principal', asked.body.id, 'approved')
    expect(again.status).toBe(409)
    expect(JSON.stringify(again.body)).toMatch(/already rejected/)
  })

  it('refuses the sibling rule (automatic), a discretionary request without an amount, a fixed one with one, a duplicate', async () => {
    const cases: [Record<string, unknown>, number, RegExp][] = [
      [{ studentId: students.dev, ruleKey: 'sibling', reason: 'Has a sister here' }, 409, /applied when fee accounts/],
      [{ studentId: students.dev, ruleKey: 'mgmt', reason: 'Hardship case' }, 400, /Enter the amount/],
      [{ studentId: students.dev, ruleKey: 'merit', amountPaise: 100, reason: 'Topper again' }, 400, /own amount/],
      [{ studentId: students.dev, ruleKey: 'nope', reason: 'Some reason' }, 404, /No such concession rule/],
      [{ studentId: students.asha, ruleKey: 'merit', reason: 'Asked twice' }, 409, /already has Merit/],
      [{ studentId: students.dev, ruleKey: 'merit', reason: 'abc' }, 400, /./],
    ]
    for (const [body, status, message] of cases) {
      const r = await ask('accountant', body)
      expect(r.status, JSON.stringify(body)).toBe(status)
      expect(JSON.stringify(r.body)).toMatch(message)
    }
  })

  it('who may: a teacher and the admin can’t ask; the admin can’t approve (Finance approve)', async () => {
    const body = { studentId: students.dev, ruleKey: 'merit', reason: 'District topper' }
    expect((await ask('teacher', body)).status).toBe(403)
    expect((await ask('admin', body)).status).toBe(403)
    const asked = await ask('accountant', body)
    expect((await decide('admin', asked.body.id, 'approved')).status).toBe(403)
    expect((await decide('teacher', asked.body.id, 'approved')).status).toBe(403)
    // Still pending: decided below, after the rule is paused.
    const tab = await (await as('admin')).get<ApiConcessions>('/api/v1/fees/concessions')
    expect(tab.status).toBe(200)
    expect(tab.body.requests[0]).toMatchObject({ id: asked.body.id, status: 'pending' })
  })

  it('a paused rule takes no new requests but its pending ones can be decided; each switch is a new version', async () => {
    const paused = await write<ApiConcessionRule>('accountant', 'PUT', '/fees/concession-rules/merit/active', {
      active: false,
    })
    expect(paused.status, JSON.stringify(paused.body)).toBe(200)
    expect(paused.body).toMatchObject({ key: 'merit', version: 2, active: false })
    const refused = await ask('accountant', { studentId: students.bharat, ruleKey: 'merit', reason: 'Debate champion' })
    expect(refused.status).toBe(409)
    expect(JSON.stringify(refused.body)).toMatch(/paused/)
    const pending = (await (await as('accountant')).get<ApiConcessions>('/api/v1/fees/concessions')).body.requests[0]!
    expect((await decide('principal', pending.id, 'approved')).status).toBe(200)
    expect(terms(await account(students.dev))).toEqual([
      ['Term 1', rupees(10_000), rupees(10_000)],
      ['Term 2', rupees(10_000), rupees(10_000)],
      ['Term 3', rupees(5_000), rupees(5_000)],
    ])
    // Switching it to what it is changes nothing; back on is version 3. Versions are rows, never edits.
    const same = await write<ApiConcessionRule>('accountant', 'PUT', '/fees/concession-rules/merit/active', {
      active: false,
    })
    expect(same.body.version).toBe(2)
    const resumed = await write<ApiConcessionRule>('accountant', 'PUT', '/fees/concession-rules/merit/active', {
      active: true,
    })
    expect(resumed.body).toMatchObject({ version: 3, active: true })
    expect(
      await q(
        `SELECT version, active FROM concession_rules WHERE rule_key = 'merit' AND school_id = $1 ORDER BY version`,
        [p.h.a.id],
      ),
    ).toEqual([
      { version: 1, active: true },
      { version: 2, active: false },
      { version: 3, active: true },
    ])
    expect((await auditOf('concession_rule.update')).map((a) => a.after)).toEqual([
      { version: 2, active: false },
      { version: 3, active: true },
    ])
  })

  it('two approvals of one request at once: one applies, the other is refused; the entries go in once', async () => {
    const asked = await ask('accountant', {
      studentId: students.asha,
      ruleKey: 'staff',
      reason: 'Father joined as driver',
    })
    expect(asked.body.amountPaise).toBe(rupees(15_000))
    const [a, b] = await Promise.all([
      decide('principal', asked.body.id, 'approved'),
      decide('accountant', asked.body.id, 'approved'),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const n = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ledger_entries WHERE concession_request_id = $1`, [
      asked.body.id,
    ])
    // ₹15,000 latest first: Term 3's ₹5,000 left, then ₹10,000 of Term 2: two entries.
    expect(n[0]!.n).toBe(2)
    expect(terms(await account(students.asha))).toEqual([
      ['Term 1', rupees(10_000), rupees(10_000)],
      ['Term 2', 0, 0],
      ['Term 3', 0, 0],
    ])
    expect(
      await q(`SELECT count(*)::int AS n FROM concession_decisions WHERE request_id = $1`, [asked.body.id]),
    ).toEqual([{ n: 1 }])
  })

  it('a replayed Idempotency-Key gives the first answer and asks for nothing again', async () => {
    const headers = key()
    const body = { studentId: students.bharat, ruleKey: 'mgmt', amountPaise: rupees(1_000), reason: 'Flood relief' }
    const first = await write<ApiConcessionRequest>('accountant', 'POST', '/fees/concessions/requests', body, headers)
    const second = await write<ApiConcessionRequest>('accountant', 'POST', '/fees/concessions/requests', body, headers)
    expect(second.status).toBe(201)
    expect(second.body.id).toBe(first.body.id)
    expect(await q(`SELECT count(*)::int AS n FROM concession_requests WHERE reason = 'Flood relief'`)).toEqual([
      { n: 1 },
    ])
    expect((await decide('principal', first.body.id, 'rejected')).status).toBe(200)
  })
})

describe('two guardians paying parts of one instalment', { timeout: 30_000 }, () => {
  it('each payment names its payer; the account shows each one’s share of Term 1', async () => {
    const before = await account(students.asha)
    expect(before.guardians.length).toBeGreaterThanOrEqual(2)
    const [g1, g2] = before.guardians
    const first = await collect({
      studentId: students.asha,
      amountPaise: rupees(6_000),
      mode: 'cash',
      payerGuardianId: g1!.id,
    })
    const second = await collect({
      studentId: students.asha,
      amountPaise: rupees(4_000),
      mode: 'upi',
      reference: 'UPI-9921',
      payerGuardianId: g2!.id,
    })
    expect(first.payerName).toBe(g1!.name)
    expect(second.payerName).toBe(g2!.name)
    expect(first.lines).toEqual([{ label: 'Term 1 (part)', amountPaise: rupees(6_000) }])
    expect(second.lines).toEqual([{ label: 'Term 1', amountPaise: rupees(4_000) }])
    const after = await account(students.asha)
    const term1 = after.instalments.find((i) => i.name === 'Term 1')!
    expect(term1).toMatchObject({ status: 'paid', paidPaise: rupees(10_000) })
    expect(term1.paidBy).toEqual([
      { name: g1!.name, amountPaise: rupees(6_000) },
      { name: g2!.name, amountPaise: rupees(4_000) },
    ])
    expect(after.payers).toEqual([
      { guardianId: g1!.id, name: g1!.name, paidPaise: rupees(6_000) },
      { guardianId: g2!.id, name: g2!.name, paidPaise: rupees(4_000) },
    ])
    expect(after.payments.map((x) => x.payerName).sort()).toEqual([g1!.name, g2!.name].sort())
    expect(after.ledger.filter((e) => e.type === 'payment').map((e) => e.payerName)).toEqual([g1!.name, g2!.name])
    expect(after.balancePaise).toBe(0)
  })

  it('refuses a payer who isn’t one of the student’s guardians', async () => {
    const other = (await account(students.dev)).guardians[0]!
    const r = await write('accountant', 'POST', '/fees/counter/collect', {
      studentId: students.bharat,
      amountPaise: rupees(100),
      mode: 'cash',
      payerGuardianId: other.id,
    })
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.body)).toMatch(/one of this student/)
  })
})

describe('advance payments held as credit', { timeout: 60_000 }, () => {
  let creditReceipt: ApiReceipt

  it('more than is owed is no longer refused: the rest is held as credit, shown on the account and the receipt', async () => {
    creditReceipt = await collect({ studentId: students.chitra, amountPaise: rupees(1_000), mode: 'cash' })
    expect(creditReceipt).toMatchObject({
      head: 'Advance (credit)',
      lines: [{ label: 'Advance (credit)', amountPaise: rupees(1_000) }],
      balanceAfterPaise: -rupees(1_000),
    })
    const a = await account(students.chitra)
    expect(a).toMatchObject({ advancePaise: rupees(1_000), balancePaise: -rupees(1_000) })
    expect(a.balancePaise).toBe(await ledgerSum(students.chitra))
  })

  it('the next charge uses the credit up: an opening balance of ₹600 brought forward is paid from it', async () => {
    const importer = new ImportClient(p, await as('accountant'), 'opening_balances')
    let batch = await importer.upload(
      'Old balances.csv',
      csv([
        ['Admission no', 'Student name', 'Opening balance (₹)', 'As of (DD/MM/YYYY)', 'Note'],
        [admission.chitra, '', '600', '31/03/2026', 'Bus fee of 2025-26'],
      ]),
    )
    batch = await importer.validate(batch)
    batch = await importer.commit(batch)
    expect(batch.status).toBe('committed')
    const a = await account(students.chitra)
    expect(a.instalments[0]).toMatchObject({ kind: 'brought_forward', amountPaise: rupees(600), status: 'paid' })
    expect(a).toMatchObject({ advancePaise: rupees(400), balancePaise: -rupees(400) })
  })

  it('refunding the credit needs approval and a reason; approved, it is a ledger entry naming the receipt', async () => {
    const asked = await write<ApiRefund>('accountant', 'POST', '/fees/refunds', {
      receiptId: creditReceipt.id,
      amountPaise: rupees(400),
      mode: 'cash',
      reason: 'Advance returned to the family',
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect(asked.body).toMatchObject({ status: 'pending', receiptNo: creditReceipt.receiptNo, decision: null })
    // Waiting for approval: nothing in the ledger yet.
    expect((await account(students.chitra)).balancePaise).toBe(-rupees(400))
    const pending = await (await as('principal')).get<ApiRefund[]>('/api/v1/fees/refunds?status=pending')
    expect(pending.body.map((r) => r.id)).toEqual([asked.body.id])

    expect(
      (await write('admin', 'POST', `/fees/refunds/${asked.body.id}/decide`, { decision: 'approved' })).status,
    ).toBe(403)
    const approved = await write<ApiRefund>('principal', 'POST', `/fees/refunds/${asked.body.id}/decide`, {
      decision: 'approved',
    })
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(approved.body).toMatchObject({ status: 'approved', decision: { on: '2026-10-02' } })
    const a = await account(students.chitra)
    expect(a).toMatchObject({ advancePaise: 0, balancePaise: 0, refundedPaise: rupees(400) })
    expect(a.ledger.at(-1)).toMatchObject({
      type: 'refund',
      amountPaise: rupees(400),
      receiptNo: creditReceipt.receiptNo,
      note: 'Advance returned to the family',
    })
    const receipt = await (await as('accountant')).get<ApiReceipt>(`/api/v1/fees/receipts/${creditReceipt.id}`)
    expect(receipt.body).toMatchObject({
      refundedPaise: rupees(400),
      refunds: [expect.objectContaining({ status: 'approved' })],
    })
    expect((await auditOf('fee_refund.approve')).at(-1)).toMatchObject({
      entity_key: creditReceipt.receiptNo,
      before: { status: 'pending' },
      after: { status: 'approved' },
    })
    const twice = await write('principal', 'POST', `/fees/refunds/${asked.body.id}/decide`, { decision: 'approved' })
    expect(twice.status).toBe(409)
  })

  it('never more than the receipt took; a rejected refund writes nothing; a teacher can’t ask', async () => {
    const tooMuch = await write('accountant', 'POST', '/fees/refunds', {
      receiptId: creditReceipt.id,
      amountPaise: rupees(700),
      mode: 'cash',
      reason: 'More back please',
    })
    expect(tooMuch.status).toBe(409)
    expect(JSON.stringify(tooMuch.body)).toMatch(/Only ₹600/)
    expect(
      (
        await write('teacher', 'POST', '/fees/refunds', {
          receiptId: creditReceipt.id,
          amountPaise: rupees(100),
          mode: 'cash',
          reason: 'Teacher asked',
        })
      ).status,
    ).toBe(403)
    const asked = await write<ApiRefund>('accountant', 'POST', '/fees/refunds', {
      receiptId: creditReceipt.id,
      amountPaise: rupees(100),
      mode: 'upi',
      reference: 'UPI-REF-1',
      reason: 'Asked by the father',
    })
    const before = await ledgerSum(students.chitra)
    const rejected = await write<ApiRefund>('principal', 'POST', `/fees/refunds/${asked.body.id}/decide`, {
      decision: 'rejected',
      note: 'Nothing is owed back',
    })
    expect(rejected.body).toMatchObject({ status: 'rejected', decision: { note: 'Nothing is owed back' } })
    expect(await ledgerSum(students.chitra)).toBe(before)
  })
})

describe('the late-fee job: from the school’s rule, once per instalment and period', { timeout: 60_000 }, () => {
  const rule = (over: Record<string, unknown> = {}) => ({
    baseVersion: null,
    kind: 'fixed',
    amountPaise: rupees(50),
    per: 'day',
    graceDays: 7,
    capPaise: rupees(150),
    active: true,
    ...over,
  })

  it('the rule is a versioned setting: Finance edit sets it, from today; an edit on an old version is a 409', async () => {
    expect((await (await as('accountant')).get('/api/v1/fees/late-fee-rule')).body).toBeNull()
    expect((await write('admin', 'PUT', '/fees/late-fee-rule', rule())).status).toBe(403)
    const set = await write<ApiLateFeeRule>('accountant', 'PUT', '/fees/late-fee-rule', rule())
    expect(set.status, JSON.stringify(set.body)).toBe(200)
    expect(set.body).toMatchObject({ version: 1, amountPaise: rupees(50), per: 'day', effectiveFrom: '2026-10-02' })
    expect((await write('accountant', 'PUT', '/fees/late-fee-rule', rule())).status).toBe(409)
    expect(
      (await write('accountant', 'PUT', '/fees/late-fee-rule', rule({ baseVersion: 1, kind: 'percent' }))).status,
    ).toBe(400)
    expect((await auditOf('late_fee_rule.update')).at(-1)?.after).toMatchObject({
      version: 1,
      amount: '₹50',
      per: 'day',
    })
  })

  it('run twice the same day: exactly one charge per overdue instalment', async () => {
    // Overdue now: Bharat's Term 1 and Term 2, Dev's three terms (Asha and Chitra owe nothing).
    const first = await runNow()
    expect(first).toEqual({
      date: '2026-10-02',
      charged: 5,
      amountPaise: rupees(250),
      accounts: 2,
      skipped: null,
      unreadable: 0,
    })
    const second = await runNow()
    expect(second).toMatchObject({ charged: 0, amountPaise: 0 })
    // The daily job itself, the same day: nothing more either.
    expect(await runLateFeeJob({ db: p.h.appDb, clock: p.h.runtime.clock, log: p.h.runtime.deps.log })).toEqual({
      schools: 1,
      charged: 0,
    })
    expect(await lateFees(students.dev)).toEqual([
      { instalment: 'Term 1', period: '2026-10-02', amount: rupees(50), on: '2026-10-02' },
      { instalment: 'Term 2', period: '2026-10-02', amount: rupees(50), on: '2026-10-02' },
      { instalment: 'Term 3', period: '2026-10-02', amount: rupees(50), on: '2026-10-02' },
    ])
    const dev = await account(students.dev)
    expect(dev.lateFeePaise).toBe(rupees(150))
    expect(dev.instalments.filter((i) => i.kind === 'late_fee').map((i) => [i.name, i.amountPaise])).toEqual([
      ['Term 1 late fee', rupees(50)],
      ['Term 2 late fee', rupees(50)],
      ['Term 3 late fee', rupees(50)],
    ])
    expect(dev.balancePaise).toBe(await ledgerSum(students.dev))
    expect((await auditOf('late_fees.charge')).map((a) => [a.actor_type, a.after])).toEqual([
      ['user', { date: '2026-10-02', charged: 5, students: 2, amount: '₹250' }],
    ])
  })

  it('skips holidays (the school’s holiday list), and two runs at the same moment still charge once', async () => {
    await q(
      `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
       SELECT $1, $2, id, '2026-10-03', '2026-10-04', 'Long weekend', 'school' FROM academic_years
        WHERE school_id = $2 AND is_current`,
      [uuidv7(), p.h.a.id],
    )
    at('2026-10-03')
    expect(await runNow()).toMatchObject({ charged: 0 })
    at('2026-10-05')
    const actor = { userId: null, name: 'Race' }
    const now = p.h.runtime.clock.now()
    // Two runs at once, each working one account per transaction (the chunks a large school is run in).
    const runs = await Promise.all(
      [1, 2].map(() =>
        runLateFeesInChunks((fn) => withSchool(p.h.appDb, p.h.a.id, fn), {
          today: '2026-10-05',
          actor,
          now,
          maxAccounts: 1,
        }),
      ),
    )
    expect(runs[0]!.charged + runs[1]!.charged).toBe(5)
    expect((await lateFees(students.dev)).map((f) => f.period)).toEqual([
      '2026-10-02',
      '2026-10-05',
      '2026-10-02',
      '2026-10-05',
      '2026-10-02',
      '2026-10-05',
    ])
  })

  it('the daily job charges up to the cap (₹150 an instalment) and audits as the system; then nothing more', async () => {
    at('2026-10-06')
    expect(await runLateFeeJob({ db: p.h.appDb, clock: p.h.runtime.clock, log: p.h.runtime.deps.log })).toEqual({
      schools: 1,
      charged: 5,
    })
    expect((await auditOf('late_fees.charge')).at(-1)).toMatchObject({
      actor_type: 'system',
      after: { date: '2026-10-06', charged: 5 },
    })
    at('2026-10-07')
    expect(await runNow()).toMatchObject({ charged: 0 })
    const dev = await account(students.dev)
    expect(dev.lateFeePaise).toBe(rupees(450))
    expect(dev.instalments.filter((i) => i.kind === 'late_fee').every((i) => i.amountPaise === rupees(150))).toBe(true)
    expect(dev.balancePaise).toBe(await ledgerSum(students.dev))
  })

  it('switched off, it charges nothing; school B (no rule) is never touched', async () => {
    const current = (await (await as('accountant')).get<ApiLateFeeRule>('/api/v1/fees/late-fee-rule')).body
    const off = await write<ApiLateFeeRule>(
      'accountant',
      'PUT',
      '/fees/late-fee-rule',
      rule({ baseVersion: current.version, active: false, capPaise: rupees(1_000) }),
    )
    expect(off.body).toMatchObject({ version: 2, active: false })
    at('2026-10-08')
    expect(await runNow()).toMatchObject({ charged: 0, skipped: 'inactive' })
    expect(
      await q(`SELECT count(*)::int AS n FROM ledger_entries WHERE school_id = $1 AND entry_type = 'late_fee'`, [
        p.h.b.id,
      ]),
    ).toEqual([{ n: 0 }])
    expect(await q(`SELECT id FROM late_fee_schools()`)).toEqual([])
  })
})

describe(
  'refunds after the day closed, and receipts that can’t be both cancelled and refunded',
  { timeout: 30_000 },
  () => {
    it('cash handed back after the close: cancelling is refused, a refund (approved) gives it back', async () => {
      at('2026-10-09')
      const before = await account(students.bharat)
      const receipt = await collect({ studentId: students.bharat, amountPaise: rupees(5_000), mode: 'cash' })
      expect((await write('accountant', 'POST', '/fees/day-end/close', {})).status).toBe(200)
      const cancel = await write('principal', 'POST', `/fees/receipts/${receipt.id}/cancel`, {
        reason: 'Paid twice by mistake',
      })
      expect(cancel.status).toBe(409)
      expect(JSON.stringify(cancel.body)).toMatch(/refund/)
      const asked = await write<ApiRefund>('accountant', 'POST', '/fees/refunds', {
        receiptId: receipt.id,
        amountPaise: rupees(5_000),
        mode: 'cash',
        reason: 'Paid twice by mistake',
      })
      expect(asked.status).toBe(201)
      const approved = await write<ApiRefund>('principal', 'POST', `/fees/refunds/${asked.body.id}/decide`, {
        decision: 'approved',
      })
      expect(approved.status).toBe(200)
      const after = await account(students.bharat)
      expect(after.balancePaise).toBe(before.balancePaise)
      expect(after.balancePaise).toBe(await ledgerSum(students.bharat))
      expect(after.payments[0]).toMatchObject({
        receiptNo: receipt.receiptNo,
        status: 'issued',
        refundedPaise: rupees(5_000),
      })
      // Nothing was deleted: the receipt, its payment entry and the refund entry are all there.
      expect(
        await q(
          `SELECT entry_type, amount_paise::int AS amount FROM ledger_entries
          WHERE payment_id = (SELECT payment_id FROM fee_receipts WHERE id = $1) OR refund_id = $2 ORDER BY entry_no`,
          [receipt.id, asked.body.id],
        ),
      ).toEqual([
        { entry_type: 'payment', amount: -rupees(5_000) },
        { entry_type: 'refund', amount: rupees(5_000) },
      ])
    })

    it('a receipt with a refund waiting can’t be cancelled', async () => {
      at('2026-10-10')
      const receipt = await collect({ studentId: students.bharat, amountPaise: rupees(1_000), mode: 'cash' })
      const asked = await write<ApiRefund>('accountant', 'POST', '/fees/refunds', {
        receiptId: receipt.id,
        amountPaise: rupees(500),
        mode: 'cash',
        reason: 'Half of it back',
      })
      expect(asked.status).toBe(201)
      const cancel = await write('principal', 'POST', `/fees/receipts/${receipt.id}/cancel`, {
        reason: 'Entered by mistake',
      })
      expect(cancel.status).toBe(409)
      expect(JSON.stringify(cancel.body)).toMatch(/refund asked for or given/)
      expect(
        (await write('principal', 'POST', `/fees/refunds/${asked.body.id}/decide`, { decision: 'rejected' })).status,
      ).toBe(200)
      // Rejected: the receipt can be cancelled now (its day is still open).
      expect(
        (await write('principal', 'POST', `/fees/receipts/${receipt.id}/cancel`, { reason: 'Entered by mistake' }))
          .status,
      ).toBe(200)
      // And a cancelled receipt can't be refunded.
      const late = await write('accountant', 'POST', '/fees/refunds', {
        receiptId: receipt.id,
        amountPaise: rupees(100),
        mode: 'cash',
        reason: 'After cancelling',
      })
      expect(late.status).toBe(409)
    })
  },
)

describe('review guards', { timeout: 30_000 }, () => {
  it('no refund against a cheque or DD (it may still bounce)', async () => {
    at('2026-10-11')
    const cheque = await collect({
      studentId: students.bharat,
      amountPaise: rupees(1_000),
      mode: 'cheque',
      reference: '771234',
      bank: 'Canara Bank',
    })
    const r = await write('accountant', 'POST', '/fees/refunds', {
      receiptId: cheque.id,
      amountPaise: rupees(500),
      mode: 'cash',
      reason: 'Paid by mistake',
    })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/cheque, which may still bounce/)
  })

  it('a concession standing on the account without a request (made with the account) can’t be asked for again', async () => {
    // As account generation writes one (the concessions approved when the year opened): a concession entry, no request.
    await q(
      `INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, instalment_id, structure_id,
                                   concession_rule_id, effective_on, description, created_by_name)
       SELECT $1, a.school_id, a.id, 'concession', -100000, i.id, a.structure_id, r.id, '2026-06-01', 'Merit (Term 1)', 'Seed'
         FROM fee_accounts a JOIN instalments i ON i.structure_id = a.structure_id AND i.seq = 1
         JOIN concession_rules r ON r.school_id = a.school_id AND r.rule_key = 'merit' AND r.version = 1
        WHERE a.student_id = $2`,
      [uuidv7(), students.chitra],
    )
    const r = await ask('accountant', { studentId: students.chitra, ruleKey: 'merit', reason: 'Asked again' })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/already has Merit/)
  })
})

describe('concurrent writers on one account', { timeout: 60_000 }, () => {
  it('collections, a concession approval and refunds at once: every write lands, the balance is the sum of the ledger', async () => {
    at('2026-10-12')
    const asked = await ask('accountant', {
      studentId: students.dev,
      ruleKey: 'mgmt',
      amountPaise: rupees(3_000),
      reason: 'Second child fees',
    })
    expect(asked.status).toBe(201)
    const paid = await collect({ studentId: students.dev, amountPaise: rupees(2_000), mode: 'cash' })
    const before = await ledgerSum(students.dev)
    const results = await Promise.all([
      ...[1, 2, 3, 4].map(() =>
        write<ApiReceipt>('accountant', 'POST', '/fees/counter/collect', {
          studentId: students.dev,
          amountPaise: rupees(1_000),
          mode: 'cash',
        }),
      ),
      decide('principal', asked.body.id, 'approved'),
      write<ApiRefund>('accountant', 'POST', '/fees/refunds', {
        receiptId: paid.id,
        amountPaise: rupees(1_500),
        mode: 'cash',
        reason: 'Overpaid at the counter',
      }),
      write<ApiRefund>('accountant', 'POST', '/fees/refunds', {
        receiptId: paid.id,
        amountPaise: rupees(1_500),
        mode: 'cash',
        reason: 'Overpaid at the counter (again)',
      }),
    ])
    expect(results.slice(0, 4).map((r) => r.status)).toEqual([201, 201, 201, 201])
    expect(results[4]!.status).toBe(200)
    // Two refunds of ₹1,500 against a ₹2,000 receipt at the same moment: one waits, the other is refused.
    expect([results[5]!.status, results[6]!.status].sort()).toEqual([201, 409])
    const after = await account(students.dev)
    expect(after.balancePaise).toBe(await ledgerSum(students.dev))
    expect(after.balancePaise).toBe(before - rupees(4_000) - rupees(3_000))
    const seqs = (
      await q<{ seq: string }>(`SELECT seq FROM fee_receipts WHERE school_id = $1 ORDER BY seq`, [p.h.a.id])
    ).map((r) => Number(r.seq))
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
  })
})

describe('review guards, second pass', { timeout: 60_000 }, () => {
  const refund = async (receiptId: string, amountPaise: number, reason: string) => {
    const asked = await write<ApiRefund>('accountant', 'POST', '/fees/refunds', {
      receiptId,
      amountPaise,
      mode: 'cash',
      reason,
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    return asked.body
  }
  const approve = async (id: string) => {
    const r = await write<ApiRefund>('principal', 'POST', `/fees/refunds/${id}/decide`, { decision: 'approved' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }
  const shares = (a: ApiFeeAccount, name: string) =>
    a.instalments.flatMap((i) => i.paidBy.filter((x) => x.name === name)).reduce((sum, x) => sum + x.amountPaise, 0)

  it('a refund comes out of the payment it gives back: the other guardian’s payment still stands', async () => {
    at('2026-10-13')
    const before = await account(students.bharat)
    const [g1, g2] = before.guardians
    expect(g2).toBeDefined()
    expect(before.balancePaise).toBeGreaterThan(rupees(1_000))
    const fathers = await collect({
      studentId: students.bharat,
      amountPaise: rupees(700),
      mode: 'cash',
      payerGuardianId: g1!.id,
    })
    await collect({ studentId: students.bharat, amountPaise: rupees(300), mode: 'cash', payerGuardianId: g2!.id })
    const asked = await refund(fathers.id, rupees(700), 'Paid twice by mistake')
    await approve(asked.id)
    const after = await account(students.bharat)
    // The whole of the first payment is gone; the second (the newest credit) still pays ₹300 of what is owed.
    expect(shares(after, g1!.name)).toBe(shares(before, g1!.name))
    expect(shares(after, g2!.name)).toBe(shares(before, g2!.name) + rupees(300))
    expect(after.balancePaise).toBe(before.balancePaise - rupees(300))
    expect(after.balancePaise).toBe(await ledgerSum(students.bharat))
  })

  it('a family reads its account and receipts without the office’s notes, the guardians or who paid what', async () => {
    const child = (
      await q<{ student_id: string }>(
        `SELECT sg.student_id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
          WHERE g.school_id = $1 AND g.phone = $2 LIMIT 1`,
        [p.h.a.id, p.h.phoneA],
      )
    )[0]!.student_id
    const receipt = await collect({ studentId: child, amountPaise: rupees(500), mode: 'cash' })
    await refund(receipt.id, rupees(100), 'Office reason: counted wrongly')
    const office = await account(child)
    expect(office.guardians.length).toBeGreaterThan(0)
    const officeReceipt = (await (await as('accountant')).get<ApiReceipt>(`/api/v1/fees/receipts/${receipt.id}`)).body
    expect(officeReceipt.refunds[0]).toMatchObject({ reason: 'Office reason: counted wrongly', status: 'pending' })
    expect(officeReceipt.refunds[0]!.requestedByName).not.toBe('')

    const parent = await p.asParent()
    const mine = await parent.get<ApiFeeAccount>(`/api/v1/fees/accounts/${child}`)
    expect(mine.status, JSON.stringify(mine.body)).toBe(200)
    expect(mine.body.balancePaise).toBe(office.balancePaise)
    expect(mine.body.ledger.length).toBe(office.ledger.length)
    expect(mine.body.ledger.every((e) => e.note === null)).toBe(true)
    expect(mine.body.guardians).toEqual([])
    expect(mine.body.payers).toEqual([])
    expect(office.instalments.some((i) => i.paidBy.length > 0)).toBe(true)
    expect(mine.body.instalments.every((i) => i.paidBy.length === 0)).toBe(true)
    expect(mine.body.ledger.every((e) => e.payerName === null)).toBe(true)
    expect(mine.body.payments.every((x) => x.payerName === null)).toBe(true)
    const shown = await parent.get<ApiReceipt>(`/api/v1/fees/receipts/${receipt.id}`)
    expect(shown.status).toBe(200)
    expect(shown.body.refunds).toEqual([
      expect.objectContaining({
        amountPaise: rupees(100),
        status: 'pending',
        reason: '',
        note: null,
        requestedByName: '',
        decidedByName: null,
      }),
    ])
    expect(shown.body.payerName).toBeNull()
    // And none of the writes or the office's lists.
    for (const [method, path, body] of [
      [
        'POST',
        '/api/v1/fees/refunds',
        { receiptId: receipt.id, amountPaise: 100, mode: 'cash', reason: 'Give it back' },
      ],
      ['POST', `/api/v1/fees/refunds/${officeReceipt.refunds[0]!.id}/decide`, { decision: 'approved' }],
      ['POST', '/api/v1/fees/concessions/requests', { studentId: child, ruleKey: 'merit', reason: 'Please' }],
      ['POST', '/api/v1/fees/late-fees/run', {}],
    ] as const) {
      expect((await parent.request(method, path, body, key())).status, path).toBe(403)
    }
    expect((await parent.get('/api/v1/fees/refunds')).status).toBe(403)
    expect((await parent.get('/api/v1/fees/concessions')).status).toBe(403)
    expect((await parent.get('/api/v1/fees/late-fee-rule')).status).toBe(403)
  })

  it('late fees: an instalment opened again by a refund is late from the day after, not for the days it stood paid', async () => {
    // Monday 12 Oct was the concurrency test's day; today is Tuesday 13 Oct. Dev pays everything he owes.
    const owed = (await account(students.dev)).balancePaise
    expect(owed).toBeGreaterThan(rupees(2_000))
    const receipt = await collect({ studentId: students.dev, amountPaise: owed, mode: 'cash' })
    const current = (await (await as('accountant')).get<ApiLateFeeRule>('/api/v1/fees/late-fee-rule')).body
    const on = await write<ApiLateFeeRule>('accountant', 'PUT', '/fees/late-fee-rule', {
      baseVersion: current.version,
      kind: 'fixed',
      amountPaise: rupees(50),
      per: 'day',
      graceDays: 7,
      capPaise: rupees(5_000),
      active: true,
    })
    expect(on.body).toMatchObject({ active: true, effectiveFrom: '2026-10-13' })
    await runNow()
    const since = async () => (await lateFees(students.dev)).filter((f) => f.period >= '2026-10-13')
    expect(await since()).toEqual([])

    at('2026-10-15')
    const asked = await refund(receipt.id, rupees(2_000), 'Paid twice by mistake')
    await approve(asked.id)
    expect(terms(await account(students.dev)).some(([, , remaining]) => Number(remaining) > 0)).toBe(true)
    // The same night: nothing for 13, 14 or 15 Oct, when the instalment stood paid.
    await runNow()
    expect(await since()).toEqual([])
    at('2026-10-16')
    await runNow()
    const charged = await since()
    expect(charged.length).toBeGreaterThan(0)
    expect(charged.every((f) => f.period === '2026-10-16' && f.amount === rupees(50))).toBe(true)
    expect((await account(students.dev)).balancePaise).toBe(await ledgerSum(students.dev))
  })

  it('late fees: none on a Sunday, and none for a student who has left', async () => {
    at('2026-10-17')
    await q(`UPDATE students SET status = 'withdrawn' WHERE id = $1`, [students.dev])
    await runNow()
    expect((await lateFees(students.dev)).some((f) => f.period === '2026-10-17')).toBe(false)
    await q(`UPDATE students SET status = 'active' WHERE id = $1`, [students.dev])
    // Sunday 18 Oct: the school is closed (a run that day only catches up Saturday, missed while he was marked as left).
    at('2026-10-18')
    await runNow()
    at('2026-10-19')
    await runNow()
    const periods = (await lateFees(students.dev)).map((f) => f.period)
    expect(periods).toContain('2026-10-17')
    expect(periods).toContain('2026-10-19')
    expect(
      await q(
        `SELECT count(*)::int AS n FROM ledger_entries WHERE entry_type = 'late_fee' AND late_fee_period = '2026-10-18'`,
      ),
    ).toEqual([{ n: 0 }])
  })
})

describe('append-only and school B', () => {
  it('the new records refuse UPDATE and DELETE, for every role', async () => {
    for (const table of [
      'concession_requests',
      'concession_decisions',
      'late_fee_rules',
      'fee_refunds',
      'fee_refund_decisions',
    ]) {
      await expect(p.h.db.pool.query(`UPDATE ${table} SET created_at = now()`), table).rejects.toThrow(/append-only/)
      await expect(p.h.db.pool.query(`DELETE FROM ${table} WHERE school_id = $1`, [p.h.a.id]), table).rejects.toThrow(
        /financial record/,
      )
    }
    await expect(p.h.db.pool.query(`DELETE FROM ledger_entries WHERE entry_type = 'late_fee'`)).rejects.toThrow(
      /financial record/,
    )
  })

  it('school B sees none of A’s requests or refunds, and can’t decide them', async () => {
    const a = (await (await as('accountant')).get<ApiConcessions>('/api/v1/fees/concessions')).body
    const b = (await (await as('adminB')).get<ApiConcessions>('/api/v1/fees/concessions')).body
    expect(a.requests.length).toBeGreaterThan(0)
    expect(b.requests).toEqual([])
    expect(b.register).toEqual([])
    const refundsB = await (await as('adminB')).get<ApiRefund[]>('/api/v1/fees/refunds')
    expect(refundsB.body).toEqual([])
    // adminB has Finance view only; even so, A's ids are just "not found" from B's side for anyone with approve.
    const r = await (
      await as('adminB')
    ).request('POST', `/api/v1/fees/concessions/requests/${a.requests[0]!.id}/decide`, { decision: 'approved' }, key())
    expect([403, 404]).toContain(r.status)
  })
})
