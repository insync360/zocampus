// Hostel layout (Task 3), end to end against Postgres: the module switch, the admin designing a building (floor, quick
// rooms, room and bed edits, retiring), front office refused the editor, the warden grant (a warden and a teacher
// listed in hostel_wardens see only their buildings; /me tells the app), school B never reaching school A's layout,
// and every write audited.
//
// School A (people harness): N-001 (admin), T-001 (teacher), T-002 (other teacher). A warden gets a staff record of
// their own here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { ApiHostelBuilding, ApiHostelLayout, ApiHostelRoom } from '@shared/hostel'
import { seedSchoolUsers } from '../../db/seed/users'
import { uuidv7 } from '../../lib/uuid'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const H = '/api/v1/hostel'
const warden = { staffId: '', email: 'warden.one@people.example' }
type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

/** Ids made along the way. */
let b1: ApiHostelBuilding
let b2: ApiHostelBuilding

beforeAll(async () => {
  p = await createPeopleHarness()
  const { h } = p
  warden.staffId = uuidv7()
  await h.db.pool.query(
    `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
     VALUES ($1, $2, 'W-001', 'Warden One', 'non_teaching', '2026-06-01')`,
    [warden.staffId, h.a.id],
  )
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: 'Warden One', email: warden.email, roles: ['warden'], staffId: warden.staffId, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
  await setHostel(true)
  await setHostel(true, h.b.id)
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

/** Switches Hostel on or off for a school (as its admin would; the settings may have no modules yet). */
async function setHostel(on: boolean, schoolId = p.h.a.id) {
  await p.h.db.pool.query(
    `UPDATE schools
        SET settings = settings || jsonb_build_object('modules',
                         coalesce(settings -> 'modules', '{}'::jsonb) || jsonb_build_object('hos', $2::boolean))
      WHERE id = $1`,
    [schoolId, on],
  )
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

const key = () => ({ headers: { 'idempotency-key': p.key() } })

async function auditCount(entityType: string, schoolId = p.h.a.id): Promise<number> {
  const { rows } = await p.h.db.pool.query<{ n: string }>(
    'SELECT count(*) AS n FROM audit_log WHERE school_id = $1 AND entity_type = $2',
    [schoolId, entityType],
  )
  return Number(rows[0]!.n)
}

async function layoutAs(browser: Browser): Promise<ApiHostelLayout> {
  const r = await browser.get<ApiHostelLayout>(`${H}/layout`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

const roomOf = (b: ApiHostelBuilding, number: string): ApiHostelRoom =>
  b.floors.flatMap((f) => f.rooms).find((r) => r.number === number)!

describe('hostel layout', () => {
  it('refuses everything with module_unavailable while the school has Hostel off', async () => {
    await setHostel(false)
    try {
      const admin = await p.as('admin')
      const read = await admin.get<Refusal>(`${H}/layout`)
      expect(read.status).toBe(409)
      expect(read.body.error.code).toBe('module_unavailable')
      expect(read.body.error.details).toEqual({ modules: ['hos'] })
      const write = await admin.request<Refusal>('POST', `${H}/buildings`, { name: 'X', gender: 'boys' }, key())
      expect(write.status).toBe(409)
      expect(write.body.error.code).toBe('module_unavailable')
      const me = await admin.get<MeResponse>('/api/v1/me')
      expect(me.body.hostelBuildingIds).toBeUndefined()
    } finally {
      await setHostel(true)
    }
  })

  it('admin builds a building, a floor and a quick floor of 12 rooms of 4 beds: 48 beds', async () => {
    const admin = await p.as('admin')
    const before = await auditCount('hostel_building')
    const created = await admin.request<ApiHostelBuilding>(
      'POST',
      `${H}/buildings`,
      { name: 'Boys Block A', gender: 'boys' },
      key(),
    )
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    b1 = created.body
    expect(b1).toMatchObject({ name: 'Boys Block A', gender: 'boys', active: true, floors: [], wardens: [] })
    expect(await auditCount('hostel_building')).toBe(before + 1)

    const floorAudits = await auditCount('hostel_floor')
    const floor = await admin.request<ApiHostelBuilding>(
      'POST',
      `${H}/buildings/${b1.id}/floors`,
      { name: '1st' },
      key(),
    )
    expect(floor.status, JSON.stringify(floor.body)).toBe(201)
    expect(floor.body.floors.map((f) => f.name)).toEqual(['1st'])
    expect(await auditCount('hostel_floor')).toBe(floorAudits + 1)
    const floorId = floor.body.floors[0]!.id

    const roomAudits = await auditCount('hostel_room')
    const quick = await admin.request<ApiHostelBuilding>(
      'POST',
      `${H}/floors/${floorId}/quick-rooms`,
      { count: 12, bedsPerRoom: 4, startNumber: 101, bedLabels: 'letters' },
      key(),
    )
    expect(quick.status, JSON.stringify(quick.body)).toBe(201)
    b1 = quick.body
    expect(b1.floors[0]!.rooms.map((r) => r.number)).toEqual(Array.from({ length: 12 }, (_, i) => String(101 + i)))
    expect(await auditCount('hostel_room')).toBeGreaterThan(roomAudits)

    const layout = await layoutAs(admin)
    expect(layout.occupancy).toEqual({ beds: 48, filled: 0 })
    const shown = layout.buildings.find((b) => b.id === b1.id)!
    expect(shown.floors[0]!.rooms).toHaveLength(12)
    expect(roomOf(shown, '104').beds.map((b) => [b.label, b.current])).toEqual([
      ['A', null],
      ['B', null],
      ['C', null],
      ['D', null],
    ])

    // The same numbers again: refused, nothing added.
    const again = await admin.request<Refusal>(
      'POST',
      `${H}/floors/${floorId}/quick-rooms`,
      { count: 2, bedsPerRoom: 2, startNumber: 112 },
      key(),
    )
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('room_number_taken')
    expect((await layoutAs(admin)).occupancy.beds).toBe(48)
  })

  it('edits rooms and beds: more beds, fewer beds, a store, out of order, retire; notes clear', async () => {
    const admin = await p.as('admin')
    const r105 = roomOf(b1, '105')
    const grown = await admin.request<ApiHostelBuilding>('PATCH', `${H}/rooms/${r105.id}`, { bedCount: 6 }, key())
    expect(grown.status, JSON.stringify(grown.body)).toBe(200)
    expect(roomOf(grown.body, '105').beds.map((b) => b.label)).toEqual(['A', 'B', 'C', 'D', 'E', 'F'])

    const shrunk = await admin.request<ApiHostelBuilding>('PATCH', `${H}/rooms/${r105.id}`, { bedCount: 3 }, key())
    expect(shrunk.status).toBe(200)
    expect(roomOf(shrunk.body, '105').beds.map((b) => b.label)).toEqual(['A', 'B', 'C'])

    const r106 = roomOf(b1, '106')
    const store = await admin.request<ApiHostelBuilding>(
      'PATCH',
      `${H}/rooms/${r106.id}`,
      { kind: 'store', notes: 'Mattresses' },
      key(),
    )
    expect(store.status).toBe(200)
    expect(roomOf(store.body, '106')).toMatchObject({ kind: 'store', notes: 'Mattresses' })
    const cleared = await admin.request<ApiHostelBuilding>('PATCH', `${H}/rooms/${r106.id}`, { notes: '' }, key())
    expect(roomOf(cleared.body, '106').notes).toBeNull()

    // Renaming a room to a number in use on the floor is refused.
    const clash = await admin.request<Refusal>('PATCH', `${H}/rooms/${r106.id}`, { number: '101' }, key())
    expect(clash.status).toBe(409)
    expect(clash.body.error.code).toBe('room_number_taken')

    const bedAudits = await auditCount('hostel_bed')
    const bed = roomOf(b1, '101').beds[0]!
    const broken = await admin.request<ApiHostelBuilding>(
      'PATCH',
      `${H}/beds/${bed.id}`,
      { status: 'out_of_order' },
      key(),
    )
    expect(broken.status).toBe(200)
    expect(roomOf(broken.body, '101').beds[0]!.status).toBe('out_of_order')
    expect(await auditCount('hostel_bed')).toBe(bedAudits + 1)

    const r112 = roomOf(b1, '112')
    const retired = await admin.request<ApiHostelBuilding>('PATCH', `${H}/rooms/${r112.id}`, { retired: true }, key())
    expect(retired.status).toBe(200)
    expect(retired.body.floors[0]!.rooms.map((r) => r.number)).not.toContain('112')
    // Retired, not deleted: the room and its beds are still there, with retired_at.
    const { rows } = await p.h.db.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM hostel_beds WHERE room_id = $1 AND retired_at IS NOT NULL',
      [r112.id],
    )
    expect(Number(rows[0]!.n)).toBe(4)
    // A retired room is gone for edits.
    expect((await admin.request('PATCH', `${H}/rooms/${r112.id}`, { ac: true }, key())).status).toBe(404)

    // 48 - 1 (105 lost one) - 4 (106 is a store) - 1 (101A out of order) - 4 (112 retired) = 38.
    expect((await layoutAs(admin)).occupancy).toEqual({ beds: 38, filled: 0 })
  })

  it('front office reads the layout but cannot change it', async () => {
    const fo = await p.as('frontOffice')
    expect((await layoutAs(fo)).buildings.map((b) => b.id)).toContain(b1.id)
    const r = await fo.request<Refusal>('POST', `${H}/buildings`, { name: 'Girls Block', gender: 'girls' }, key())
    expect(r.status).toBe(403)
    expect((await fo.request('PATCH', `${H}/rooms/${roomOf(b1, '101').id}`, { ac: true }, key())).status).toBe(403)
  })

  // Boarders inserted directly (Review Focus 3): room 104 has 3 boarders, in beds A, B and D; the admin sets 2 beds.
  it('shrink below occupied: a room cut below its boarders is refused with bed_occupied', async () => {
    const admin = await p.as('admin')
    const r104 = roomOf(b1, '104')
    const { rows: students } = await p.h.db.pool.query<{ id: string; first_name: string; last_name: string | null }>(
      'SELECT id, first_name, last_name FROM students WHERE school_id = $1 ORDER BY admission_no LIMIT 3',
      [p.h.a.id],
    )
    const allotmentIds: string[] = []
    for (const [i, label] of ['A', 'B', 'D'].entries()) {
      const id = uuidv7()
      allotmentIds.push(id)
      await p.h.db.pool.query(
        `INSERT INTO hostel_allotments (id, school_id, student_id, bed_id, from_date, created_at)
         VALUES ($1, $2, $3, $4, '2026-09-01', now())`,
        [id, p.h.a.id, students[i]!.id, r104.beds.find((b) => b.label === label)!.id],
      )
    }
    try {
      const before = await layoutAs(admin)
      expect(before.occupancy.filled).toBe(3)
      const r = await admin.request<Refusal>('PATCH', `${H}/rooms/${r104.id}`, { bedCount: 2 }, key())
      expect(r.status).toBe(409)
      expect(r.body.error.code).toBe('bed_occupied')
      const last = students[2]!
      expect(r.body.error.details).toEqual({
        studentName: [last.first_name, last.last_name].filter(Boolean).join(' '),
        bedLabel: 'D',
      })
      // Nothing changed.
      const after = await layoutAs(admin)
      expect(after).toEqual(before)
      expect(
        roomOf(
          after.buildings.find((b) => b.id === b1.id)!,
          '104',
        ).beds.map((b) => b.label),
      ).toEqual(['A', 'B', 'C', 'D'])
      // Nor can an occupied bed be retired or put out of order.
      const bedD = r104.beds.find((b) => b.label === 'D')!
      expect((await admin.request<Refusal>('PATCH', `${H}/beds/${bedD.id}`, { retired: true }, key())).status).toBe(409)
      const broken = await admin.request<Refusal>('PATCH', `${H}/beds/${bedD.id}`, { status: 'out_of_order' }, key())
      expect(broken.status).toBe(409)
      expect(broken.body.error.code).toBe('bed_occupied')
      // The bed map names each boarder with their class.
      const shown = roomOf(
        after.buildings.find((b) => b.id === b1.id)!,
        '104',
      ).beds.find((b) => b.label === 'D')!
      expect(shown.current).toMatchObject({ allotmentId: allotmentIds[2], studentId: last.id })
      expect(shown.current!.classLabel).toMatch(/^[12]-A$/)
    } finally {
      await p.h.db.pool.query(
        `UPDATE hostel_allotments SET to_date = '2026-09-02', end_reason = 'other' WHERE id = ANY($1::uuid[])`,
        [allotmentIds],
      )
    }
  })

  it('wardens: a warden of b1 sees only b1; a teacher listed for b1 sees b1 and /me says so', async () => {
    const admin = await p.as('admin')
    const second = await admin.request<ApiHostelBuilding>(
      'POST',
      `${H}/buildings`,
      { name: 'Girls Block', gender: 'girls' },
      key(),
    )
    expect(second.status).toBe(201)
    b2 = second.body

    // Before anyone is listed, the warden and the teacher see nothing.
    expect((await (await asWarden()).get(`${H}/layout`)).status).toBe(403)
    expect((await (await p.as('teacher')).get(`${H}/layout`)).status).toBe(403)

    const set = await admin.request<ApiHostelBuilding>(
      'PUT',
      `${H}/buildings/${b1.id}/wardens`,
      { staffIds: [warden.staffId, p.staffIds.teacher] },
      key(),
    )
    expect(set.status, JSON.stringify(set.body)).toBe(200)
    expect(set.body.wardens.map((w) => w.staffId).sort()).toEqual([warden.staffId, p.staffIds.teacher].sort())

    const w = await asWarden()
    expect((await layoutAs(w)).buildings.map((b) => b.id)).toEqual([b1.id])
    // A warden's layout leaves the fees out (Task 9 fix); the admin's names each room's category this year.
    expect('category' in roomOf((await layoutAs(w)).buildings[0]!, '101')).toBe(false)
    const adminRoom = roomOf(
      (await layoutAs(admin)).buildings.find((b) => b.id === b1.id)!,
      '101',
    )
    expect(adminRoom.category).toBeNull()
    expect((await w.request('POST', `${H}/buildings`, { name: 'Mine', gender: 'any' }, key())).status).toBe(403)
    expect((await w.request('PATCH', `${H}/rooms/${roomOf(b1, '101').id}`, { ac: true }, key())).status).toBe(403)
    expect((await w.get<MeResponse>('/api/v1/me')).body.hostelBuildingIds).toEqual([b1.id])

    const t = await p.as('teacher')
    const seen = await layoutAs(t)
    expect(seen.buildings.map((b) => b.id)).toEqual([b1.id])
    expect(seen.occupancy.beds).toBe(38)
    expect((await t.get<MeResponse>('/api/v1/me')).body.hostelBuildingIds).toEqual([b1.id])
    const other = await p.as('otherTeacher')
    expect((await other.get(`${H}/layout`)).status).toBe(403)
    expect((await other.get<MeResponse>('/api/v1/me')).body.hostelBuildingIds).toBeUndefined()

    // Removing the teacher is audited with both lists, and takes the building away.
    const audits = await auditCount('hostel_wardens')
    const removed = await admin.request<ApiHostelBuilding>(
      'PUT',
      `${H}/buildings/${b1.id}/wardens`,
      { staffIds: [warden.staffId] },
      key(),
    )
    expect(removed.status).toBe(200)
    expect(await auditCount('hostel_wardens')).toBe(audits + 1)
    const { rows } = await p.h.db.pool.query<{ before: { staffIds: string[] }; after: { staffIds: string[] } }>(
      `SELECT before, after FROM audit_log WHERE school_id = $1 AND entity_type = 'hostel_wardens'
        ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [p.h.a.id],
    )
    expect(rows[0]!.before.staffIds.sort()).toEqual([warden.staffId, p.staffIds.teacher].sort())
    expect(rows[0]!.after.staffIds).toEqual([warden.staffId])
    expect((await t.get(`${H}/layout`)).status).toBe(403)
    expect((await t.get<MeResponse>('/api/v1/me')).body.hostelBuildingIds).toBeUndefined()
  })

  it('wardens must be active staff of this school', async () => {
    const admin = await p.as('admin')
    const otherSchool = await admin.request<Refusal>(
      'PUT',
      `${H}/buildings/${b2.id}/wardens`,
      { staffIds: [p.staffIds.adminB] },
      key(),
    )
    expect(otherSchool.status).toBe(400)
    const left = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date, status, last_working_day)
       VALUES ($1, $2, 'L-001', 'Gone Person', 'non_teaching', '2026-06-01', 'left', '2026-07-01')`,
      [left, p.h.a.id],
    )
    const gone = await admin.request<Refusal>('PUT', `${H}/buildings/${b2.id}/wardens`, { staffIds: [left] }, key())
    expect(gone.status).toBe(400)
  })

  it('retiring a floor retires its rooms and beds; an inactive building stays in the layout', async () => {
    const admin = await p.as('admin')
    const made = await admin.request<ApiHostelBuilding>('POST', `${H}/buildings/${b2.id}/floors`, { name: 'G' }, key())
    const floorId = made.body.floors[0]!.id
    await admin.request(
      'POST',
      `${H}/floors/${floorId}/quick-rooms`,
      { count: 2, bedsPerRoom: 2, startNumber: 1 },
      key(),
    )
    const retired = await admin.request<ApiHostelBuilding>('PATCH', `${H}/floors/${floorId}`, { retired: true }, key())
    expect(retired.status, JSON.stringify(retired.body)).toBe(200)
    expect(retired.body.floors).toEqual([])
    const { rows } = await p.h.db.pool.query<{ rooms: string; beds: string }>(
      `SELECT (SELECT count(*) FROM hostel_rooms WHERE floor_id = $1 AND retired_at IS NOT NULL) AS rooms,
              (SELECT count(*) FROM hostel_beds b JOIN hostel_rooms r ON r.id = b.room_id
                WHERE r.floor_id = $1 AND b.retired_at IS NOT NULL) AS beds`,
      [floorId],
    )
    expect(rows[0]).toEqual({ rooms: '2', beds: '4' })

    const off = await admin.request<ApiHostelBuilding>('PATCH', `${H}/buildings/${b2.id}`, { active: false }, key())
    expect(off.status).toBe(200)
    expect(off.body.active).toBe(false)
    expect((await layoutAs(admin)).buildings.find((b) => b.id === b2.id)?.active).toBe(false)
  })

  it("school B's admin never reaches school A's layout", async () => {
    const adminB = await p.as('adminB')
    const room = roomOf(b1, '101')
    const before = await p.h.db.pool.query('SELECT * FROM hostel_rooms WHERE id = $1', [room.id])
    expect((await adminB.request('PATCH', `${H}/rooms/${room.id}`, { ac: true }, key())).status).toBe(404)
    expect(
      (await adminB.request('PATCH', `${H}/beds/${room.beds[1]!.id}`, { status: 'out_of_order' }, key())).status,
    ).toBe(404)
    expect((await adminB.request('PATCH', `${H}/buildings/${b1.id}`, { name: 'Taken' }, key())).status).toBe(404)
    expect((await adminB.request('PUT', `${H}/buildings/${b1.id}/wardens`, { staffIds: [] }, key())).status).toBe(404)
    expect(
      (await adminB.request('POST', `${H}/floors/${b1.floors[0]!.id}/rooms`, { number: '999' }, key())).status,
    ).toBe(404)
    expect((await layoutAs(adminB)).buildings.map((b) => b.id)).not.toContain(b1.id)
    const after = await p.h.db.pool.query('SELECT * FROM hostel_rooms WHERE id = $1', [room.id])
    expect(after.rows).toEqual(before.rows)
  })

  it('every kind of layout write left audit rows', async () => {
    for (const type of ['hostel_building', 'hostel_floor', 'hostel_room', 'hostel_bed', 'hostel_wardens']) {
      expect(await auditCount(type), type).toBeGreaterThan(0)
    }
    expect(await auditCount('hostel_building', p.h.b.id)).toBe(0)
  })
})
