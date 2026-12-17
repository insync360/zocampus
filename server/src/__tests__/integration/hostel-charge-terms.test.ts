// The hostel fee is never charged twice and never lost (Hostel, Task 7, review fix round 1), against Postgres:
// - less than offered, nothing included, needs a reason, and the allot audit records offer, amount and reason (I1);
// - a student with no fee account yet: the office's terms wait on the allotment and generating the account charges
//   them (I2);
// - a placeholder account charged at allotment, then billed by generation, gets no second hostel fee (I4);
// - generation reports boarders it couldn't charge (Hostel off), and the accountant charges such a stay from the
//   allotment, once (I3);
// - a boarder allotted after the new year started but before the rollover is charged once across both years (C1).
//
// School A (people harness): classes 1 and 2, two students each. Class 1 has fee accounts for 2026-27; class 2 has
// none until the test generates them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { GenerateAccountsResult } from '@shared/fee-setup'
import type { ApiAllotment, ApiHostelBuilding, ApiHostelFeeCategory, ApiStayCharge } from '@shared/hostel'
import type { ApiRolloverCommit, ApiRolloverPlan } from '@shared/rollover'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { uuidv7 } from '../../lib/uuid'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const H = '/api/v1/hostel'
type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

const rupees = (n: number) => n * 100
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

const dueOn = '2026-10-17'
const kids = { a: '', c2a: '', c2b: '', back: '', late: '' }
const classOf = { one: '', two: '' }
let building: ApiHostelBuilding

const bed = (number: string, label: string) =>
  building.floors
    .flatMap((f) => f.rooms)
    .find((r) => r.number === number)!
    .beds.find((x) => x.label === label)!.id

/** Every hostel extra charge of the student, in any year. */
const hostelCharges = (studentId: string) =>
  q<{ label: string; amount_paise: string; due_on: string; reason: string | null }>(
    `SELECT y.label, l.amount_paise, l.due_on::text AS due_on, l.reason
       FROM ledger_entries l JOIN fee_accounts a ON a.id = l.account_id
       JOIN academic_years y ON y.id = a.academic_year_id
      WHERE a.student_id = $1 AND l.entry_type = 'extra_charge' ORDER BY l.entry_no`,
    [studentId],
  )

const setHostel = (on: boolean) =>
  p.h.db.pool.query(
    `UPDATE schools SET settings = settings || jsonb_build_object('modules',
                         coalesce(settings -> 'modules', '{}'::jsonb) || jsonb_build_object('hos', $2::boolean))
      WHERE id = $1`,
    [p.h.a.id, on],
  )

async function allot(studentId: string, bedId: string, charge: Record<string, unknown>) {
  return (await p.as('frontOffice')).request<ApiAllotment & Refusal>(
    'POST',
    `${H}/allotments`,
    { studentId, bedId, charge },
    key(),
  )
}

const generate = async (classId: string) =>
  (await p.as('accountant')).request<GenerateAccountsResult & Refusal>(
    'POST',
    '/api/v1/fees/accounts/generate',
    { classId },
    key(),
  )

/** A student enrolled in class 1's section this year (with a placeholder account when `placeholder`). */
async function newStudent(admissionNo: string, placeholder: boolean): Promise<string> {
  const [ref] = await q<{ section_id: string; academic_year_id: string; structure_id: string }>(
    `SELECT e.section_id, e.academic_year_id, a.structure_id FROM enrolments e
       JOIN fee_accounts a ON a.student_id = e.student_id WHERE e.student_id = $1`,
    [kids.a],
  )
  const id = uuidv7()
  await q(
    `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender)
     VALUES ($1, $2, $3, 'Esha', 'Rao', '2019-05-05', 'F')`,
    [id, p.h.a.id, admissionNo],
  )
  await q(
    `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
     VALUES ($1, $2, $3, $4, $5, $6, 'active', '2026-04-01')`,
    [uuidv7(), p.h.a.id, id, ref!.academic_year_id, ref!.section_id, admissionNo === 'BACK-1' ? 91 : 92],
  )
  if (placeholder) {
    await q(
      `INSERT INTO fee_accounts (id, school_id, student_id, academic_year_id, structure_id, created_by_name)
       VALUES ($1, $2, $3, $4, $5, 'Rollover')`,
      [uuidv7(), p.h.a.id, id, ref!.academic_year_id, ref!.structure_id],
    )
  }
  return id
}

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; class_id: string; class_name: string }>(
    `SELECT s.id, c.id AS class_id, c.name AS class_name
       FROM students s JOIN enrolments e ON e.student_id = s.id AND e.status = 'active'
       JOIN sections sec ON sec.id = e.section_id JOIN classes c ON c.id = sec.class_id
      WHERE s.school_id = $1 ORDER BY s.admission_no`,
    [p.h.a.id],
  )
  const one = rows.filter((r) => r.class_name === '1')
  const two = rows.filter((r) => r.class_name === '2')
  ;[kids.a, kids.c2a, kids.c2b] = [one[0]!.id, two[0]!.id, two[1]!.id]
  ;[classOf.one, classOf.two] = [one[0]!.class_id, two[0]!.class_id]
  await withSchool(p.h.appDb, p.h.a.id, async (scope) => {
    const year = (await feeYear(scope))!
    const actor = { userId: null, name: 'Hostel Test' }
    for (const classId of [classOf.one, classOf.two]) {
      await writeStructureVersion(scope, {
        yearId: year.id,
        classId,
        baseVersion: null,
        heads: [{ name: 'Tuition', category: 'tuition', amountPaise: rupees(30_000), frequency: 'termly' }],
        instalments: [
          { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
          { seq: 2, name: 'Term 2', dueDate: '2026-09-10' },
          { seq: 3, name: 'Term 3', dueDate: '2027-01-10' },
        ],
        source: 'edit',
        actor,
      })
    }
    await generateAccounts(scope, { year, classId: classOf.one, effectiveOn: '2026-06-01', actor })
  })
  kids.back = await newStudent('BACK-1', true)
  kids.late = await newStudent('LATE-1', false)
  await setHostel(true)
  const admin = await p.as('admin')
  const b = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/buildings`,
    { name: 'Terms House', gender: 'any' },
    key(),
  )
  const floor = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/buildings/${b.body.id}/floors`,
    { name: 'G' },
    key(),
  )
  const quick = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/floors/${floor.body.floors[0]!.id}/quick-rooms`,
    { count: 3, bedsPerRoom: 2, startNumber: 1 },
    key(),
  )
  building = quick.body
  // Rooms 1 and 2: the same category (an equal move); room 3: none.
  const cat = await (
    await p.as('accountant')
  ).request<ApiHostelFeeCategory>('POST', `${H}/fee-categories`, { name: 'Non-AC', amountPaise: rupees(60_000) }, key())
  expect(cat.status, JSON.stringify(cat.body)).toBe(201)
  for (const room of building.floors[0]!.rooms.slice(0, 2)) {
    const r = await admin.request('PATCH', `${H}/rooms/${room.id}`, { feeCategoryId: cat.body.id }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('no fee account yet', () => {
  it('nothing, or less than offered, needs a reason; the terms wait and generating the account charges them', async () => {
    const none = await allot(kids.late, bed('1', 'A'), { amountPaise: 0, dueOn })
    expect(none.status).toBe(422)
    expect(none.body.error).toMatchObject({ code: 'reason_required', details: { offeredPaise: rupees(60_000) } })
    const r = await allot(kids.late, bed('1', 'A'), { amountPaise: rupees(55_000), dueOn, reason: 'Joined late' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.charged).toBe(false)
    expect(await hostelCharges(kids.late)).toEqual([])
    const [audit] = await q<{ after: { charge: Record<string, unknown> } }>(
      `SELECT after FROM audit_log WHERE action = 'hostel_allotment.allot' AND entity_id = $1`,
      [r.body.id],
    )
    expect(audit!.after.charge).toMatchObject({
      offeredPaise: rupees(60_000),
      amountPaise: rupees(55_000),
      reason: 'Joined late',
      entryId: null,
      waiting: true,
    })
  })

  it('a placeholder account charged at allotment gets no second fee when generation bills it (I4)', async () => {
    const r = await allot(kids.back, bed('1', 'B'), { amountPaise: rupees(60_000), dueOn })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.charged).toBe(true)
    const moved = await (
      await p.as('admin')
    ).request<ApiAllotment>('POST', `${H}/allotments/${r.body.id}/move`, { bedId: bed('2', 'A') }, key())
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    // With no waiver kept on the new stay, the account's live hostel fee alone must stop a second charge.
    await q(
      `UPDATE hostel_allotments SET pending_charge_paise = NULL, pending_due_on = NULL, pending_reason = NULL
        WHERE id = $1`,
      [moved.body.id],
    )

    const generated = await generate(classOf.one)
    expect(generated.status, JSON.stringify(generated.body)).toBe(200)
    expect(generated.body).toMatchObject({ created: 2, hostelCharged: 1, hostelUncharged: 0 })
    expect(await hostelCharges(kids.back)).toEqual([
      { label: '2026-27', amount_paise: String(rupees(60_000)), due_on: dueOn, reason: null },
    ])
    // The late joiner's waiting terms, not the category's full amount.
    expect(await hostelCharges(kids.late)).toEqual([
      { label: '2026-27', amount_paise: String(rupees(55_000)), due_on: dueOn, reason: 'Joined late' },
    ])
  })
})

describe('a stay generation could not charge', () => {
  it('is reported, then charged from the allotment once (I3)', async () => {
    const x = await allot(kids.c2a, bed('2', 'B'), { amountPaise: rupees(60_000), dueOn })
    expect(x.status, JSON.stringify(x.body)).toBe(201)
    const y = await allot(kids.c2b, bed('3', 'A'), { amountPaise: 0, dueOn })
    expect(y.status, JSON.stringify(y.body)).toBe(201) // room 3 has no category: nothing is offered

    await setHostel(false)
    const generated = await generate(classOf.two)
    expect(generated.status, JSON.stringify(generated.body)).toBe(200)
    expect(generated.body).toMatchObject({ created: 2, hostelCharged: 0, hostelUncharged: 1 })
    expect(await hostelCharges(kids.c2a)).toEqual([])
    await setHostel(true)

    const url = `${H}/allotments/${x.body.id}/charge`
    const front = await (await p.as('frontOffice')).request('POST', url, { amountPaise: rupees(60_000), dueOn }, key())
    expect(front.status).toBe(403)
    const accountant = await p.as('accountant')
    const less = await accountant.request<Refusal>('POST', url, { amountPaise: rupees(50_000), dueOn }, key())
    expect(less.status).toBe(422)
    expect(less.body.error.code).toBe('reason_required')
    const headers = key()
    const ok = await accountant.request<ApiStayCharge>('POST', url, { amountPaise: rupees(60_000), dueOn }, headers)
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    const retry = await accountant.request<ApiStayCharge>('POST', url, { amountPaise: rupees(60_000), dueOn }, headers)
    expect(retry.body.entryId).toBe(ok.body.entryId)
    const twice = await accountant.request<Refusal>('POST', url, { amountPaise: rupees(60_000), dueOn }, key())
    expect(twice.status).toBe(409)
    expect((await hostelCharges(kids.c2a)).map((c) => c.amount_paise)).toEqual([String(rupees(60_000))])
    const audits = await q(`SELECT 1 FROM audit_log WHERE action = 'hostel_allotment.charge' AND entity_id = $1`, [
      x.body.id,
    ])
    expect(audits).toHaveLength(1)

    // A stay that has ended can't be charged.
    const left = await (
      await p.as('admin')
    ).request(
      'POST',
      `${H}/allotments/${y.body.id}/vacate`,
      { reason: 'left_hostel', on: p.h.runtime.clock.todayIST() },
      key(),
    )
    expect(left.status, JSON.stringify(left.body)).toBe(200)
    const ended = await accountant.request<Refusal>(
      'POST',
      `${H}/allotments/${y.body.id}/charge`,
      { amountPaise: rupees(10_000), dueOn, reason: 'Late' },
      key(),
    )
    expect(ended.status).toBe(409)
  })
})

describe('the year rollover', () => {
  it('a boarder allotted after the new year started, before the commit, is charged once in all (C1)', async () => {
    const admin = await p.as('admin')
    expect((await admin.request('POST', '/api/v1/rollover/prepare', {}, key())).status).toBe(200)
    expect((await admin.request('POST', '/api/v1/rollover/fee-structures/copy', {}, key())).status).toBe(200)

    p.h.runtime.clock.set('2027-04-10T04:30:00.000Z')
    p.signInAgain()
    const r = await allot(kids.a, bed('1', 'B'), { amountPaise: rupees(60_000), dueOn: '2027-04-25' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.charged).toBe(true)

    const plan = (await (await p.as('admin')).get<ApiRolloverPlan>('/api/v1/rollover/plan')).body
    expect(plan.preflight.blockers).toEqual([])
    const commit = await (
      await p.as('admin')
    ).request<ApiRolloverCommit>(
      'POST',
      '/api/v1/rollover/commit',
      { planHash: plan.planHash, confirm: '2027-28', acknowledged: plan.preflight.warnings.map((w) => w.code) },
      key(),
    )
    expect(commit.status, JSON.stringify(commit.body)).toBe(200)

    // The stay that began in the new year is left as it is; no year_end, no rollover copy, no second charge.
    const stays = await q(
      `SELECT from_date::text AS from_date, to_date::text AS to_date, source FROM hostel_allotments
        WHERE student_id = $1`,
      [kids.a],
    )
    expect(stays).toEqual([{ from_date: '2027-04-10', to_date: null, source: 'office' }])
    expect((await hostelCharges(kids.a)).map((c) => [c.label, c.amount_paise])).toEqual([
      ['2026-27', String(rupees(60_000))],
    ])
    // A boarder who was there before the new year is carried and charged in 2027-28 as before.
    expect((await hostelCharges(kids.late)).map((c) => c.label)).toEqual(['2026-27', '2027-28'])
  })
})
