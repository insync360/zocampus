// A moved boarder is charged the year's hostel fee exactly once (Hostel, final review fix round 2), against Postgres:
// - R2: a stay generation could not charge (Hostel off) holds no fee this year, so moving it offers the new room's
//   category in full, not the difference; it is charged once, and nothing charges it again.
// - R1: a new boarder allotted after the new year began but before the rollover is charged on last year's account,
//   and that charge is this year's. Moved before the commit or after it, the new stay counts as covered (waived with
//   PREVIOUS_YEAR_FEE_REASON): generation skips it and charging it again needs a reason. A boarder since last year moved
//   in that window is still charged the new year's fee in full, once (N1).
//
// School A (people harness): classes 1 and 2, two students each. Class 1 has fee accounts for 2026-27.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { GenerateAccountsResult } from '@shared/fee-setup'
import {
  PREVIOUS_YEAR_FEE_REASON,
  type ApiAllotment,
  type ApiAllotmentList,
  type ApiHostelBuilding,
  type ApiHostelFeeCategory,
  type ApiStayCharge,
} from '@shared/hostel'
import type { ApiRolloverCommit, ApiRolloverPlan } from '@shared/rollover'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { chargeNewBoarders } from '../../hostel/charges'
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
const kids = { one: '', two: '' }
let roll = 290
const classOf = { one: '' }
let building: ApiHostelBuilding
let nonAc = ''

const room = (number: string) => building.floors.flatMap((f) => f.rooms).find((r) => r.number === number)!
const bed = (number: string, label: string) => room(number).beds.find((x) => x.label === label)!.id

/** Every hostel extra charge of the student, in any year: [year, rupees]. */
const fees = async (studentId: string) =>
  (
    await q<{ label: string; amount_paise: string }>(
      `SELECT y.label, l.amount_paise FROM ledger_entries l JOIN fee_accounts a ON a.id = l.account_id
         JOIN academic_years y ON y.id = a.academic_year_id
        WHERE a.student_id = $1 AND l.entry_type = 'extra_charge' ORDER BY l.entry_no`,
      [studentId],
    )
  ).map((r) => [r.label, Number(r.amount_paise) / 100])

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

async function move(allotmentId: string, bedId: string, charge?: Record<string, unknown>) {
  return (await p.as('admin')).request<ApiAllotment & Refusal>(
    'POST',
    `${H}/allotments/${allotmentId}/move`,
    { bedId, ...(charge ? { charge } : {}) },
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

const feeOf = async (studentId: string, allotmentId: string) =>
  (
    await (await p.as('accountant')).get<ApiAllotmentList>(`${H}/students/${studentId}/allotments`)
  ).body.allotments.find((a) => a.id === allotmentId)!.fee

const currentOf = async (studentId: string) =>
  (
    await q<{ id: string }>('SELECT id FROM hostel_allotments WHERE student_id = $1 AND to_date IS NULL', [studentId])
  )[0]!.id

/** Generation run again on the student's account for `label`: what it charges. */
async function generateAgain(studentId: string, label: string) {
  const [account] = await q<{ id: string }>(
    `SELECT a.id FROM fee_accounts a JOIN academic_years y ON y.id = a.academic_year_id
      WHERE a.student_id = $1 AND y.label = $2`,
    [studentId, label],
  )
  return withSchool(p.h.appDb, p.h.a.id, (scope) =>
    chargeNewBoarders(scope, [account!.id], {
      effectiveOn: '2027-04-20',
      now: new Date(),
      actor: { userId: null, name: 'Hostel Test' },
      newId: () => uuidv7(),
    }),
  )
}

/** A student enrolled in class 1's section this year, with a placeholder account (no charges). */
async function newStudent(admissionNo: string): Promise<string> {
  const [ref] = await q<{ section_id: string; academic_year_id: string; structure_id: string }>(
    `SELECT e.section_id, e.academic_year_id, a.structure_id FROM enrolments e
       JOIN fee_accounts a ON a.student_id = e.student_id WHERE e.student_id = $1`,
    [kids.one],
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
    [uuidv7(), p.h.a.id, id, ref!.academic_year_id, ref!.section_id, ++roll],
  )
  await q(
    `INSERT INTO fee_accounts (id, school_id, student_id, academic_year_id, structure_id, created_by_name)
     VALUES ($1, $2, $3, $4, $5, 'Rollover')`,
    [uuidv7(), p.h.a.id, id, ref!.academic_year_id, ref!.structure_id],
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
  ;[kids.one, kids.two] = [one[0]!.id, one[1]!.id]
  classOf.one = one[0]!.class_id
  const classIds = [...new Set(rows.map((r) => r.class_id))]
  await withSchool(p.h.appDb, p.h.a.id, async (scope) => {
    const year = (await feeYear(scope))!
    const actor = { userId: null, name: 'Hostel Test' }
    for (const classId of classIds) {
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
  await setHostel(true)
  const admin = await p.as('admin')
  const b = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/buildings`,
    { name: 'Move House', gender: 'any' },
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
  // Rooms 1 and 2: Non-AC; room 3: none (yet); rooms 5 and 6: AC.
  const accountant = await p.as('accountant')
  const category = async (name: string, amount: number) =>
    (
      await accountant.request<ApiHostelFeeCategory>(
        'POST',
        `${H}/fee-categories`,
        { name, amountPaise: rupees(amount) },
        key(),
      )
    ).body.id
  nonAc = await category('Non-AC', 60_000)
  const ac = await category('AC', 95_000)
  for (const [n, id] of [
    ['1', nonAc],
    ['2', nonAc],
    ['5', ac],
    ['6', ac],
  ] as const) {
    const r = await admin.request('PATCH', `${H}/rooms/${room(n).id}`, { feeCategoryId: id }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('a stay with no fee this year, moved to a dearer room (R2)', () => {
  it('is offered the new room in full, charged once, and never again', async () => {
    const s = await newStudent('R2-1')
    const r = await allot(s, bed('3', 'A'), { amountPaise: 0, dueOn })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    // Room 3 gets a category later; generation runs with Hostel off, so it can't charge the stay.
    const patched = await (
      await p.as('admin')
    ).request('PATCH', `${H}/rooms/${room('3').id}`, { feeCategoryId: nonAc }, key())
    expect(patched.status, JSON.stringify(patched.body)).toBe(200)
    await setHostel(false)
    const generated = await generate(classOf.one)
    expect(generated.status, JSON.stringify(generated.body)).toBe(200)
    expect(generated.body).toMatchObject({ hostelCharged: 0, hostelUncharged: 1 })
    await setHostel(true)
    expect(await feeOf(s, r.body.id)).toEqual({ state: 'none', reversed: false })

    // The difference (Rs 35,000) is not the offer: the whole AC fee is.
    const short = await move(r.body.id, bed('5', 'A'), { amountPaise: rupees(35_000), dueOn })
    expect(short.status).toBe(422)
    expect(short.body.error).toMatchObject({ code: 'reason_required', details: { offeredPaise: rupees(95_000) } })
    const moved = await move(r.body.id, bed('5', 'A'), { amountPaise: rupees(95_000), dueOn })
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    expect(moved.body.fee).toEqual({ state: 'charged' })
    expect(await fees(s)).toEqual([['2026-27', 95_000]])
    const [audit] = await q<{ after: { charge: Record<string, unknown> } }>(
      `SELECT after FROM audit_log WHERE action = 'hostel_allotment.move' AND entity_id = $1`,
      [moved.body.id],
    )
    expect(audit!.after.charge).toMatchObject({ offeredPaise: rupees(95_000), amountPaise: rupees(95_000) })

    // Nothing charges it again: not the accountant, not generation.
    expect((await chargeStay(moved.body.id, { amountPaise: rupees(95_000), dueOn })).status).toBe(409)
    expect(await generateAgain(s, '2026-27')).toEqual({ charged: 0, uncharged: 0 })
    expect(await fees(s)).toEqual([['2026-27', 95_000]])
  })
})

describe('a new boarder of the new year, moved around the rollover (R1)', () => {
  const s = { before: '', after: '', since: '' }
  const stays = { before: '', after: '' }

  it('is charged once, on last year’s account, moved before the commit or after it', async () => {
    s.since = await newStudent('R1-SINCE')
    const since = await allot(s.since, bed('6', 'A'), { amountPaise: rupees(95_000), dueOn })
    expect(since.status, JSON.stringify(since.body)).toBe(201)

    const admin = await p.as('admin')
    expect((await admin.request('POST', '/api/v1/rollover/prepare', {}, key())).status).toBe(200)
    expect((await admin.request('POST', '/api/v1/rollover/fee-structures/copy', {}, key())).status).toBe(200)
    p.h.runtime.clock.set('2027-04-10T04:30:00.000Z')
    p.signInAgain()

    ;[s.before, s.after] = [kids.one, kids.two]
    for (const [who, b] of [
      [s.before, bed('1', 'A')],
      [s.after, bed('1', 'B')],
    ] as const) {
      const r = await allot(who, b, { amountPaise: rupees(60_000), dueOn: '2027-04-25' })
      expect(r.status, JSON.stringify(r.body)).toBe(201)
      expect(r.body.charged).toBe(true)
    }
    // Before the commit: one new boarder moves to an equal room, and so does a boarder since 2026 (N1).
    const early = await move(await currentOf(s.before), bed('2', 'A'))
    expect(early.status, JSON.stringify(early.body)).toBe(201)
    stays.before = early.body.id
    const sinceMoved = await move(await currentOf(s.since), bed('6', 'B'))
    expect(sinceMoved.status, JSON.stringify(sinceMoved.body)).toBe(201)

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

    // After the commit: the other new boarder moves to an equal room.
    const late = await move(await currentOf(s.after), bed('2', 'B'))
    expect(late.status, JSON.stringify(late.body)).toBe(201)
    stays.after = late.body.id

    expect(await fees(s.before)).toEqual([['2026-27', 60_000]])
    expect(await fees(s.after)).toEqual([['2026-27', 60_000]])
    // The boarder since 2026 is carried and charged the new year's fee in full, once.
    expect(await fees(s.since)).toEqual([
      ['2026-27', 95_000],
      ['2027-28', 95_000],
    ])
  })

  it('the moved stays read as covered, and generation skips them', async () => {
    for (const who of ['before', 'after'] as const) {
      expect(await feeOf(s[who], stays[who])).toEqual({ state: 'waived', reason: PREVIOUS_YEAR_FEE_REASON })
      expect(await generateAgain(s[who], '2027-28')).toEqual({ charged: 0, uncharged: 0 })
    }
    expect(await fees(s.before)).toEqual([['2026-27', 60_000]])
  })

  it('charging one again needs a reason, even at the room’s amount', async () => {
    const refused = await chargeStay(stays.after, { amountPaise: rupees(60_000), dueOn: '2027-05-01' })
    expect(refused.status).toBe(422)
    expect(refused.body.error).toMatchObject({ code: 'reason_required', details: { offeredPaise: 0 } })
    expect(refused.body.error.message).toContain(PREVIOUS_YEAR_FEE_REASON)
    const ok = await chargeStay(stays.after, {
      amountPaise: rupees(60_000),
      dueOn: '2027-05-01',
      reason: 'Stays on for a second year',
    })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect(await fees(s.after)).toEqual([
      ['2026-27', 60_000],
      ['2027-28', 60_000],
    ])
  })

  it('a covered stay moved to a dearer room is offered the difference only', async () => {
    const dearer = await move(stays.before, bed('5', 'B'))
    expect(dearer.status).toBe(422)
    expect(dearer.body.error).toMatchObject({ code: 'reason_required', details: { offeredPaise: rupees(35_000) } })
  })
})
