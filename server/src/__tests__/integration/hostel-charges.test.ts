// The hostel fee (Hostel, Task 7), end to end against Postgres: fee categories per year (who may set them); allotting
// charges the room's category once as a "Hostel fee" on the student's account, a retried allot charges nothing more,
// a different amount needs a reason; a move to a dearer room charges the difference, a cheaper one charges nothing and
// leaves the accountant a note; the year rollover carries continuing boarders into the new year and the new year's
// accounts charge each of them once (Review Focus 4: a boarder who left before the rollover is not charged, and
// generating the accounts again charges nothing more).
//
// School A (people harness): classes 1 and 2, two students each, a fee account each for 2026-27.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiFeeAccount } from '@shared/fee-setup'
import type {
  ApiAllotment,
  ApiAllotmentList,
  ApiHostelBuilding,
  ApiHostelFeeCategory,
  ApiHostelFeeCategoryList,
  ApiHostelLayout,
} from '@shared/hostel'
import type { ApiRolloverCommit, ApiRolloverPlan } from '@shared/rollover'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const H = '/api/v1/hostel'
type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

const rupees = (n: number) => n * 100
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

let today: string
let dueOn: string
/** Class 1's two students: the boarders. */
const kids = { a: '', b: '' }
let building: ApiHostelBuilding
const cat = { nonAc: '', ac: '', basic: '' }

/** Bed `label` of room `number`. */
const bed = (number: string, label: string) =>
  building.floors
    .flatMap((f) => f.rooms)
    .find((r) => r.number === number)!
    .beds.find((x) => x.label === label)!.id

const hostelCharges = (studentId: string, label = '2026-27') =>
  q<{ amount_paise: string; due_on: string; charge_name: string; hostel_allotment_id: string; reason: string | null }>(
    `SELECT l.amount_paise, l.due_on::text AS due_on, l.charge_name, l.hostel_allotment_id, l.reason
       FROM ledger_entries l JOIN fee_accounts a ON a.id = l.account_id
       JOIN academic_years y ON y.id = a.academic_year_id AND y.label = $2
      WHERE a.student_id = $1 AND l.entry_type = 'extra_charge' ORDER BY l.entry_no`,
    [studentId, label],
  )

async function setUpFees(schoolId: string) {
  await withSchool(p.h.appDb, schoolId, async (scope) => {
    const year = (await feeYear(scope))!
    const actor = { userId: null, name: 'Hostel Test' }
    const { rows: classes } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
    for (const c of classes) {
      await writeStructureVersion(scope, {
        yearId: year.id,
        classId: c.id,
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
    await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
  })
}

async function allot(studentId: string, bedId: string, charge: Record<string, unknown>, headers = key()) {
  const admin = await p.as('frontOffice')
  return admin.request<ApiAllotment & Refusal>('POST', `${H}/allotments`, { studentId, bedId, charge }, headers)
}

async function move(allotmentId: string, bedId: string, charge?: Record<string, unknown>) {
  const admin = await p.as('admin')
  return admin.request<ApiAllotment & Refusal>(
    'POST',
    `${H}/allotments/${allotmentId}/move`,
    { bedId, ...(charge ? { charge } : {}) },
    key(),
  )
}

const currentOf = async (studentId: string) =>
  (
    await q<{ id: string }>('SELECT id FROM hostel_allotments WHERE student_id = $1 AND to_date IS NULL', [studentId])
  )[0]!.id

beforeAll(async () => {
  p = await createPeopleHarness()
  today = p.h.runtime.clock.todayIST()
  dueOn = '2026-10-17'
  const rows = await q<{ id: string; class_name: string }>(
    `SELECT s.id, c.name AS class_name
       FROM students s JOIN enrolments e ON e.student_id = s.id AND e.status = 'active'
       JOIN sections sec ON sec.id = e.section_id JOIN classes c ON c.id = sec.class_id
      WHERE s.school_id = $1 ORDER BY s.admission_no`,
    [p.h.a.id],
  )
  const one = rows.filter((r) => r.class_name === '1').map((r) => r.id)
  expect(one).toHaveLength(2)
  ;[kids.a, kids.b] = [one[0]!, one[1]!]
  await setUpFees(p.h.a.id)
  await p.h.db.pool.query(
    `UPDATE schools SET settings = settings || jsonb_build_object('modules',
                         coalesce(settings -> 'modules', '{}'::jsonb) || '{"hos": true}'::jsonb)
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
    { name: 'Ground' },
    key(),
  )
  const quick = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/floors/${floor.body.floors[0]!.id}/quick-rooms`,
    { count: 3, bedsPerRoom: 2, startNumber: 1 },
    key(),
  )
  expect(quick.status, JSON.stringify(quick.body)).toBe(201)
  building = quick.body
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('fee categories', () => {
  it('the accountant sets the year’s categories; front office reads them and sets none', async () => {
    const accountant = await p.as('accountant')
    for (const [k, name, amount] of [
      ['nonAc', 'Non-AC 4-bed', 60_000],
      ['ac', 'AC 2-bed', 95_000],
      ['basic', 'Basic dorm', 40_000],
    ] as const) {
      const r = await accountant.request<ApiHostelFeeCategory>(
        'POST',
        `${H}/fee-categories`,
        { name, amountPaise: rupees(amount) },
        key(),
      )
      expect(r.status, JSON.stringify(r.body)).toBe(201)
      cat[k] = r.body.id
    }
    const front = await p.as('frontOffice')
    const refused = await front.request('POST', `${H}/fee-categories`, { name: 'X', amountPaise: 100 }, key())
    expect(refused.status).toBe(403)
    const list = await front.get<ApiHostelFeeCategoryList>(`${H}/fee-categories`)
    expect(list.status).toBe(200)
    expect(list.body.year.label).toBe('2026-27')
    expect(list.body.categories.map((c) => [c.name, c.amountPaise])).toEqual([
      ['AC 2-bed', rupees(95_000)],
      ['Basic dorm', rupees(40_000)],
      ['Non-AC 4-bed', rupees(60_000)],
    ])
    const dup = await accountant.request<Refusal>(
      'POST',
      `${H}/fee-categories`,
      { name: 'AC 2-bed', amountPaise: 100 },
      key(),
    )
    expect(dup.status).toBe(409)
    // A change, audited, applies from now on.
    const patched = await accountant.request<ApiHostelFeeCategory>(
      'PATCH',
      `${H}/fee-categories/${cat.basic}`,
      { amountPaise: rupees(45_000) },
      key(),
    )
    expect(patched.status, JSON.stringify(patched.body)).toBe(200)
    expect(patched.body.amountPaise).toBe(rupees(45_000))
    const audits = await q<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND action LIKE 'hostel_fee_category.%' ORDER BY id`,
      [p.h.a.id],
    )
    expect(audits.map((a) => a.action)).toEqual([
      ...Array(3).fill('hostel_fee_category.create'),
      'hostel_fee_category.update',
    ])
    // School B can't see or change school A's category.
    const other = await (
      await p.as('adminB')
    ).request('PATCH', `${H}/fee-categories/${cat.basic}`, { amountPaise: 100 }, key())
    expect(other.status).toBeGreaterThanOrEqual(403)
    expect((await q('SELECT amount_paise FROM hostel_fee_categories WHERE id = $1', [cat.basic]))[0]).toEqual({
      amount_paise: String(rupees(45_000)),
    })
  })

  it('each room carries a category; an unknown one is refused', async () => {
    const admin = await p.as('admin')
    const rooms = building.floors[0]!.rooms
    for (const [room, id] of [
      [rooms[0]!, cat.nonAc],
      [rooms[1]!, cat.ac],
      [rooms[2]!, cat.basic],
    ] as const) {
      const r = await admin.request('PATCH', `${H}/rooms/${room.id}`, { feeCategoryId: id }, key())
      expect(r.status, JSON.stringify(r.body)).toBe(200)
    }
    const bad = await admin.request('PATCH', `${H}/rooms/${rooms[0]!.id}`, { feeCategoryId: p.key() }, key())
    expect(bad.status).toBe(404)
    // The layout names each room's category this year (Task 9 fix), for the website's offer.
    const layout = await (await p.as('frontOffice')).get<ApiHostelLayout>(`${H}/layout`)
    expect(
      layout.body.buildings[0]!.floors[0]!.rooms.map((r) => [r.number, r.category?.name, r.category?.amountPaise]),
    ).toEqual([
      ['1', 'Non-AC 4-bed', rupees(60_000)],
      ['2', 'AC 2-bed', rupees(95_000)],
      ['3', 'Basic dorm', rupees(45_000)],
    ])
  })
})

describe('charging at allotment', () => {
  it('allot charges Rs 60,000 once as "Hostel fee"; a retry with the same key charges nothing more', async () => {
    const headers = key()
    const charge = { amountPaise: rupees(60_000), dueOn }
    const r = await allot(kids.a, bed('1', 'A'), charge, headers)
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.charged).toBe(true)
    expect(r.body.fee).toEqual({ state: 'charged' })
    const again = await allot(kids.a, bed('1', 'A'), charge, headers)
    expect(again.status).toBe(201)
    expect(again.body.id).toBe(r.body.id)
    const charges = await hostelCharges(kids.a)
    expect(charges).toEqual([
      {
        amount_paise: String(rupees(60_000)),
        due_on: dueOn,
        charge_name: 'Hostel fee',
        hostel_allotment_id: r.body.id,
        reason: null,
      },
    ])
    // The counter's account shows it as a due of its own.
    const account = await (await p.as('accountant')).get<ApiFeeAccount>(`/api/v1/fees/accounts/${kids.a}`)
    expect(account.body.instalments.find((i) => i.name === 'Hostel fee')).toMatchObject({
      amountPaise: rupees(60_000),
    })
    expect(account.body.notes).toBeUndefined()
  })

  it('an amount other than the one offered needs a reason (422), and nothing is written without one', async () => {
    const before = await q('SELECT 1 FROM hostel_allotments WHERE student_id = $1', [kids.b])
    const r = await allot(kids.b, bed('1', 'B'), { amountPaise: rupees(50_000), dueOn })
    expect(r.status).toBe(422)
    expect(r.body.error.code).toBe('reason_required')
    expect(await q('SELECT 1 FROM hostel_allotments WHERE student_id = $1', [kids.b])).toEqual(before)
    expect(await hostelCharges(kids.b)).toEqual([])
    const ok = await allot(kids.b, bed('1', 'B'), { amountPaise: rupees(50_000), dueOn, reason: 'Joined in October' })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect((await hostelCharges(kids.b)).map((c) => [c.amount_paise, c.reason])).toEqual([
      [String(rupees(50_000)), 'Joined in October'],
    ])
  })

  it('a charge of 0 needs a reason, then saves the allotment uncharged and writes no ledger entry', async () => {
    const [girl] = await q<{ id: string }>(
      `SELECT s.id FROM students s JOIN enrolments e ON e.student_id = s.id AND e.status = 'active'
        WHERE s.school_id = $1 AND s.id <> ALL($2::uuid[]) ORDER BY s.admission_no LIMIT 1`,
      [p.h.a.id, [kids.a, kids.b]],
    )
    const silent = await allot(girl!.id, bed('3', 'A'), { amountPaise: 0, dueOn })
    expect(silent.status).toBe(422)
    expect(silent.body.error.code).toBe('reason_required')
    const r = await allot(girl!.id, bed('3', 'A'), { amountPaise: 0, dueOn, reason: 'Staff ward' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.charged).toBe(false)
    expect(r.body.fee).toEqual({ state: 'waived', reason: 'Staff ward' })
    expect(await hostelCharges(girl!.id)).toEqual([])
    const vacated = await (
      await p.as('admin')
    ).request('POST', `${H}/allotments/${r.body.id}/vacate`, { reason: 'left_hostel', on: today }, key())
    expect(vacated.status, JSON.stringify(vacated.body)).toBe(200)
  })
})

describe('moving rooms', () => {
  it('a move to a dearer room charges the difference on the new allotment', async () => {
    // Charging nothing for a dearer room (no charge given) is a waiver: it needs a reason.
    const silent = await move(await currentOf(kids.a), bed('2', 'A'))
    expect(silent.status).toBe(422)
    const r = await move(await currentOf(kids.a), bed('2', 'A'), { amountPaise: rupees(35_000), dueOn })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.charged).toBe(true)
    const charges = await hostelCharges(kids.a)
    expect(charges.map((c) => Number(c.amount_paise))).toEqual([rupees(60_000), rupees(35_000)])
    expect(charges[1]!.hostel_allotment_id).toBe(r.body.id)
    // The full category amount is not what is offered on a move: it needs a reason.
    const back = await move(r.body.id, bed('2', 'B'), { amountPaise: rupees(95_000), dueOn })
    expect(back.status).toBe(422)
  })

  it('a move to a cheaper room charges nothing and leaves the accountant a note', async () => {
    const r = await move(await currentOf(kids.b), bed('3', 'B'), { amountPaise: 0, dueOn })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.charged).toBe(false)
    // The year's hostel fee stands on the account through the old stay: charged, not waived.
    expect(r.body.fee).toEqual({ state: 'charged' })
    expect((await hostelCharges(kids.b)).map((c) => Number(c.amount_paise))).toEqual([rupees(50_000)])
    const account = await (await p.as('accountant')).get<ApiFeeAccount>(`/api/v1/fees/accounts/${kids.b}`)
    expect(account.body.notes).toEqual([
      expect.objectContaining({ body: 'Moved to a cheaper room: consider a concession' }),
    ])
  })
})

describe('the year rollover', () => {
  it('rollover charges continuing boarders once', async () => {
    const admin = await p.as('admin')
    const prepared = await admin.request('POST', '/api/v1/rollover/prepare', {}, key())
    expect(prepared.status, JSON.stringify(prepared.body)).toBe(200)
    // The year's categories were copied into the new year, by name.
    const next = await admin.get<ApiHostelFeeCategoryList>(`${H}/fee-categories?year=2027-28`)
    expect(next.body.categories.map((c) => c.name)).toEqual(['AC 2-bed', 'Basic dorm', 'Non-AC 4-bed'])
    const copied = await admin.request('POST', '/api/v1/rollover/fee-structures/copy', {}, key())
    expect(copied.status, JSON.stringify(copied.body)).toBe(200)

    // Boarder B leaves the hostel before the year ends; boarder A stays (in room 2, AC 2-bed).
    const left = await admin.request(
      'POST',
      `${H}/allotments/${await currentOf(kids.b)}/vacate`,
      { reason: 'left_hostel', on: today },
      key(),
    )
    expect(left.status, JSON.stringify(left.body)).toBe(200)

    p.h.runtime.clock.set('2027-04-01T04:30:00.000Z')
    p.signInAgain()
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

    // A's stay: last year's closed on the new year's first day, the same bed again from that day.
    const stays = await q<{ from_date: string; to_date: string | null; end_reason: string | null; source: string }>(
      `SELECT from_date::text AS from_date, to_date::text AS to_date, end_reason, source FROM hostel_allotments
        WHERE student_id = $1 ORDER BY created_at, id`,
      [kids.a],
    )
    expect(stays.slice(-2)).toEqual([
      { from_date: today, to_date: '2027-04-01', end_reason: 'year_end', source: 'office' },
      { from_date: '2027-04-01', to_date: null, end_reason: null, source: 'rollover' },
    ])

    const newYear = async () =>
      q<{ student_id: string; amount_paise: string; due_on: string }>(
        `SELECT a.student_id, l.amount_paise, l.due_on::text AS due_on
           FROM ledger_entries l JOIN fee_accounts a ON a.id = l.account_id
           JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2027-28'
          WHERE a.school_id = $1 AND l.entry_type = 'extra_charge'`,
        [p.h.a.id],
      )
    expect(await newYear()).toEqual([
      { student_id: kids.a, amount_paise: String(rupees(95_000)), due_on: '2027-06-10' },
    ])

    // Generating the new year's accounts again charges nothing more.
    const again = await (
      await p.as('accountant')
    ).request<{ created: number }>('POST', '/api/v1/fees/accounts/generate', {}, key())
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(again.body.created).toBe(0)
    expect(await newYear()).toHaveLength(1)

    // Task 9 fix: room 2 still names last year's AC 2-bed; the layout resolves it to this year's of the same name.
    const room2 = (await (await p.as('admin')).get<ApiHostelLayout>(`${H}/layout`)).body.buildings[0]!.floors[0]!
      .rooms[1]!
    expect(room2.feeCategoryId).toBe(cat.ac)
    const thisYear = (await (await p.as('admin')).get<ApiHostelFeeCategoryList>(`${H}/fee-categories`)).body
    expect(thisYear.year.label).toBe('2027-28')
    const acNow = thisYear.categories.find((c) => c.name === 'AC 2-bed')!
    expect(acNow.id).not.toBe(cat.ac)
    expect(room2.category).toEqual(acNow)
    // A's rolled-over stay, charged by generation.
    const stay = (await (await p.as('accountant')).get<ApiAllotmentList>(`${H}/students/${kids.a}/allotments`)).body
      .allotments[0]!
    expect([stay.source, stay.fee]).toEqual(['rollover', { state: 'charged' }])
  })
})
