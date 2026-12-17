// Extra charges end to end against Postgres (Hostel Task 6; spec "Hostel fee"): addExtraCharge adds a "Hostel fee" with
// its own due date to an existing account, one ledger entry and one audit entry; it shows on the counter's account,
// the parent's fees, defaulters once it is overdue (not before), and the day-end once paid; a counter payment goes to
// the oldest dues first and on to it, and the collections report puts that money under "Hostel fee"; a reminder about
// it names its entry; a retry with the same key charges once; one charge per hostel allotment (the unique index), on
// the allotment's own student only; school B never charges school A's account; the database keeps the entry's shape,
// refuses to change or delete it, and the ordinary reversal cancels it. An account with no extra charge reads exactly
// as before.
//
// School A (people harness): Asha and Chitra in 1-A, Bharat and Dev in 2-A, each charged ₹10,000 a term (10 Jun,
// 10 Jul, 15 Sep). The test clock's day is 2 October 2026.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiDayEnd, ApiReceipt, CollectBody } from '@shared/fee-counter'
import type { ApiCollectionReport, ApiDefaultersPage } from '@shared/fee-reports'
import type { ApiFeeAccount } from '@shared/fee-setup'
import type { ApiAllotment, ApiHostelBuilding } from '@shared/hostel'
import type { SchoolEnqueue } from '../../jobs/enqueue'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { addExtraCharge, type ExtraChargeInput } from '../../fees/extra-charges'
import { sendReminders } from '../../fees/reminders'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { uuidv7 } from '../../lib/uuid'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const rupees = (n: number) => n * 100
let today: string
let students: Record<'asha' | 'bharat' | 'chitra' | 'dev', string>
/** The parent's (phoneA) child at school A. */
let parentChild: string
const accountOf: Record<string, string> = {}
const actor = { userId: null, name: 'Extra Charge Test' }

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

async function account(studentId: string) {
  const accountant = await p.as('accountant')
  const r = await accountant.get<ApiFeeAccount>(`/api/v1/fees/accounts/${studentId}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

async function collect(body: CollectBody) {
  const accountant = await p.as('accountant')
  const r = await accountant.request<ApiReceipt>('POST', '/api/v1/fees/counter/collect', body, key())
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

const charge = (studentId: string, over: Partial<ExtraChargeInput> = {}, schoolId = p.h.a.id) =>
  withSchool(p.h.appDb, schoolId, (scope) =>
    addExtraCharge(
      scope,
      {
        accountId: accountOf[studentId]!,
        amountPaise: rupees(60_000),
        dueOn: '2026-10-01',
        chargeName: 'Hostel fee',
        idempotencyKey: uuidv7(),
        now: p.h.runtime.clock.now(),
        ...over,
      },
      actor,
    ),
  )

/** The error code a refused call failed with. */
const refusal = async (run: Promise<unknown>) => {
  try {
    await run
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
  return 'not refused'
}

beforeAll(async () => {
  p = await createPeopleHarness()
  today = p.h.runtime.clock.todayIST()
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
  for (const a of await q<{ id: string; student_id: string }>('SELECT id, student_id FROM fee_accounts')) {
    accountOf[a.student_id] = a.id
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('an extra charge on an existing account', () => {
  it('shows on the counter and the parent’s fees as a due of its own; one entry, audited; a retry charges once', async () => {
    expect(today).toBe('2026-10-02')
    const untouched = await account(students.dev)
    const idempotencyKey = uuidv7()
    const id = await charge(parentChild, { idempotencyKey, reason: 'Joined the hostel in October' })
    expect(id).toBe(idempotencyKey)
    // The same key again: the same entry, nothing new written.
    expect(await charge(parentChild, { idempotencyKey })).toBe(id)
    // The same key for a different charge is refused.
    expect(await refusal(charge(parentChild, { idempotencyKey, amountPaise: rupees(1) }))).toBe('conflict')
    const entries = await q<{ entry_type: string; amount_paise: string; due_on: string; charge_name: string }>(
      `SELECT entry_type, amount_paise, due_on::text AS due_on, charge_name FROM ledger_entries
        WHERE account_id = $1 AND entry_type = 'extra_charge'`,
      [accountOf[parentChild]],
    )
    expect(entries).toEqual([
      {
        entry_type: 'extra_charge',
        amount_paise: String(rupees(60_000)),
        due_on: '2026-10-01',
        charge_name: 'Hostel fee',
      },
    ])
    const audits = await q<{ actor_type: string; after: Record<string, unknown> }>(
      `SELECT actor_type, after FROM audit_log WHERE action = 'fees.extra_charge' AND entity_id = $1`,
      [id],
    )
    expect(audits).toHaveLength(1)
    expect(audits[0]!.after).toMatchObject({ chargeName: 'Hostel fee', amount: '₹60,000', dueOn: '2026-10-01' })

    const office = await account(parentChild)
    expect(office.instalments.map((i) => [i.kind, i.name, i.dueDate, i.remainingPaise, i.status])).toEqual([
      ['instalment', 'Term 1', '2026-06-10', rupees(10_000), 'overdue'],
      ['instalment', 'Term 2', '2026-07-10', rupees(10_000), 'overdue'],
      ['instalment', 'Term 3', '2026-09-15', rupees(10_000), 'overdue'],
      ['extra_charge', 'Hostel fee', '2026-10-01', rupees(60_000), 'overdue'],
    ])
    expect(office.balancePaise).toBe(rupees(90_000))
    expect(office.annualFeePaise).toBe(rupees(30_000))
    expect(office.instalments.every((i) => !('entryId' in i) && !('id' in i))).toBe(true)
    expect(office.ledger.some((e) => e.type === 'extra_charge' && e.description === 'Hostel fee')).toBe(true)

    const parent = await p.asParent()
    const own = await parent.get<ApiFeeAccount>(`/api/v1/fees/accounts/${parentChild}`)
    expect(own.status).toBe(200)
    expect(own.body.instalments.at(-1)).toMatchObject({
      kind: 'extra_charge',
      name: 'Hostel fee',
      remainingPaise: rupees(60_000),
    })

    // Another account reads exactly as it did.
    expect(await account(students.dev)).toEqual(untouched)
  })

  it('defaulters count it once it is past its due date, and not before', async () => {
    await charge(students.chitra, { dueOn: '2026-10-20', amountPaise: rupees(50_000) })
    const accountant = await p.as('accountant')
    const page = await accountant.get<ApiDefaultersPage>('/api/v1/fees/defaulters')
    expect(page.status, JSON.stringify(page.body)).toBe(200)
    const row = (id: string) => page.body.items.find((d) => d.student.id === id)!
    expect(row(parentChild)).toMatchObject({ overduePaise: rupees(90_000), duePaise: rupees(90_000) })
    // Chitra's is due on the 20th: owed, not overdue.
    expect(row(students.chitra)).toMatchObject({ overduePaise: rupees(30_000), duePaise: rupees(80_000) })
  })

  it('a reminder about it names its entry, with no instalment', async () => {
    const enqueue = (async () => uuidv7()) as unknown as SchoolEnqueue
    await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      sendReminders(
        scope,
        { enqueue },
        {
          studentIds: [parentChild],
          paid: false,
          today,
          now: p.h.runtime.clock.now(),
          actor,
          estimatedPaise: 0,
        },
      ),
    )
    const sent = await q<{ due_key: string; instalment_id: string | null }>(
      `SELECT due_key, instalment_id FROM fee_reminders WHERE account_id = $1 AND sent_on = $2 ORDER BY due_key`,
      [accountOf[parentChild], today],
    )
    const hostelEntry = (
      await q<{ id: string }>(`SELECT id FROM ledger_entries WHERE account_id = $1 AND entry_type = 'extra_charge'`, [
        accountOf[parentChild],
      ])
    )[0]!.id
    expect(sent).toHaveLength(4)
    expect(sent.find((s) => s.due_key === hostelEntry)).toEqual({ due_key: hostelEntry, instalment_id: null })
    expect(sent.filter((s) => s.instalment_id !== null).every((s) => s.due_key === s.instalment_id)).toBe(true)
  })

  it('a counter payment pays the terms first, the rest to it; day-end and the collections report show it', async () => {
    const receipt = await collect({ studentId: parentChild, amountPaise: rupees(70_000), mode: 'cash' })
    expect(receipt.lines.map((l) => [l.label, l.amountPaise])).toEqual([
      ['Term 1', rupees(10_000)],
      ['Term 2', rupees(10_000)],
      ['Term 3', rupees(10_000)],
      ['Hostel fee (part)', rupees(40_000)],
    ])
    const parts = await q<{ charge_name: string | null; instalment_id: string | null }>(
      `SELECT charge_name, instalment_id FROM ledger_entries
        WHERE payment_id = (SELECT payment_id FROM fee_receipts WHERE id = $1) ORDER BY entry_no`,
      [receipt.id],
    )
    expect(parts.map((x) => x.charge_name)).toEqual([null, null, null, 'Hostel fee'])
    expect(parts.at(-1)!.instalment_id).toBeNull()
    const office = await account(parentChild)
    expect(office.instalments.at(-1)).toMatchObject({
      kind: 'extra_charge',
      paidPaise: rupees(40_000),
      remainingPaise: rupees(20_000),
      receiptNo: receipt.receiptNo,
    })
    expect(office.balancePaise).toBe(rupees(20_000))

    const accountant = await p.as('accountant')
    const dayEnd = await accountant.get<ApiDayEnd>('/api/v1/fees/day-end')
    expect(dayEnd.status).toBe(200)
    expect(dayEnd.body.receipts.find((r) => r.id === receipt.id)).toMatchObject({ amountPaise: rupees(70_000) })
    const report = await accountant.get<ApiCollectionReport>(
      `/api/v1/fees/reports/collections?from=${today}&to=${today}`,
    )
    expect(report.status, JSON.stringify(report.body)).toBe(200)
    const hostel = report.body.byHead.find((h) => h.key === 'Hostel fee')
    expect(hostel).toMatchObject({ amountPaise: rupees(40_000) })
  })
})

describe('one charge per hostel allotment', () => {
  it('a second charge for the same allotment is refused by the unique index; another student’s allotment too', async () => {
    await p.h.db.pool.query(
      `UPDATE schools SET settings = settings || jsonb_build_object('modules',
         coalesce(settings -> 'modules', '{}'::jsonb) || jsonb_build_object('hos', true)) WHERE id = $1`,
      [p.h.a.id],
    )
    const admin = await p.as('admin')
    const H = '/api/v1/hostel'
    const b = await admin.request<ApiHostelBuilding>(
      'POST',
      `${H}/buildings`,
      { name: 'Fee Block', gender: 'any' },
      key(),
    )
    expect(b.status, JSON.stringify(b.body)).toBe(201)
    const floor = await admin.request<ApiHostelBuilding>(
      'POST',
      `${H}/buildings/${b.body.id}/floors`,
      { name: 'G' },
      key(),
    )
    const rooms = await admin.request<ApiHostelBuilding>(
      'POST',
      `${H}/floors/${floor.body.floors[0]!.id}/quick-rooms`,
      { count: 1, bedsPerRoom: 2, startNumber: 1 },
      key(),
    )
    expect(rooms.status, JSON.stringify(rooms.body)).toBe(201)
    const bedId = rooms.body.floors[0]!.rooms[0]!.beds[0]!.id
    const allotted = await admin.request<ApiAllotment>(
      'POST',
      `${H}/allotments`,
      { studentId: students.bharat, bedId, charge: { amountPaise: 0, dueOn: today } },
      key(),
    )
    expect(allotted.status, JSON.stringify(allotted.body)).toBe(201)
    const allotmentId = allotted.body.id

    await charge(students.bharat, { hostelAllotmentId: allotmentId, dueOn: '2026-10-17' })
    expect(await refusal(charge(students.bharat, { hostelAllotmentId: allotmentId }))).toBe('conflict')
    // Asha's account can't take Bharat's allotment.
    expect(await refusal(charge(students.asha, { hostelAllotmentId: allotmentId }))).toBe('not_found')
    const named = await q<{ n: string }>(`SELECT count(*) AS n FROM ledger_entries WHERE hostel_allotment_id = $1`, [
      allotmentId,
    ])
    expect(Number(named[0]!.n)).toBe(1)
  })
})

describe('the database keeps it safe', () => {
  it('school B never charges school A’s account; a bad amount or date is refused', async () => {
    const extraCharges = async () =>
      Number(
        (await q<{ n: string }>(`SELECT count(*) AS n FROM ledger_entries WHERE entry_type = 'extra_charge'`))[0]!.n,
      )
    const was = await extraCharges()
    expect(await refusal(charge(students.asha, {}, p.h.b.id))).toBe('not_found')
    expect(await refusal(charge(students.asha, { amountPaise: 0 }))).toBe('bad_request')
    expect(await refusal(charge(students.asha, { dueOn: '2026-02-30' }))).toBe('bad_request')
    expect(await refusal(charge(students.asha, { chargeName: '  ' }))).toBe('bad_request')
    expect(await extraCharges()).toBe(was)
  })

  it('an extra charge can’t be changed or deleted, must have its shape, and is cancelled by a reversal', async () => {
    const id = await charge(students.dev, { amountPaise: rupees(5_000), chargeName: 'Hostel fee (move)' })
    await expect(q(`UPDATE ledger_entries SET amount_paise = 1 WHERE id = $1`, [id])).rejects.toThrow(/append-only/)
    await expect(q(`DELETE FROM ledger_entries WHERE id = $1`, [id])).rejects.toThrow(/financial record/)
    const insert = (cols: string, values: string) =>
      q(
        `INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description,
                                     created_by_name${cols})
         VALUES ($1, $2, $3, 'extra_charge', 100, '2026-10-02', 'Hostel fee', 'Test'${values})`,
        [uuidv7(), p.h.a.id, accountOf[students.dev]],
      )
    // No due date, no name: refused.
    await expect(insert(', charge_name', ", 'Hostel fee'")).rejects.toThrow(/extra_charge_shape/)
    await expect(insert(', due_on', ", '2026-10-10'")).rejects.toThrow(/extra_charge_shape/)
    const before = await account(students.dev)
    expect(before.instalments.at(-1)).toMatchObject({ kind: 'extra_charge', name: 'Hostel fee (move)' })
    await q(
      `INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description,
                                   reverses_entry_id, reversed_amount_paise, reversed_entry_type, reason, created_by_name)
       VALUES ($1, $2, $3, 'reversal', $4, '2026-10-02', 'Hostel fee (move) cancelled', $5, $6, 'extra_charge',
               'Charged by mistake', 'Test')`,
      [uuidv7(), p.h.a.id, accountOf[students.dev], -rupees(5_000), id, rupees(5_000)],
    )
    const after = await account(students.dev)
    expect(after.instalments.map((i) => i.kind)).toEqual(['instalment', 'instalment', 'instalment'])
    expect(after.balancePaise).toBe(before.balancePaise - rupees(5_000))
  })
})

describe('a placeholder account', () => {
  it('an extra charge on it never blocks billing it in place; the charge stays, once', async () => {
    // A student who left with dues and is back: the rollover's placeholder account (no charges), then a bed and the
    // hostel fee before the accountant generates the year's accounts.
    const [asha] = await q<{ section_id: string; academic_year_id: string; structure_id: string }>(
      `SELECT e.section_id, e.academic_year_id, a.structure_id FROM enrolments e
         JOIN fee_accounts a ON a.student_id = e.student_id
        WHERE e.student_id = $1`,
      [students.asha],
    )
    const studentId = uuidv7()
    const accountId = uuidv7()
    await q(
      `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender)
       VALUES ($1, $2, 'BACK-1', 'Esha', 'Rao', '2019-05-05', 'F')`,
      [studentId, p.h.a.id],
    )
    await q(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
       VALUES ($1, $2, $3, $4, $5, 91, 'active', '2026-04-01')`,
      [uuidv7(), p.h.a.id, studentId, asha!.academic_year_id, asha!.section_id],
    )
    await q(
      `INSERT INTO fee_accounts (id, school_id, student_id, academic_year_id, structure_id, created_by_name)
       VALUES ($1, $2, $3, $4, $5, 'Rollover')`,
      [accountId, p.h.a.id, studentId, asha!.academic_year_id, asha!.structure_id],
    )
    accountOf[studentId] = accountId
    const chargeId = await charge(studentId)

    const generated = await withSchool(p.h.appDb, p.h.a.id, async (scope) =>
      generateAccounts(scope, { year: (await feeYear(scope))!, effectiveOn: '2026-06-01', actor }),
    )
    expect(generated.created).toBe(1)
    expect(await q(`SELECT id FROM fee_accounts WHERE student_id = $1`, [studentId])).toEqual([{ id: accountId }])
    expect(
      await q(`SELECT id FROM ledger_entries WHERE account_id = $1 AND entry_type = 'extra_charge'`, [accountId]),
    ).toEqual([{ id: chargeId }])

    const read = await account(studentId)
    expect(read.instalments.map((i) => [i.kind, i.name, i.dueDate, i.remainingPaise])).toEqual([
      ['instalment', 'Term 1', '2026-06-10', rupees(10_000)],
      ['instalment', 'Term 2', '2026-07-10', rupees(10_000)],
      ['instalment', 'Term 3', '2026-09-15', rupees(10_000)],
      ['extra_charge', 'Hostel fee', '2026-10-01', rupees(60_000)],
    ])
    expect(read.balancePaise).toBe(rupees(90_000))
  })
})
