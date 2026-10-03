// Opening fee balances as an import kind (Prompt 16; PRD CORE-4) end to end: a file with deliberate errors, the dry
// run and its report, the commit (one opening_balance ledger entry per student, never a receipt), the same file again
// (left alone), undo by reversal (the append-only ledger keeps both entries), committing again, an undo refused once
// an account has moved on, who may import, and school B.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiFeeAccount, ApiFeeHead } from '@shared/fee-setup'
import type { ApiImportBatch, ApiImportRow, ImportReport } from '@shared/imports'
import { uuidv7 } from '../../lib/uuid'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'
import { csv, ImportClient } from './imports-harness'

let p: PeopleHarness
const rupees = (n: number) => n * 100
const HEADER = ['Admission no', 'Student name', 'Opening balance (₹)', 'As of (DD/MM/YYYY)', 'Note']
const head = (name: string, amount: number, category: ApiFeeHead['category'] = 'other'): ApiFeeHead => ({
  name,
  category,
  amountPaise: rupees(amount),
  frequency: 'termly',
})
const PLAN = [
  { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
  { seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
  { seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
]
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
const client = async (person: Person) => new ImportClient(p, await p.as(person), 'opening_balances')

let students: Record<string, { id: string; name: string }>
let noAccount: string

async function account(studentId: string) {
  const r = await (await p.as('accountant')).get<ApiFeeAccount>(`/api/v1/fees/accounts/${studentId}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; admission_no: string; name: string }>(
    `SELECT id, admission_no, first_name || ' ' || last_name AS name FROM students WHERE school_id = $1`,
    [p.h.a.id],
  )
  students = Object.fromEntries(rows.map((r) => [r.admission_no, { id: r.id, name: r.name }]))
  // Fees set up the way the office does it: a structure per class, then every student's account.
  const accountant = await p.as('accountant')
  const classes = await q<{ id: string }>(`SELECT id FROM classes WHERE school_id = $1`, [p.h.a.id])
  for (const c of classes) {
    const r = await accountant.request(
      'PUT',
      `/api/v1/fees/structures/${c.id}`,
      { baseVersion: null, heads: [head('Tuition', 30_000, 'tuition'), head('Exam', 3_000)], instalments: PLAN },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }
  expect((await accountant.post('/api/v1/fees/accounts/generate', {}, key())).status).toBe(200)
  // A student on file but not enrolled this year: no fee account.
  noAccount = 'NOACC-1'
  await p.h.db.pool.query(
    `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender) VALUES ($1, $2, $3, 'Jai', 'Rao', '2018-01-01', 'M')`,
    [uuidv7(), p.h.a.id, noAccount],
  )
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('opening balances: dry run, report, commit, undo by reversal, commit again', { timeout: 30_000 }, () => {
  let batch: ApiImportBatch
  const file = () =>
    csv([
      HEADER,
      ['AUTH-A-0001', students['AUTH-A-0001']!.name, '₹4,500', '31/03/2026', 'Term 3 of 2025-26 unpaid'], // row 2
      ['AUTH-A-0002', 'Somebody Else', '1000', '', ''], // row 3: not this student's name
      ['NOPE-0001', '', '700', '', ''], // row 4: no such student
      ['AUTH-A-0003', '', '0', '', ''], // row 5: nothing to bring forward
      ['AUTH-A-0004', '', '1,200 Cr', '', 'Advance paid in March'], // row 6: an advance
      [noAccount, '', '500', '', ''], // row 7: no fee account this year
      ['AUTH-A-0003', '', '300', '01/12/2026', ''], // row 8: a date after today, and AUTH-A-0003 twice
    ])

  it('reads the file, proposes the columns and checks every row', async () => {
    const accountant = await client('accountant')
    batch = await accountant.upload('Old balances.csv', file())
    expect(batch).toMatchObject({ status: 'mapped', kind: 'opening_balances' })
    expect(batch.mapping).toMatchObject({ admissionNo: 0, studentName: 1, amount: 2, asOf: 3, note: 4 })
    batch = await accountant.validate(batch)
    expect(batch).toMatchObject({ status: 'validated', counts: { total: 7, new: 2, existing: 0, errors: 5 } })
    const errors = await accountant.get<{ items: ApiImportRow[] }>(`/${batch.id}/rows?filter=errors`)
    expect(errors.body.items.map((r) => [r.rowNo, r.errors.map((e) => e.field)])).toEqual([
      [3, ['studentName']],
      [4, ['admissionNo']],
      [5, ['amount', 'admissionNo']],
      [7, ['admissionNo']],
      [8, ['asOf', 'admissionNo']],
    ])
    const report = await accountant.get<ImportReport>(`/${batch.id}/report`)
    expect(report.body.fileName).toBe('Old-balances-problems.csv')
    expect(report.body.csv).toContain('3,Student name,Somebody Else')
    expect(report.body.csv).toContain(`no fee account for 2026-27`)
    // A dry run writes nothing to the ledger.
    expect(await q(`SELECT count(*)::int AS n FROM ledger_entries WHERE entry_type = 'opening_balance'`)).toEqual([
      { n: 0 },
    ])
  })

  it('commits one opening_balance entry per good row, tagged with the batch: no receipt, no other entry', async () => {
    const before = await account(students['AUTH-A-0001']!.id)
    const advanceBefore = await account(students['AUTH-A-0004']!.id)
    const ledgerBefore = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ledger_entries`))[0]!.n
    batch = await (await client('accountant')).commit(batch)
    expect(batch).toMatchObject({ status: 'committed', created: { opening_balances: 2 }, undo: { allowed: true } })
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM ledger_entries`))[0]!.n).toBe(ledgerBefore + 2)
    const entries = await q(
      `SELECT entry_type, amount_paise::int AS amount, effective_on::text AS on, note, import_batch_id FROM ledger_entries
        WHERE entry_type = 'opening_balance' ORDER BY amount_paise DESC`,
    )
    expect(entries).toEqual([
      {
        entry_type: 'opening_balance',
        amount: rupees(4_500),
        on: '2026-03-31',
        note: 'Term 3 of 2025-26 unpaid',
        import_batch_id: batch.id,
      },
      {
        entry_type: 'opening_balance',
        amount: -rupees(1_200),
        on: '2026-10-02',
        note: 'Advance paid in March',
        import_batch_id: batch.id,
      },
    ])
    const after = await account(students['AUTH-A-0001']!.id)
    expect(after.balancePaise).toBe(before.balancePaise + rupees(4_500))
    expect(after.openingBalancePaise).toBe(rupees(4_500))
    expect(after.instalments[0]).toMatchObject({
      seq: 0,
      name: 'Brought forward',
      amountPaise: rupees(4_500),
      dueDate: '2026-03-31',
    })
    const advance = await account(students['AUTH-A-0004']!.id)
    expect(advance.balancePaise).toBe(advanceBefore.balancePaise - rupees(1_200))
    expect(
      await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'import.commit' AND entity_id = $1`, [batch.id]),
    ).toEqual([{ n: 1 }])
  })

  it('the same file again: those students are left alone (existing), never a second balance', async () => {
    const accountant = await client('accountant')
    let again = await accountant.upload('Old balances again.csv', file())
    again = await accountant.validate(again)
    expect(again.counts).toMatchObject({ new: 0, existing: 2 })
  })

  it('undo reverses each entry (the ledger keeps both); balances are back; audited', async () => {
    const accountant = await client('accountant')
    const beforeCount = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ledger_entries`))[0]!.n
    const r = await accountant.write(`/${batch.id}/undo`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.status).toBe('undone')
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM ledger_entries`))[0]!.n).toBe(beforeCount + 2)
    const reversals = await q(
      `SELECT r.amount_paise::int AS amount, r.reason, o.entry_type FROM ledger_entries r
         JOIN ledger_entries o ON o.id = r.reverses_entry_id WHERE r.entry_type = 'reversal' ORDER BY r.amount_paise`,
    )
    expect(reversals).toEqual([
      { amount: -rupees(4_500), reason: 'Opening balance import undone', entry_type: 'opening_balance' },
      { amount: rupees(1_200), reason: 'Opening balance import undone', entry_type: 'opening_balance' },
    ])
    const asha = await account(students['AUTH-A-0001']!.id)
    expect(asha.openingBalancePaise).toBe(0)
    expect(asha.instalments.map((i) => i.name)).toEqual(['Term 1', 'Term 2', 'Term 3'])
    expect(asha.balancePaise).toBe(rupees(33_000))
    const [audit] = await q(`SELECT after FROM audit_log WHERE action = 'import.undo' AND entity_id = $1`, [batch.id])
    expect(audit).toEqual({ after: { kind: 'opening_balances', reversed: 2 } })
    // Undone once: a second undo is refused.
    expect((await accountant.write(`/${batch.id}/undo`)).status).toBe(409)
  })

  it('an undone batch can be checked and committed again', async () => {
    const accountant = await client('accountant')
    batch = await accountant.validate(batch)
    expect(batch.counts).toMatchObject({ new: 2, existing: 0 })
    batch = await accountant.commit(batch)
    expect(batch.status).toBe('committed')
    expect((await account(students['AUTH-A-0001']!.id)).openingBalancePaise).toBe(rupees(4_500))
  })

  it('once an account has moved on (a later entry), the undo is refused and says why', async () => {
    const accountId = (await account(students['AUTH-A-0001']!.id)).id
    await p.h.db.pool.query(
      `INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description, payment_mode, created_by_name)
       VALUES ($1, $2, $3, 'imported_payment', -100000, '2026-10-02', 'Paid at the old counter', 'cash', 'Test')`,
      [uuidv7(), p.h.a.id, accountId],
    )
    const accountant = await client('accountant')
    const current = await accountant.get(`/${batch.id}`)
    expect(current.body.undo).toEqual({
      allowed: false,
      reasons: ['1 student’s fee account has had entries since the import (a payment, a concession or a charge).'],
    })
    const r = await accountant.write(`/${batch.id}/undo`)
    expect(r.status).toBe(409)
    expect((await account(students['AUTH-A-0001']!.id)).openingBalancePaise).toBe(rupees(4_500))
  })
})

describe('who may import opening balances', () => {
  it('finance.edit with the fee_dues field rule: the accountant yes; the admin (view only), a teacher, a parent no', async () => {
    expect((await (await client('accountant')).get('')).status).toBe(200)
    for (const person of ['admin', 'teacher', 'counsellor'] as const) {
      expect((await (await client(person)).get('')).status, person).toBe(403)
    }
    const parent = await p.asParent()
    expect((await parent.get('/api/v1/imports/opening_balances')).status).toBe(403)
  })

  it('school B can’t see or touch school A’s batches', async () => {
    const [batch] = await q<{ id: string }>(
      `SELECT id FROM import_batches WHERE school_id = $1 AND kind = 'opening_balances' LIMIT 1`,
      [p.h.a.id],
    )
    const adminB = await p.as('adminB')
    // adminB is an admin (finance view only): refused before anything is looked up.
    expect((await adminB.get(`/api/v1/imports/opening_balances/${batch!.id}`)).status).toBe(403)
    const b = await p.h.db.pool.query(`SELECT count(*)::int AS n FROM import_batches WHERE school_id = $1`, [p.h.b.id])
    expect(b.rows[0].n).toBe(0)
  })
})
