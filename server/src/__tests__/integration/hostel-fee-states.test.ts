// The hostel fee is never lost nor doubled (Hostel, final review fix), against Postgres:
// - I1: with nothing offered (no category), 0 is "not charged now", never a silent waiver: the stay reads 'none', the
//   accountant may charge it, and generation charges a category given later or counts it as uncharged. A move with no
//   difference charged keeps the old stay's fee state (a day-one upload boarder stays waived; a stay with nothing kept
//   stays uncharged). A waived stay may still be charged by the accountant.
// - I2: a boarder who left and is allotted again the same year, with this year's hostel fee already on the account, is
//   offered 0: charging again needs a reason.
//
// School A (people harness): classes 1 and 2, two students each. Class 1 has fee accounts for 2026-27; class 2 has
// none until the test generates them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { GenerateAccountsResult } from '@shared/fee-setup'
import {
  DAY_ONE_WAIVER_REASON,
  HOSTEL_FEE_ON_ACCOUNT_TEXT,
  type ApiAllotment,
  type ApiAllotmentList,
  type ApiHostelBuilding,
  type ApiHostelFeeCategory,
  type ApiStayCharge,
} from '@shared/hostel'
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
const kids = { one: '', two: '', c2a: '', c2b: '' }
let roll = 190
const classOf = { one: '', two: '' }
let building: ApiHostelBuilding
let nonAc = ''

const room = (number: string) => building.floors.flatMap((f) => f.rooms).find((r) => r.number === number)!
const bed = (number: string, label: string) => room(number).beds.find((x) => x.label === label)!.id

/** Every hostel extra charge of the student, in any year. */
const hostelCharges = (studentId: string) =>
  q<{ amount_paise: string; reason: string | null }>(
    `SELECT l.amount_paise, l.reason FROM ledger_entries l JOIN fee_accounts a ON a.id = l.account_id
      WHERE a.student_id = $1 AND l.entry_type = 'extra_charge' ORDER BY l.entry_no`,
    [studentId],
  )

const pendingOf = async (allotmentId: string) =>
  (
    await q<{ pending_charge_paise: string | null; pending_reason: string | null }>(
      'SELECT pending_charge_paise, pending_reason FROM hostel_allotments WHERE id = $1',
      [allotmentId],
    )
  )[0]

async function allot(studentId: string, bedId: string, charge: Record<string, unknown>) {
  return (await p.as('frontOffice')).request<ApiAllotment & Refusal>(
    'POST',
    `${H}/allotments`,
    { studentId, bedId, charge },
    key(),
  )
}

async function move(allotmentId: string, bedId: string, charge?: Record<string, unknown>) {
  return (await p.as('admin')).request<ApiAllotment & Refusal>(
    'POST',
    `${H}/allotments/${allotmentId}/move`,
    { bedId, ...(charge ? { charge } : {}) },
    key(),
  )
}

async function vacate(allotmentId: string) {
  return (await p.as('admin')).request<ApiAllotment & Refusal>(
    'POST',
    `${H}/allotments/${allotmentId}/vacate`,
    { reason: 'left_hostel', on: p.h.runtime.clock.todayIST() },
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

const chargeStay = async (allotmentId: string, body: Record<string, unknown>) =>
  (await p.as('accountant')).request<ApiStayCharge & Refusal>(
    'POST',
    `${H}/allotments/${allotmentId}/charge`,
    body,
    key(),
  )

const listOf = async (studentId: string) =>
  (await (await p.as('frontOffice')).get<ApiAllotmentList>(`${H}/students/${studentId}/allotments`)).body

const feeOf = async (studentId: string, allotmentId: string) =>
  (await listOf(studentId)).allotments.find((a) => a.id === allotmentId)!.fee

/** Class 1's section, this year and structure (from a student who has an account). */
const classOne = async () =>
  (
    await q<{ section_id: string; academic_year_id: string; structure_id: string }>(
      `SELECT e.section_id, e.academic_year_id, a.structure_id FROM enrolments e
         JOIN fee_accounts a ON a.student_id = e.student_id WHERE e.student_id = $1`,
      [kids.one],
    )
  )[0]!

/** The rollover's placeholder account (no charges) for the student this year. */
async function placeholderFor(studentId: string) {
  const ref = await classOne()
  await q(
    `INSERT INTO fee_accounts (id, school_id, student_id, academic_year_id, structure_id, created_by_name)
     VALUES ($1, $2, $3, $4, $5, 'Rollover')`,
    [uuidv7(), p.h.a.id, studentId, ref.academic_year_id, ref.structure_id],
  )
}

/** A student enrolled in class 1's section this year (with a placeholder account when `placeholder`). */
async function newStudent(admissionNo: string, placeholder: boolean): Promise<string> {
  const ref = await classOne()
  const id = uuidv7()
  await q(
    `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender)
     VALUES ($1, $2, $3, 'Esha', 'Rao', '2019-05-05', 'F')`,
    [id, p.h.a.id, admissionNo],
  )
  await q(
    `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
     VALUES ($1, $2, $3, $4, $5, $6, 'active', '2026-04-01')`,
    [uuidv7(), p.h.a.id, id, ref.academic_year_id, ref.section_id, ++roll],
  )
  if (placeholder) await placeholderFor(id)
  return id
}

/** A day-one boarder, as the boarders upload loads them (no fee). */
async function uploadStay(studentId: string, bedId: string): Promise<string> {
  const id = uuidv7()
  await q(
    `INSERT INTO hostel_allotments (id, school_id, student_id, bed_id, from_date, source, charged, created_at)
     VALUES ($1, $2, $3, $4, '2026-06-01', 'upload', false, now())`,
    [id, p.h.a.id, studentId, bedId],
  )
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
  ;[kids.one, kids.two, kids.c2a, kids.c2b] = [one[0]!.id, one[1]!.id, two[0]!.id, two[1]!.id]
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
  await p.h.db.pool.query(
    `UPDATE schools SET settings = settings || jsonb_build_object('modules',
                         coalesce(settings -> 'modules', '{}'::jsonb) || jsonb_build_object('hos', true))
      WHERE id = $1`,
    [p.h.a.id],
  )
  const admin = await p.as('admin')
  const b = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/buildings`,
    { name: 'Fee House', gender: 'any' },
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
    { count: 6, bedsPerRoom: 2, startNumber: 1 },
    key(),
  )
  building = quick.body
  // Rooms 1, 2, 5 and 6: Non-AC; rooms 3 and 4: no category (yet).
  nonAc = (
    await (
      await p.as('accountant')
    ).request<ApiHostelFeeCategory>(
      'POST',
      `${H}/fee-categories`,
      { name: 'Non-AC', amountPaise: rupees(60_000) },
      key(),
    )
  ).body.id
  for (const n of ['1', '2', '5', '6']) {
    const r = await admin.request('PATCH', `${H}/rooms/${room(n).id}`, { feeCategoryId: nonAc }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('nothing offered is not a waiver (I1)', () => {
  const stays = { p1: '', p2: '', p3: '' }
  const students = { p1: '', p2: '', p3: '' }

  it('allotting with no category and 0, the account there, charges nothing now and keeps nothing', async () => {
    students.p1 = await newStudent('NOCAT-1', true)
    const r = await allot(students.p1, bed('3', 'A'), { amountPaise: 0, dueOn })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    stays.p1 = r.body.id
    expect(r.body.fee).toEqual({ state: 'none', reversed: false })
    expect(await pendingOf(stays.p1)).toEqual({ pending_charge_paise: null, pending_reason: null })
  })

  it('a placeholder-account move of a stay with nothing kept leaves it uncharged, not waived', async () => {
    students.p2 = await newStudent('NOCAT-2', false)
    const r = await allot(students.p2, bed('3', 'B'), { amountPaise: 0, dueOn })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    await placeholderFor(students.p2)
    const moved = await move(r.body.id, bed('4', 'A'))
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    stays.p2 = moved.body.id
    expect(moved.body.fee).toEqual({ state: 'none', reversed: false })
    expect(await pendingOf(stays.p2)).toEqual({ pending_charge_paise: null, pending_reason: null })
  })

  it('generation charges a category given later, counts the rest as uncharged; the accountant charges it', async () => {
    students.p3 = await newStudent('NOCAT-3', true)
    const r = await allot(students.p3, bed('4', 'B'), { amountPaise: 0, dueOn })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    stays.p3 = r.body.id
    // Room 4 gets its category after the boarders came.
    const patched = await (
      await p.as('admin')
    ).request('PATCH', `${H}/rooms/${room('4').id}`, { feeCategoryId: nonAc }, key())
    expect(patched.status, JSON.stringify(patched.body)).toBe(200)

    const generated = await generate(classOf.one)
    expect(generated.status, JSON.stringify(generated.body)).toBe(200)
    expect(generated.body).toMatchObject({ hostelCharged: 2, hostelUncharged: 1 })
    expect((await hostelCharges(students.p2)).map((c) => c.amount_paise)).toEqual([String(rupees(60_000))])
    expect((await hostelCharges(students.p3)).map((c) => c.amount_paise)).toEqual([String(rupees(60_000))])
    expect(await hostelCharges(students.p1)).toEqual([])
    expect(await feeOf(students.p1, stays.p1)).toEqual({ state: 'none', reversed: false })

    const ok = await chargeStay(stays.p1, { amountPaise: rupees(40_000), dueOn, reason: 'Room 3 rate' })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect(await hostelCharges(students.p1)).toEqual([{ amount_paise: String(rupees(40_000)), reason: 'Room 3 rate' }])
    expect(await feeOf(students.p1, stays.p1)).toEqual({ state: 'charged' })
  })
})

describe('a day-one boarder moved stays settled (I1)', () => {
  it('with an account: the new stay is waived with the day-one reason', async () => {
    const old = await uploadStay(kids.one, bed('1', 'A'))
    const moved = await move(old, bed('2', 'A'))
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    expect(moved.body.fee).toEqual({ state: 'waived', reason: DAY_ONE_WAIVER_REASON })
    expect(await hostelCharges(kids.one)).toEqual([])
  })

  it('with no account yet: waived, and generating the account charges nothing', async () => {
    const old = await uploadStay(kids.c2a, bed('1', 'B'))
    const moved = await move(old, bed('2', 'B'))
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    expect(moved.body.fee).toEqual({ state: 'waived', reason: DAY_ONE_WAIVER_REASON })
    const generated = await generate(classOf.two)
    expect(generated.status, JSON.stringify(generated.body)).toBe(200)
    expect(generated.body).toMatchObject({ hostelCharged: 0, hostelUncharged: 0 })
    expect(await hostelCharges(kids.c2a)).toEqual([])

    // A waived stay may still be charged by the accountant (the room's category amount: no reason), once.
    const ok = await chargeStay(moved.body.id, { amountPaise: rupees(60_000), dueOn })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect(await feeOf(kids.c2a, moved.body.id)).toEqual({ state: 'charged' })
    const twice = await chargeStay(moved.body.id, { amountPaise: rupees(60_000), dueOn })
    expect(twice.status).toBe(409)
    expect(await hostelCharges(kids.c2a)).toHaveLength(1)
  })
})

describe('left and allotted again the same year (I2)', () => {
  it('is offered 0 with the fee already on the account: a second fee needs a reason', async () => {
    const first = await allot(kids.two, bed('5', 'A'), { amountPaise: rupees(60_000), dueOn })
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    expect(first.body.charged).toBe(true)
    expect((await listOf(kids.two)).hostelFeeOnAccount).toBe(true)
    const left = await vacate(first.body.id)
    expect(left.status, JSON.stringify(left.body)).toBe(200)
    // What the allot form reads for its pre-fill.
    expect((await listOf(kids.two)).hostelFeeOnAccount).toBe(true)
    expect((await listOf(kids.c2b)).hostelFeeOnAccount).toBe(false)

    const again = await allot(kids.two, bed('6', 'A'), { amountPaise: rupees(60_000), dueOn })
    expect(again.status).toBe(422)
    expect(again.body.error.code).toBe('reason_required')
    expect(again.body.error.message).toContain(HOSTEL_FEE_ON_ACCOUNT_TEXT)
    expect(again.body.error.details).toMatchObject({ offeredPaise: 0 })

    const back = await allot(kids.two, bed('6', 'A'), { amountPaise: 0, dueOn })
    expect(back.status, JSON.stringify(back.body)).toBe(201)
    expect(back.body.fee).toEqual({ state: 'charged' })
    expect((await hostelCharges(kids.two)).map((c) => c.amount_paise)).toEqual([String(rupees(60_000))])
    const [audit] = await q<{ after: { charge: Record<string, unknown> } }>(
      `SELECT after FROM audit_log WHERE action = 'hostel_allotment.allot' AND entity_id = $1`,
      [back.body.id],
    )
    expect(audit!.after.charge).toMatchObject({ offeredPaise: 0, amountPaise: 0, entryId: null })

    // A second fee with a reason is the office's call. (The ledger names an allotment once, so it is a new stay's.)
    const left2 = await vacate(back.body.id)
    expect(left2.status, JSON.stringify(left2.body)).toBe(200)
    const extra = await allot(kids.two, bed('6', 'B'), {
      amountPaise: rupees(10_000),
      dueOn,
      reason: 'Summer stay, billed apart',
    })
    expect(extra.status, JSON.stringify(extra.body)).toBe(201)
    expect((await hostelCharges(kids.two)).map((c) => c.amount_paise)).toEqual([
      String(rupees(60_000)),
      String(rupees(10_000)),
    ])
  })
})
