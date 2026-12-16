// Hostel allotments (Task 5), end to end against Postgres: allot, move and vacate through the API; the rules (a taken
// bed, a second bed, the other gender, an unrecorded gender, a bed out of use, a student with no class); two office
// users racing for one bed; the bed map and both history lists; a student who leaves the school losing their bed
// (leaveSchool); front office allots, a warden reads their own buildings only and allots nothing; school B never
// reaches school A's allotments; every write audited. (A rollover withdrawal is tested in rollover.test.ts.)
//
// School A (people harness) has four students: two boys and two girls, two in 1-A and two in 2-A.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiAllotment, ApiAllotmentList, ApiHostelBuilding, ApiHostelLayout } from '@shared/hostel'
import { seedSchoolUsers } from '../../db/seed/users'
import { uuidv7 } from '../../lib/uuid'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const H = '/api/v1/hostel'
const warden = { staffId: '', email: 'warden.allot@people.example' }
type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

let today: string
/** School A's students: two boys and two girls. */
const kids = { boy1: '', boy2: '', girl1: '', girl2: '' }
let boys: ApiHostelBuilding
let girls: ApiHostelBuilding
let anyone: ApiHostelBuilding

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const charge = () => ({ amountPaise: 0, dueOn: today })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

/** Bed `label` of room `number` in a building. */
const bed = (b: ApiHostelBuilding, number: string, label: string) =>
  b.floors
    .flatMap((f) => f.rooms)
    .find((r) => r.number === number)!
    .beds.find((x) => x.label === label)!.id

async function setHostel(on: boolean, schoolId = p.h.a.id) {
  await p.h.db.pool.query(
    `UPDATE schools
        SET settings = settings || jsonb_build_object('modules',
                         coalesce(settings -> 'modules', '{}'::jsonb) || jsonb_build_object('hos', $2::boolean))
      WHERE id = $1`,
    [schoolId, on],
  )
}

async function building(name: string, gender: 'boys' | 'girls' | 'any'): Promise<ApiHostelBuilding> {
  const admin = await p.as('admin')
  const b = await admin.request<ApiHostelBuilding>('POST', `${H}/buildings`, { name, gender }, key())
  expect(b.status, JSON.stringify(b.body)).toBe(201)
  const floor = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/buildings/${b.body.id}/floors`,
    { name: 'Ground' },
    key(),
  )
  const quick = await admin.request<ApiHostelBuilding>(
    'POST',
    `${H}/floors/${floor.body.floors[0]!.id}/quick-rooms`,
    { count: 2, bedsPerRoom: 2, startNumber: 1 },
    key(),
  )
  expect(quick.status, JSON.stringify(quick.body)).toBe(201)
  return quick.body
}

let wardenJar: Map<string, string> | undefined
async function asWarden(): Promise<Browser> {
  const browser = new Browser(p.h.app, p.h.a.subdomain)
  if (wardenJar) {
    for (const [k, v] of wardenJar) browser.cookies.set(k, v)
    return browser
  }
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', { identifier: warden.email, password: PASSWORD })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  wardenJar = new Map(browser.cookies)
  return browser
}

async function allot(studentId: string, bedId: string, person: 'admin' | 'frontOffice' = 'admin') {
  const who = await p.as(person)
  return who.request<ApiAllotment & Refusal>('POST', `${H}/allotments`, { studentId, bedId, charge: charge() }, key())
}

async function rowsOf(studentId: string) {
  return q<{ id: string; bed_id: string; from_date: string; to_date: string | null; end_reason: string | null }>(
    `SELECT id, bed_id, from_date::text AS from_date, to_date::text AS to_date, end_reason
       FROM hostel_allotments WHERE student_id = $1 ORDER BY created_at, id`,
    [studentId],
  )
}

const auditCount = async (action: string) =>
  Number(
    (
      await q<{ n: string }>('SELECT count(*) AS n FROM audit_log WHERE school_id = $1 AND action = $2', [
        p.h.a.id,
        action,
      ])
    )[0]!.n,
  )

beforeAll(async () => {
  p = await createPeopleHarness()
  const { h } = p
  today = h.runtime.clock.todayIST()
  const students = await q<{ id: string; gender: string }>(
    'SELECT id, gender FROM students WHERE school_id = $1 ORDER BY admission_no',
    [h.a.id],
  )
  const m = students.filter((s) => s.gender === 'M')
  const f = students.filter((s) => s.gender === 'F')
  Object.assign(kids, { boy1: m[0]!.id, boy2: m[1]!.id, girl1: f[0]!.id, girl2: f[1]!.id })
  warden.staffId = uuidv7()
  await h.db.pool.query(
    `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
     VALUES ($1, $2, 'W-101', 'Warden Allot', 'non_teaching', '2026-06-01')`,
    [warden.staffId, h.a.id],
  )
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: 'Warden Allot', email: warden.email, roles: ['warden'], staffId: warden.staffId, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
  await setHostel(true)
  await setHostel(true, h.b.id)
  boys = await building('Boys Block', 'boys')
  girls = await building('Girls Block', 'girls')
  anyone = await building('Guest House', 'any')
  const admin = await p.as('admin')
  const listed = await admin.request('PUT', `${H}/buildings/${boys.id}/wardens`, { staffIds: [warden.staffId] }, key())
  expect(listed.status).toBe(200)
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('hostel allotments', () => {
  it('allots a boy into the boys block: on the bed map and in both history lists, audited', async () => {
    const audits = await auditCount('hostel_allotment.allot')
    const r = await allot(kids.boy1, bed(boys, '1', 'A'))
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      studentId: kids.boy1,
      bedId: bed(boys, '1', 'A'),
      buildingId: boys.id,
      buildingName: 'Boys Block',
      floorName: 'Ground',
      roomNumber: '1',
      bedLabel: 'A',
      from: today,
      to: null,
      endReason: null,
      source: 'office',
      charged: false,
    })
    expect(await auditCount('hostel_allotment.allot')).toBe(audits + 1)

    const admin = await p.as('admin')
    const layout = (await admin.get<ApiHostelLayout>(`${H}/layout`)).body
    const shown = layout.buildings.find((b) => b.id === boys.id)!
    const current = shown.floors[0]!.rooms[0]!.beds[0]!.current
    expect(current).toMatchObject({ allotmentId: r.body.id, studentId: kids.boy1, name: r.body.studentName })
    expect(current!.classLabel).toMatch(/^[12]-A$/)
    expect(layout.occupancy.filled).toBe(1)

    const byStudent = await admin.get<ApiAllotmentList>(`${H}/students/${kids.boy1}/allotments`)
    expect(byStudent.status).toBe(200)
    expect(byStudent.body.allotments.map((a) => a.id)).toEqual([r.body.id])
    const byBed = await admin.get<ApiAllotmentList>(`${H}/beds/${bed(boys, '1', 'A')}/allotments`)
    expect(byBed.status).toBe(200)
    expect(byBed.body.allotments.map((a) => a.id)).toEqual([r.body.id])
  })

  it('refuses a taken bed, a second bed, the other gender, and a bed out of use', async () => {
    const taken = await allot(kids.boy2, bed(boys, '1', 'A'))
    expect(taken.status).toBe(409)
    expect(taken.body.error.code).toBe('bed_taken')

    const second = await allot(kids.boy1, bed(boys, '1', 'B'))
    expect(second.status).toBe(409)
    expect(second.body.error.code).toBe('already_boarder')

    const mismatch = await allot(kids.girl1, bed(boys, '1', 'B'))
    expect(mismatch.status).toBe(409)
    expect(mismatch.body.error.code).toBe('gender_mismatch')
    const other = await allot(kids.boy2, bed(girls, '1', 'A'))
    expect(other.body.error.code).toBe('gender_mismatch')

    const admin = await p.as('admin')
    const broken = await admin.request('PATCH', `${H}/beds/${bed(boys, '2', 'B')}`, { status: 'out_of_order' }, key())
    expect(broken.status).toBe(200)
    const unusable = await allot(kids.boy2, bed(boys, '2', 'B'))
    expect(unusable.status).toBe(409)
    expect(unusable.body.error.code).toBe('bed_not_usable')

    // Nothing was written by any refusal.
    expect(await rowsOf(kids.boy2)).toEqual([])
    expect(await rowsOf(kids.girl1)).toEqual([])
  })

  it('gender_unknown: a student whose gender is not recorded as a boy or girl goes only into a building for anyone', async () => {
    await q(`UPDATE students SET gender = 'O' WHERE id = $1`, [kids.girl2])
    try {
      const refused = await allot(kids.girl2, bed(girls, '2', 'A'))
      expect(refused.status).toBe(409)
      expect(refused.body.error.code).toBe('gender_unknown')
      expect(refused.body.error.message).toMatch(/profile/)
      const alsoBoys = await allot(kids.girl2, bed(boys, '2', 'A'))
      expect(alsoBoys.body.error.code).toBe('gender_unknown')
      const ok = await allot(kids.girl2, bed(anyone, '2', 'A'))
      expect(ok.status, JSON.stringify(ok.body)).toBe(201)
      const admin = await p.as('admin')
      const out = await admin.request(
        'POST',
        `${H}/allotments/${ok.body.id}/vacate`,
        { reason: 'other', on: today },
        key(),
      )
      expect(out.status, JSON.stringify(out.body)).toBe(200)
    } finally {
      await q(`UPDATE students SET gender = 'F' WHERE id = $1`, [kids.girl2])
    }
  })

  it('concurrent allot of one bed: two office users at once, exactly one gets it, the other bed_taken', async () => {
    const target = bed(anyone, '1', 'A')
    const admin = await p.as('admin')
    const fo = await p.as('frontOffice')
    const [a, b] = await Promise.all([
      admin.request<ApiAllotment & Refusal>(
        'POST',
        `${H}/allotments`,
        { studentId: kids.girl1, bedId: target, charge: charge() },
        key(),
      ),
      fo.request<ApiAllotment & Refusal>(
        'POST',
        `${H}/allotments`,
        { studentId: kids.boy2, bedId: target, charge: charge() },
        key(),
      ),
    ])
    expect([a.status, b.status].sort()).toEqual([201, 409])
    const loser = a.status === 409 ? a : b
    expect(loser.body.error.code).toBe('bed_taken')
    const open = await q<{ n: string }>(
      'SELECT count(*) AS n FROM hostel_allotments WHERE bed_id = $1 AND to_date IS NULL',
      [target],
    )
    expect(Number(open[0]!.n)).toBe(1)
    // Whoever won leaves again, so the next tests start from the same place.
    const winner = a.status === 201 ? a : b
    const out = await admin.request(
      'POST',
      `${H}/allotments/${winner.body.id}/vacate`,
      { reason: 'other', on: today },
      key(),
    )
    expect(out.status).toBe(200)
  })

  it('move closes the old allotment with "moved" and opens a new one; the old bed is free', async () => {
    const admin = await p.as('admin')
    const [current] = (await admin.get<ApiAllotmentList>(`${H}/students/${kids.boy1}/allotments`)).body.allotments
    const audits = await auditCount('hostel_allotment.move')
    const moved = await admin.request<ApiAllotment>(
      'POST',
      `${H}/allotments/${current!.id}/move`,
      { bedId: bed(boys, '2', 'A') },
      key(),
    )
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    expect(moved.body).toMatchObject({ bedId: bed(boys, '2', 'A'), roomNumber: '2', from: today, to: null })
    expect(moved.body.id).not.toBe(current!.id)
    expect(await auditCount('hostel_allotment.move')).toBe(audits + 1)
    expect(await rowsOf(kids.boy1)).toEqual([
      { id: current!.id, bed_id: bed(boys, '1', 'A'), from_date: today, to_date: today, end_reason: 'moved' },
      { id: moved.body.id, bed_id: bed(boys, '2', 'A'), from_date: today, to_date: null, end_reason: null },
    ])
    const history = (await admin.get<ApiAllotmentList>(`${H}/students/${kids.boy1}/allotments`)).body.allotments
    expect(history.map((a) => a.id)).toEqual([moved.body.id, current!.id])
    expect(history[1]).toMatchObject({ to: today, endReason: 'moved' })

    // The old allotment is history: it can't be moved or vacated again, and the database refuses to change it.
    const again = await admin.request<Refusal>(
      'POST',
      `${H}/allotments/${current!.id}/move`,
      { bedId: bed(boys, '1', 'B') },
      key(),
    )
    expect(again.status).toBe(409)
    await expect(q(`UPDATE hostel_allotments SET end_reason = 'other' WHERE id = $1`, [current!.id])).rejects.toThrow(
      /history/,
    )
    await expect(q(`DELETE FROM hostel_allotments WHERE id = $1`, [current!.id])).rejects.toThrow(/history/)
    // Moving into a taken bed or the other gender's building is refused like an allotment.
    const wrong = await admin.request<Refusal>(
      'POST',
      `${H}/allotments/${moved.body.id}/move`,
      { bedId: bed(girls, '1', 'B') },
      key(),
    )
    expect(wrong.body.error.code).toBe('gender_mismatch')
    // The old bed takes a new boarder.
    const next = await allot(kids.boy2, bed(boys, '1', 'A'))
    expect(next.status, JSON.stringify(next.body)).toBe(201)
  })

  it('vacate sets the last date and reason; the date is checked', async () => {
    const admin = await p.as('admin')
    const [current] = (await admin.get<ApiAllotmentList>(`${H}/students/${kids.boy1}/allotments`)).body.allotments
    const early = await admin.request<Refusal>(
      'POST',
      `${H}/allotments/${current!.id}/vacate`,
      { reason: 'left_hostel', on: '2026-04-01' },
      key(),
    )
    expect(early.status).toBe(400)
    const audits = await auditCount('hostel_allotment.vacate')
    const out = await admin.request<ApiAllotment>(
      'POST',
      `${H}/allotments/${current!.id}/vacate`,
      { reason: 'left_hostel', on: today, note: 'Going home daily now' },
      key(),
    )
    expect(out.status, JSON.stringify(out.body)).toBe(200)
    expect(out.body).toMatchObject({ id: current!.id, to: today, endReason: 'left_hostel' })
    expect(await auditCount('hostel_allotment.vacate')).toBe(audits + 1)
    const twice = await admin.request<Refusal>(
      'POST',
      `${H}/allotments/${current!.id}/vacate`,
      { reason: 'left_hostel', on: today },
      key(),
    )
    expect(twice.status).toBe(409)
  })

  it('front office allots; a warden reads only their own buildings and allots nothing', async () => {
    const fo = await allot(kids.girl1, bed(girls, '1', 'A'), 'frontOffice')
    expect(fo.status, JSON.stringify(fo.body)).toBe(201)

    const w = await asWarden()
    const refused = await w.request<Refusal>(
      'POST',
      `${H}/allotments`,
      { studentId: kids.girl2, bedId: bed(girls, '1', 'B'), charge: charge() },
      key(),
    )
    expect(refused.status).toBe(403)
    expect(
      (await w.request('POST', `${H}/allotments/${fo.body.id}/vacate`, { reason: 'other', on: today }, key())).status,
    ).toBe(403)
    // Their own building's bed history, with the boarder's name; not the girls block's.
    const own = await w.get<ApiAllotmentList>(`${H}/beds/${bed(boys, '1', 'A')}/allotments`)
    expect(own.status).toBe(200)
    expect(own.body.allotments.map((a) => a.studentId)).toEqual([kids.boy2, kids.boy1])
    expect((await w.get(`${H}/beds/${bed(girls, '1', 'A')}/allotments`)).status).toBe(403)
    // A student's history shows only the stays in the warden's buildings.
    const girl = await w.get<ApiAllotmentList>(`${H}/students/${kids.girl1}/allotments`)
    expect(girl.status).toBe(200)
    expect(girl.body.allotments).toEqual([])
    const boy = await w.get<ApiAllotmentList>(`${H}/students/${kids.boy1}/allotments`)
    expect(boy.body.allotments.every((a) => a.buildingId === boys.id)).toBe(true)
    expect(boy.body.allotments).toHaveLength(2)
    // A teacher (not a warden) reads nothing.
    expect((await (await p.as('teacher')).get(`${H}/students/${kids.boy1}/allotments`)).status).toBe(403)
  })

  it('a student who leaves the school loses their bed on their last day (left_school, audited)', async () => {
    const admin = await p.as('admin')
    const [current] = (await admin.get<ApiAllotmentList>(`${H}/students/${kids.boy2}/allotments`)).body.allotments
    expect(current!.to).toBeNull()
    const audits = await auditCount('hostel_allotment.vacate')
    const left = await admin.request(
      'POST',
      `/api/v1/students/${kids.boy2}/withdraw`,
      { reasonCode: 'relocation', effectiveOn: today },
      key(),
    )
    expect(left.status, JSON.stringify(left.body)).toBe(201)
    // (boy2 may also have a closed stay from the race above.)
    expect((await rowsOf(kids.boy2)).find((r) => r.id === current!.id)).toEqual({
      id: current!.id,
      bed_id: bed(boys, '1', 'A'),
      from_date: today,
      to_date: today,
      end_reason: 'left_school',
    })
    expect((await rowsOf(kids.boy2)).filter((r) => r.to_date === null)).toEqual([])
    expect(await auditCount('hostel_allotment.vacate')).toBe(audits + 1)
    // And can't be given a bed again while they are not at the school.
    const again = await allot(kids.boy2, bed(boys, '1', 'B'))
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('student_not_enrolled')
  })

  it("school B's admin never reaches school A's allotments", async () => {
    const b = await p.as('adminB')
    const [mine] = (await (await p.as('admin')).get<ApiAllotmentList>(`${H}/students/${kids.girl1}/allotments`)).body
      .allotments
    expect((await b.get(`${H}/students/${kids.girl1}/allotments`)).status).toBe(404)
    expect((await b.get(`${H}/beds/${bed(girls, '1', 'A')}/allotments`)).status).toBe(404)
    expect(
      (await b.request('POST', `${H}/allotments/${mine!.id}/vacate`, { reason: 'other', on: today }, key())).status,
    ).toBe(404)
    expect(
      (await b.request('POST', `${H}/allotments/${mine!.id}/move`, { bedId: bed(girls, '1', 'B') }, key())).status,
    ).toBe(404)
    const cross = await b.request<Refusal>(
      'POST',
      `${H}/allotments`,
      { studentId: kids.girl2, bedId: bed(girls, '1', 'B'), charge: charge() },
      key(),
    )
    expect(cross.status).toBe(404)
    expect(await rowsOf(kids.girl2)).toHaveLength(1) // only the vacated stay in the guest house
  })

  it('a building made inactive at the moment of an allotment: never both (one lock order)', async () => {
    const admin = await p.as('admin')
    const fo = await p.as('frontOffice')
    const target = bed(anyone, '1', 'B')
    const [off, allotted] = await Promise.all([
      admin.request<Refusal>('PATCH', `${H}/buildings/${anyone.id}`, { active: false }, key()),
      fo.request<ApiAllotment & Refusal>(
        'POST',
        `${H}/allotments`,
        { studentId: kids.girl2, bedId: target, charge: charge() },
        key(),
      ),
    ])
    expect([off.status, allotted.status]).not.toContain(500)
    // Exactly one went through: the building went inactive (the allotment refused) or the boarder came first (the
    // deactivation refused with bed_occupied).
    expect(off.status === 200 ? allotted.status : off.status).toBe(409)
    expect(off.status === 200 || allotted.status === 201).toBe(true)
    if (off.status === 200) {
      expect(allotted.body.error.code).toBe('bed_not_usable')
      expect(await q('SELECT 1 FROM hostel_allotments WHERE bed_id = $1 AND to_date IS NULL', [target])).toEqual([])
      expect((await admin.request('PATCH', `${H}/buildings/${anyone.id}`, { active: true }, key())).status).toBe(200)
    } else {
      expect(off.body.error.code).toBe('bed_occupied')
      const out = await admin.request(
        'POST',
        `${H}/allotments/${allotted.body.id}/vacate`,
        { reason: 'other', on: today },
        key(),
      )
      expect(out.status).toBe(200)
    }
  })

  it('a room shrunk at the moment of an allotment in it: no deadlock, and no boarder in a retired bed', async () => {
    const admin = await p.as('admin')
    const fo = await p.as('frontOffice')
    const room = anyone.floors[0]!.rooms.find((r) => r.number === '2')!
    const target = bed(anyone, '2', 'B')
    const [shrunk, allotted] = await Promise.all([
      admin.request<Refusal>('PATCH', `${H}/rooms/${room.id}`, { bedCount: 1 }, key()),
      fo.request<ApiAllotment & Refusal>(
        'POST',
        `${H}/allotments`,
        { studentId: kids.girl2, bedId: target, charge: charge() },
        key(),
      ),
    ])
    expect([shrunk.status, allotted.status]).not.toContain(500)
    const open = await q<{ retired: boolean }>(
      `SELECT b.retired_at IS NOT NULL AS retired FROM hostel_allotments a JOIN hostel_beds b ON b.id = a.bed_id
        WHERE a.student_id = $1 AND a.to_date IS NULL`,
      [kids.girl2],
    )
    expect(open.every((r) => !r.retired)).toBe(true)
    if (allotted.status === 201) {
      const out = await admin.request(
        'POST',
        `${H}/allotments/${allotted.body.id}/vacate`,
        { reason: 'other', on: today },
        key(),
      )
      expect(out.status).toBe(200)
    }
  })

  it('refuses everything with module_unavailable while the school has Hostel off', async () => {
    await setHostel(false)
    try {
      const admin = await p.as('admin')
      const r = await admin.request<Refusal>(
        'POST',
        `${H}/allotments`,
        { studentId: kids.girl2, bedId: bed(girls, '1', 'B'), charge: charge() },
        key(),
      )
      expect(r.status).toBe(409)
      expect(r.body.error.code).toBe('module_unavailable')
      expect((await admin.get<Refusal>(`${H}/students/${kids.girl1}/allotments`)).body.error.code).toBe(
        'module_unavailable',
      )
    } finally {
      await setHostel(true)
    }
  })
})
