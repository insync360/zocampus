// The day-one boarders upload (Hostel, Task 8) end to end: a 3-row sheet with one bad row previews 2 valid; commit
// allots 2 (source 'upload', not charged) with no ledger rows written; generating the school's fee accounts afterwards
// charges the uploaded boarders nothing (and still charges an office allotment); undo removes the batch's stays; and
// refuses once one has moved. Who may upload, and Hostel switched off.
//
// School A (people harness): four students. 1: Boys House bed 1, 2: Boys House bed 2, 3 (a girl): the bad row, 4: an
// office allotment in Open House (the control for the charge).
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiHostelBuilding } from '@shared/hostel'
import type { ApiImportBatch, ApiImportRow } from '@shared/imports'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'
import { csv, ImportClient } from './imports-harness'

let p: PeopleHarness
const H = '/api/v1/hostel'
const HEADER = ['Admission no', 'Building', 'Floor', 'Room', 'Bed']
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const client = async (person: Person) => new ImportClient(p, await p.as(person), 'boarders')
const setHostel = (on: boolean) =>
  p.h.db.pool.query(
    `UPDATE schools SET settings = settings || jsonb_build_object('modules',
       coalesce(settings -> 'modules', '{}'::jsonb) || jsonb_build_object('hos', $2::boolean)) WHERE id = $1`,
    [p.h.a.id, on],
  )

let adm: string[] = []
let ids: string[] = []
let boys: ApiHostelBuilding
let open: ApiHostelBuilding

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

const rooms = (b: ApiHostelBuilding) => b.floors.flatMap((f) => f.rooms)
const bedOf = (b: ApiHostelBuilding, n: number, room = 0) => rooms(b)[room]!.beds[n]!
const row = (i: number, b: ApiHostelBuilding, bedIndex: number, room = 0) => [
  adm[i]!,
  b.name,
  'Ground',
  rooms(b)[room]!.number,
  bedOf(b, bedIndex, room).label,
]
const file = () =>
  csv([
    HEADER,
    row(0, boys, 0), // row 2: fine
    row(1, boys, 1), // row 3: fine
    row(2, boys, 0, 1), // row 4: a girl into the boys' house
  ])

const stays = () =>
  q<{ student_id: string; source: string; charged: boolean; from_date: string; to_date: string | null }>(
    `SELECT student_id, source, charged, from_date::text AS from_date, to_date::text AS to_date
       FROM hostel_allotments ORDER BY student_id`,
  )
const hostelEntries = () =>
  q<{ student_id: string; n: number }>(
    `SELECT a.student_id, count(*)::int AS n FROM ledger_entries l JOIN fee_accounts a ON a.id = l.account_id
      WHERE l.entry_type = 'extra_charge' AND l.hostel_allotment_id IS NOT NULL GROUP BY a.student_id`,
  )

async function generateFees() {
  await withSchool(p.h.appDb, p.h.a.id, async (scope) => {
    const year = (await feeYear(scope))!
    const actor = { userId: null, name: 'Hostel Test' }
    const { rows: classes } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
    for (const c of classes) {
      await writeStructureVersion(scope, {
        yearId: year.id,
        classId: c.id,
        baseVersion: null,
        heads: [{ name: 'Tuition', category: 'tuition', amountPaise: 3_000_000, frequency: 'termly' }],
        instalments: [
          { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
          { seq: 2, name: 'Term 2', dueDate: '2026-09-10' },
        ],
        source: 'edit',
        actor,
      })
    }
    await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
  })
}

beforeAll(async () => {
  p = await createPeopleHarness()
  await setHostel(true)
  const rows = await q<{ id: string; admission_no: string }>(
    `SELECT id, admission_no FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [p.h.a.id],
  )
  expect(rows).toHaveLength(4)
  adm = rows.map((r) => r.admission_no)
  ids = rows.map((r) => r.id)
  for (const [i, g] of ['M', 'M', 'F', 'M'].entries()) {
    await q(`UPDATE students SET gender = $2 WHERE id = $1`, [ids[i], g])
  }
  boys = await building('Boys House', 'boys')
  open = await building('Open House', 'any')
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('day-one boarders: dry run, commit without charging, accounts, undo', { timeout: 60_000 }, () => {
  let batch: ApiImportBatch

  it('reads the file, proposes the columns, and previews 2 valid rows and the bad one', async () => {
    const office = await client('frontOffice')
    batch = await office.upload('Boarders.csv', file())
    expect(batch).toMatchObject({ status: 'mapped', kind: 'boarders' })
    expect(batch.mapping).toMatchObject({ admissionNo: 0, building: 1, floor: 2, room: 3, bed: 4 })
    batch = await office.validate(batch)
    expect(batch).toMatchObject({ status: 'validated', counts: { total: 3, new: 2, existing: 0, errors: 1 } })
    const errors = await office.get<{ items: ApiImportRow[] }>(`/${batch.id}/rows?filter=errors`)
    expect(errors.body.items).toHaveLength(1)
    const codes = errors.body.items[0]!.errors.map((e) => (e as { code?: string }).code).sort()
    expect(codes).toEqual(['gender_mismatch'])
    expect(await stays()).toEqual([])
  })

  it('commits 2 stays: source upload, not charged, from today, no ledger rows; audited', async () => {
    const before = await q(`SELECT count(*)::int AS n FROM ledger_entries`)
    batch = await (await client('frontOffice')).commit(batch)
    expect(batch).toMatchObject({ status: 'committed', created: { boarders: 2 }, undo: { allowed: true } })
    const today = p.h.runtime.clock.todayIST()
    expect(await stays()).toEqual(
      [ids[0], ids[1]].sort().map((student_id) => ({
        student_id,
        source: 'upload',
        charged: false,
        from_date: today,
        to_date: null,
      })),
    )
    expect(await q(`SELECT count(*)::int AS n FROM ledger_entries`)).toEqual(before)
    expect(
      await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'hostel_allotment.upload' AND entity_id = $1`, [
        batch.id,
      ]),
    ).toEqual([{ n: 1 }])
  })

  it('a bed or a student already holding a stay is refused in the preview, not a 500', async () => {
    const office = await client('frontOffice')
    let again = await office.upload('Again.csv', csv([HEADER, row(0, boys, 0), row(3, boys, 1), row(2, open, 0)]))
    again = await office.validate(again)
    expect(again.counts).toMatchObject({ new: 1, errors: 2 })
    const errors = await office.get<{ items: ApiImportRow[] }>(`/${again.id}/rows?filter=errors`)
    const codes = errors.body.items.flatMap((r) => r.errors.map((e) => (e as { code?: string }).code))
    expect(codes.sort()).toEqual(['already_boarder', 'bed_taken', 'bed_taken'])
  })

  it('generating the fee accounts charges the uploaded boarders nothing, and an office allotment still', async () => {
    const office = await p.as('frontOffice')
    const r = await office.request(
      'POST',
      `${H}/allotments`,
      {
        studentId: ids[3],
        bedId: bedOf(open, 0).id,
        charge: { amountPaise: 100_000, dueOn: '2026-10-17', reason: 'Day scholar turned boarder' },
      },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    await generateFees()
    expect(await hostelEntries()).toEqual([{ student_id: ids[3], n: 1 }])
  })

  it('undo removes the batch’s stays and nothing else', async () => {
    const office = await client('frontOffice')
    const undone = await office.write(`/${batch.id}/undo`)
    expect(undone.status, JSON.stringify(undone.body)).toBe(200)
    expect(undone.body.status).toBe('undone')
    expect((await stays()).map((s) => [s.student_id, s.source])).toEqual([[ids[3], 'office']])
  })

  it('the file commits again; an undo is refused once a boarder has moved', async () => {
    const office = await client('frontOffice')
    batch = await office.validate(batch)
    batch = await office.commit(batch)
    expect(batch).toMatchObject({ status: 'committed', created: { boarders: 2 } })
    const current = await q<{ id: string }>(
      `SELECT id FROM hostel_allotments WHERE student_id = $1 AND to_date IS NULL`,
      [ids[0]],
    )
    const moved = await (
      await p.as('admin')
    ).request('POST', `${H}/allotments/${current[0]!.id}/move`, { bedId: bedOf(boys, 1, 1).id }, key())
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    const read = await office.get(`/${batch.id}`)
    expect(read.body.undo).toMatchObject({ allowed: false })
    expect((await office.write(`/${batch.id}/undo`)).status).toBe(409)
    expect((await stays()).filter((s) => s.source === 'upload')).toHaveLength(2)
  })
})

describe('who may upload, and Hostel switched off', { timeout: 30_000 }, () => {
  it('only those who may allot', async () => {
    for (const person of ['accountant', 'teacher'] as const) {
      const r = await (
        await p.as(person)
      ).request(
        'POST',
        '/api/v1/imports/boarders',
        { fileName: 'b.csv', contentType: 'text/csv', sizeBytes: 10 },
        key(),
      )
      expect(r.status, person).toBe(403)
    }
  })

  it('409 module_unavailable while the school has Hostel off', async () => {
    await setHostel(false)
    try {
      const r = await (
        await p.as('admin')
      ).request<{ error: { code: string } }>(
        'POST',
        '/api/v1/imports/boarders',
        { fileName: 'b.csv', contentType: 'text/csv', sizeBytes: 10 },
        key(),
      )
      expect(r.status).toBe(409)
      expect(r.body.error.code).toBe('module_unavailable')
    } finally {
      await setHostel(true)
    }
  })
})
