// The year rollover (Prompt 34; PRD CORE-6), end to end against Postgres. School A (classes 1 and 2, sections 1-A and
// 2-A, two students each, a fee account each with a different balance) is rolled from 2026-27 into 2027-28:
//
//   - the dry run changes nothing (every school table's rows, counted and checksummed before and after);
//   - the pre-flight blockers stop the commit, each for its reason;
//   - the commit does exactly what the dry run said, across students, fees and leave: the dry run equals the commit;
//     the sum of the old year's balances equals the sum of the new year's opening balances, account by account;
//   - a write that lands while the commit waits is seen (the commit refuses the stale plan), never lost;
//   - a second commit does nothing; two commits at once do it once (school B);
//   - the old year rejects writes, in the database and through the API, and is still readable;
//   - permissions, and that school B never sees or moves with school A.
import pg from 'pg'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiStudent, Page } from '@shared/people'
import type { ApiAcademicYears, ApiRolloverCommit, ApiRolloverPlan, ApiRolloverStatus } from '@shared/rollover'
import type { ApiStudentLifecycle } from '@shared/student-lifecycle'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { pgCodeOf } from '../../lib/errors'
import { uuidv7 } from '../../lib/uuid'
import { createPeopleHarness, type PeopleHarness } from './people-harness'
import { TEST_APP_DATABASE_URL } from './test-db'

let p: PeopleHarness
let classOne: string[]
let classTwo: string[]
/** A cheque receipt of the old year, and an online order made before the rollover and paid after it. */
let chequeReceiptId: string
let lateOrder: { order: { id: string }; checkout: { provider: string; url: string } }

const rupees = (n: number) => n * 100
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const year = (label: string) => ({ headers: { 'x-academic-year': label } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

/** Every school table's rows for a school: how many, and a checksum of all of them. */
async function snapshot(schoolId: string, skip: readonly string[] = []) {
  const tables = (
    await q<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = current_schema() AND c.column_name = 'school_id' AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name`,
    )
  ).map((r) => r.table_name)
  const out: Record<string, string> = {}
  for (const table of tables) {
    if (skip.includes(table)) continue
    const [row] = await q<{ n: string; sum: string | null }>(
      `SELECT count(*) AS n, md5(coalesce(string_agg(md5(t::text), '' ORDER BY md5(t::text)), '')) AS sum
         FROM ${table} t WHERE school_id = $1`,
      [schoolId],
    )
    out[table] = `${row!.n}:${row!.sum}`
  }
  return out
}

/** Requests leave their own traces (sessions, idempotency keys, rate limits): not school records. */
const REQUEST_TABLES = ['sessions', 'idempotency_keys', 'rate_limit_counters', 'auth_lockouts']

/** A hostel building with one room of four beds, and each of school A's students in a bed (as the superuser). */
async function boardEveryone() {
  const ids = { building: uuidv7(), floor: uuidv7(), room: uuidv7() }
  await q(
    `INSERT INTO hostel_buildings (id, school_id, name, gender, position, created_at, updated_at)
     VALUES ($1, $2, 'Rollover House', 'any', 1, now(), now())`,
    [ids.building, p.h.a.id],
  )
  await q(`INSERT INTO hostel_floors (id, school_id, building_id, name, position) VALUES ($1, $2, $3, 'Ground', 1)`, [
    ids.floor,
    p.h.a.id,
    ids.building,
  ])
  await q(`INSERT INTO hostel_rooms (id, school_id, floor_id, number, kind) VALUES ($1, $2, $3, '1', 'bedroom')`, [
    ids.room,
    p.h.a.id,
    ids.floor,
  ])
  for (const [i, studentId] of [...classOne, ...classTwo].entries()) {
    const bedId = uuidv7()
    await q(`INSERT INTO hostel_beds (id, school_id, room_id, label, position) VALUES ($1, $2, $3, $4, $5)`, [
      bedId,
      p.h.a.id,
      ids.room,
      String(i + 1),
      i,
    ])
    await q(
      `INSERT INTO hostel_allotments (id, school_id, student_id, bed_id, from_date, created_at)
       VALUES ($1, $2, $3, $4, '2026-06-01', now())`,
      [uuidv7(), p.h.a.id, studentId, bedId],
    )
  }
}

async function status(person: Parameters<PeopleHarness['as']>[0] = 'admin') {
  return (await p.as(person)).get<ApiRolloverStatus>('/api/v1/rollover')
}

async function plan(person: Parameters<PeopleHarness['as']>[0] = 'admin') {
  const r = await (await p.as(person)).get<ApiRolloverPlan>('/api/v1/rollover/plan')
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

async function commit(body: Record<string, unknown>, person: Parameters<PeopleHarness['as']>[0] = 'admin') {
  return (await p.as(person)).request<ApiRolloverCommit>('POST', '/api/v1/rollover/commit', body, key())
}

const balanceOf = async (studentId: string, label: string) =>
  Number(
    (
      await q<{ s: string }>(
        `SELECT coalesce(sum(e.amount_paise), 0) AS s
           FROM fee_accounts a
           JOIN academic_years y ON y.id = a.academic_year_id AND y.label = $2
           LEFT JOIN ledger_entries e ON e.account_id = a.id
          WHERE a.student_id = $1`,
        [studentId, label],
      )
    )[0]!.s,
  )

async function setUpFees(schoolId: string) {
  await withSchool(p.h.appDb, schoolId, async (scope) => {
    const feesYear = (await feeYear(scope))!
    const actor = { userId: null, name: 'Rollover Test' }
    const { rows: classes } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
    for (const c of classes) {
      await writeStructureVersion(scope, {
        yearId: feesYear.id,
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
    await generateAccounts(scope, { year: feesYear, effectiveOn: '2026-06-01', actor })
  })
}

/** A payment made before ZoCampus, straight into the ledger (the fixture's way to give each account a balance). */
async function paid(studentId: string, amount: number) {
  await p.h.db.pool.query(
    `INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description,
                                 payment_mode, created_by_name)
     SELECT gen_random_uuid(), a.school_id, a.id, 'imported_payment', $2, '2026-07-01', 'Paid before ZoCampus', 'cash',
            'Rollover Test'
       FROM fee_accounts a WHERE a.student_id = $1`,
    [studentId, -amount],
  )
}

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; first_name: string; class_name: string }>(
    `SELECT s.id, s.first_name, c.name AS class_name
       FROM students s JOIN enrolments e ON e.student_id = s.id AND e.status = 'active'
       JOIN sections sec ON sec.id = e.section_id JOIN classes c ON c.id = sec.class_id
      WHERE s.school_id = $1 ORDER BY s.admission_no`,
    [p.h.a.id],
  )
  classOne = rows.filter((r) => r.class_name === '1').map((r) => r.id)
  classTwo = rows.filter((r) => r.class_name === '2').map((r) => r.id)
  expect([classOne.length, classTwo.length]).toEqual([2, 2])
  await setUpFees(p.h.a.id)
  await setUpFees(p.h.b.id)
  // Four different balances: owes ₹20,000; owes the whole ₹30,000; settled; and ₹5,000 in credit.
  await paid(classOne[0]!, rupees(10_000))
  await paid(classTwo[0]!, rupees(30_000))
  await paid(classTwo[1]!, rupees(35_000))
  // The harness's parent is also a guardian of the student who will be promoted, and the school takes online payments.
  await p.h.db.pool.query(
    `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation)
     SELECT g.school_id, $2, g.id, 'guardian' FROM guardians g WHERE g.school_id = $1 AND g.phone = $3
     ON CONFLICT DO NOTHING`,
    [p.h.a.id, classOne[0], p.h.phoneA],
  )
  // One person has used some sick leave, so not everyone carries the same forward.
  const admin = await p.as('admin')
  const gateway = await admin.request(
    'PUT',
    '/api/v1/settings/payment-gateway/test',
    { provider: 'simulated', enabled: true },
    key(),
  )
  expect(gateway.status, JSON.stringify(gateway.body)).toBe(200)
  const adjusted = await admin.request(
    'POST',
    '/api/v1/hr/leave/adjustments',
    { staffId: p.staffIds.teacher, typeCode: 'SL', halfDays: -6, reason: 'Sick leave taken before ZoCampus' },
    key(),
  )
  expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(201)
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('before anything is made ready', () => {
  it('the school has one year, nothing to roll into, and no plan', async () => {
    const admin = await p.as('admin')
    const years = await admin.get<ApiAcademicYears>('/api/v1/academic-years')
    expect(years.body).toEqual({
      current: '2026-27',
      years: [expect.objectContaining({ label: '2026-27', state: 'current' })],
    })
    const s = await status()
    expect(s.body).toMatchObject({
      status: 'none',
      fromYear: { label: '2026-27' },
      toYear: { id: null, label: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' },
      opensOn: '2027-04-01',
      prepared: null,
      last: null,
    })
    const r = await admin.get('/api/v1/rollover/plan')
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ error: { details: { reason: 'not_prepared' } } })
  })

  it('only the office reaches the rollover: the principal reads it, nobody else does anything', async () => {
    for (const person of ['teacher', 'accountant', 'counsellor', 'frontOffice'] as const) {
      const who = await p.as(person)
      expect((await who.get('/api/v1/rollover')).status, person).toBe(403)
      expect((await who.get('/api/v1/rollover/plan')).status, person).toBe(403)
      expect((await who.request('POST', '/api/v1/rollover/prepare', {}, key())).status, person).toBe(403)
      expect(
        (
          await who.request(
            'POST',
            '/api/v1/rollover/commit',
            { planHash: 'a'.repeat(64), confirm: '2027-28', acknowledged: [] },
            key(),
          )
        ).status,
        person,
      ).toBe(403)
    }
    const parent = await p.asParent()
    expect((await parent.get('/api/v1/rollover')).status).toBe(403)
    expect((await parent.get('/api/v1/academic-years')).status).toBe(200)
    const principal = await p.as('principal')
    expect((await principal.get('/api/v1/rollover')).status).toBe(200)
    expect((await principal.request('POST', '/api/v1/rollover/prepare', {}, key())).status).toBe(403)
    expect(
      (
        await principal.request(
          'PUT',
          '/api/v1/rollover/decisions',
          { decisions: [{ studentId: classOne[0], action: 'detain' }] },
          key(),
        )
      ).status,
    ).toBe(403)
    expect((await principal.request('POST', '/api/v1/rollover/fee-structures/copy', {}, key())).status).toBe(403)
  })

  it('the current year cannot be moved on from Settings while its students are in class', async () => {
    // A next year that exists but that nobody has been rolled into.
    await p.h.db.pool.query(
      `INSERT INTO academic_years (id, school_id, label, starts_on, ends_on, is_current)
       VALUES (gen_random_uuid(), $1, '2027-28', '2027-04-01', '2028-03-31', false)`,
      [p.h.c.id],
    )
    const attempt = withSchool(p.h.appDb, p.h.c.id, async ({ tx }) => {
      await tx.execute(sql`UPDATE academic_years SET is_current = false WHERE is_current`)
      await tx.execute(sql`UPDATE academic_years SET is_current = true WHERE label = '2027-28'`)
    })
    await expect(attempt).rejects.toSatisfy((e) => pgCodeOf(e) === 'YA003')
    const [current] = await q<{ label: string }>(
      `SELECT label FROM academic_years WHERE school_id = $1 AND is_current`,
      [p.h.c.id],
    )
    expect(current!.label).toBe('2026-27')
  })
})

describe('making the next year ready', () => {
  it('adds the year, its sections and the rollover; a second run adds nothing', async () => {
    const admin = await p.as('admin')
    const first = await admin.request<Record<string, unknown> & { status: ApiRolloverStatus }>(
      'POST',
      '/api/v1/rollover/prepare',
      {},
      key(),
    )
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    // 1-A and 2-A again; 1-A's students move to 2-A, which is already there; class 2 is the last class.
    expect(first.body).toMatchObject({ fromYear: '2026-27', toYear: '2027-28', yearCreated: true, sectionsAdded: 2 })
    expect(first.body.status).toMatchObject({ status: 'draft', prepared: { sections: 2, feeStructures: 0 } })
    const before = await snapshot(p.h.a.id, [...REQUEST_TABLES, 'audit_log'])
    const second = await admin.request<Record<string, unknown>>('POST', '/api/v1/rollover/prepare', {}, key())
    expect(second.body).toMatchObject({ yearCreated: false, sectionsAdded: 0, timetableLessonsAdded: 0 })
    expect(await snapshot(p.h.a.id, [...REQUEST_TABLES, 'audit_log'])).toEqual(before)
    expect(
      await q(`SELECT 1 FROM audit_log WHERE school_id = $1 AND action = 'rollover.prepare'`, [p.h.a.id]),
    ).toHaveLength(1)

    const years = await admin.get<ApiAcademicYears>('/api/v1/academic-years')
    expect(years.body.years.map((y) => [y.label, y.state])).toEqual([
      ['2027-28', 'upcoming'],
      ['2026-27', 'current'],
    ])
    // Class teachers stay with their sections.
    const sections = await q<{ label: string; teacher: string | null }>(
      `SELECT c.name || '-' || s.name AS label, s.class_teacher_id AS teacher
         FROM sections s JOIN classes c ON c.id = s.class_id JOIN academic_years y ON y.id = s.academic_year_id
        WHERE s.school_id = $1 AND y.label = '2027-28' ORDER BY 1`,
      [p.h.a.id],
    )
    expect(sections.map((s) => s.label)).toEqual(['1-A', '2-A'])
    expect(sections.every((s) => s.teacher)).toBe(true)
  })

  it('the year made ready can be looked at and set up; the current year is untouched', async () => {
    const admin = await p.as('admin')
    const next = await admin.get<{ label: string; academicYearId: string }[]>('/api/v1/sections', year('2027-28'))
    expect(next.status).toBe(200)
    const now = await admin.get<{ label: string; academicYearId: string }[]>('/api/v1/sections')
    expect(next.body.map((s) => s.label)).toEqual(['1-A', '2-A'])
    expect(next.body[0]!.academicYearId).not.toBe(now.body[0]!.academicYearId)
    // Nobody is in a class of the new year yet (the list still names the school's students, without a class).
    const ahead = await admin.get<Page<ApiStudent>>('/api/v1/students', year('2027-28'))
    expect(ahead.body.items.map((s) => s.enrolment)).toEqual([null, null, null, null])
    const here = await admin.get<Page<ApiStudent>>('/api/v1/students')
    expect(here.body.items.every((s) => s.enrolment !== null)).toBe(true)
    // A year that hasn't started is the office's to set up: a teacher and a parent neither see it listed nor reach it.
    const teacher = await p.as('teacher')
    expect((await teacher.get<ApiAcademicYears>('/api/v1/academic-years')).body.years.map((y) => y.label)).toEqual([
      '2026-27',
    ])
    expect((await teacher.get('/api/v1/students', year('2027-28'))).status).toBe(403)
    const parent = await p.asParent()
    expect((await parent.get('/api/v1/students', year('2027-28'))).status).toBe(403)
    expect((await (await p.as('principal')).get('/api/v1/sections', year('2027-28'))).status).toBe(200)
    // A year that hasn't started takes its setup, never money: a forgotten year select can't put a receipt there.
    const collectAhead = await (
      await p.as('accountant')
    ).request(
      'POST',
      '/api/v1/fees/counter/collect',
      { studentId: classOne[0], amountPaise: rupees(1_000), mode: 'cash' },
      { headers: { 'idempotency-key': p.key(), 'x-academic-year': '2027-28' } },
    )
    expect(collectAhead.status).toBe(409)
    expect(collectAhead.body).toMatchObject({ error: { details: { reason: 'year_not_started' } } })
    // Nor a withdrawal: a student leaves the year the school is in, never the one being set up.
    const leaveAhead = await admin.request(
      'POST',
      `/api/v1/students/${classOne[0]}/withdraw`,
      { reasonCode: 'other' },
      { headers: { 'idempotency-key': p.key(), 'x-academic-year': '2027-28' } },
    )
    expect(leaveAhead.status).toBe(409)
    expect(leaveAhead.body).toMatchObject({ error: { details: { reason: 'year_not_started' } } })
    // Not one of the school's years: a 404, never a fall-back to the current year.
    expect((await admin.get('/api/v1/students', year('2031-32'))).status).toBe(404)
    expect((await admin.get('/api/v1/students', year('next'))).status).toBe(400)
  })
})

describe('the dry run and the pre-flight checks', () => {
  it('the dry run lists every student and changes nothing', async () => {
    const before = await snapshot(p.h.a.id, REQUEST_TABLES)
    const beforeB = await snapshot(p.h.b.id, REQUEST_TABLES)
    const dry = await plan()
    const again = await plan('principal')
    expect(await snapshot(p.h.a.id, REQUEST_TABLES)).toEqual(before)
    expect(await snapshot(p.h.b.id, REQUEST_TABLES)).toEqual(beforeB)
    expect(again.planHash).toBe(dry.planHash)

    expect(dry).toMatchObject({ fromYear: '2026-27', toYear: '2027-28' })
    expect(dry.totals).toMatchObject({ students: 4, promote: 2, graduate: 2, detain: 0, leave: 0, unplaced: 0 })
    expect(dry.classes).toEqual([
      expect.objectContaining({ className: '1', toClassName: '2', students: 2, promote: 2 }),
      expect.objectContaining({ className: '2', toClassName: null, students: 2, graduate: 2 }),
    ])
    for (const id of classOne) {
      expect(dry.students.find((s) => s.studentId === id)).toMatchObject({
        action: 'promote',
        fromLabel: '1-A',
        toLabel: '2-A',
      })
    }
    for (const id of classTwo) {
      expect(dry.students.find((s) => s.studentId === id)).toMatchObject({
        action: 'graduate',
        toLabel: null,
        rollNo: null,
      })
    }
    // Roll numbers in the new section go by name.
    const arriving = dry.students.filter((s) => s.action === 'promote').sort((a, b) => a.name.localeCompare(b.name))
    expect(arriving.map((s) => s.rollNo)).toEqual([1, 2])
    // What is carried: ₹20,000 + ₹30,000 owed, ₹5,000 credit; the settled account carries nothing.
    expect(dry.totals).toMatchObject({ carriedAccounts: 3, duesPaise: rupees(50_000), creditPaise: rupees(5_000) })
    expect(dry.students.find((s) => s.studentId === classOne[0])!.carryPaise).toBe(rupees(20_000))
    expect(dry.students.find((s) => s.studentId === classTwo[1])!.carryPaise).toBe(-rupees(5_000))
    // Leave: SL carries up to 30 days, EL up to 45; nobody has taken EL (15 days each), one person 3 days of SL.
    expect(dry.leave).toEqual({
      staff: 4,
      types: [
        { typeCode: 'EL', staff: 4, halfDays: 120 },
        { typeCode: 'SL', staff: 4, halfDays: 74 },
      ],
    })
  })

  it('blocks the commit while the year is not over and the new year has no fee structures', async () => {
    const dry = await plan()
    expect(dry.preflight.blockers.map((b) => b.code).sort()).toEqual(['no_fee_structure', 'too_early'])
    expect(dry.preflight.blockers.find((b) => b.code === 'no_fee_structure')).toMatchObject({
      count: 1,
      items: ['Class 2'],
    })
    const r = await commit({ planHash: dry.planHash, confirm: '2027-28', acknowledged: [] })
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ error: { code: 'rollover_blocked' } })
    expect((await status()).body.status).toBe('draft')
  })

  it('this year’s fee structures are copied for the classes that have none, a year on', async () => {
    const admin = await p.as('admin')
    const r = await admin.request<{ copied: string[] }>('POST', '/api/v1/rollover/fee-structures/copy', {}, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.copied).toEqual(['1', '2'])
    const again = await admin.request<{ copied: string[] }>('POST', '/api/v1/rollover/fee-structures/copy', {}, key())
    expect(again.body.copied).toEqual([])
    const dues = await q<{ due_date: string; source: string; copied_from: string }>(
      `SELECT i.due_date::text, f.source, f.copied_from
         FROM instalments i JOIN fee_structures f ON f.id = i.structure_id
         JOIN academic_years y ON y.id = f.academic_year_id
        WHERE f.school_id = $1 AND y.label = '2027-28' ORDER BY f.class_id, i.seq LIMIT 3`,
      [p.h.a.id],
    )
    expect(dues.map((d) => d.due_date)).toEqual(['2027-06-10', '2027-09-10', '2028-01-10'])
    expect(dues[0]).toMatchObject({ source: 'copy_previous_year', copied_from: '2026-27' })
    const dry = await plan()
    expect(dry.preflight.blockers.map((b) => b.code)).toEqual(['too_early'])
    expect(dry.fees.classes).toEqual([
      // Both promoted students, and the graduate whose credit is carried.
      { className: '2', accounts: 3, hasStructure: true, annualPaise: rupees(30_000) },
    ])
  })

  it('unfinished work is a warning the committer has to tick', async () => {
    p.h.runtime.clock.set('2027-04-01T04:30:00.000Z')
    p.signInAgain() // six months on, every session has run out
    // A staff member's leave request for the last day of the year, still waiting.
    const teacher = await p.as('teacher')
    const asked = await teacher.request(
      'POST',
      '/api/v1/hr/leave/requests',
      { typeCode: 'CL', from: '2027-03-31', to: '2027-03-31', reason: 'Family function' },
      key(),
    )
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    const dry = await plan()
    expect(dry.preflight.blockers).toEqual([])
    expect(dry.preflight.warnings.map((w) => w.code)).toEqual(['leave_pending'])
    const r = await commit({ planHash: dry.planHash, confirm: '2027-28', acknowledged: [] })
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({
      error: { code: 'rollover_blocked', details: { unacknowledged: ['leave_pending'] } },
    })
  })
})

describe('the exceptions', () => {
  it('one student is detained and one leaves; the plan and its hash follow', async () => {
    const admin = await p.as('admin')
    const before = await plan()
    const r = await admin.request<{ changed: number }>(
      'PUT',
      '/api/v1/rollover/decisions',
      {
        decisions: [
          { studentId: classOne[1], action: 'detain', note: 'Attendance below the minimum' },
          { studentId: classTwo[0], action: 'leave' },
        ],
      },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.changed).toBe(2)
    const dry = await plan()
    expect(dry.planHash).not.toBe(before.planHash)
    expect(dry.totals).toMatchObject({ promote: 1, detain: 1, graduate: 1, leave: 1 })
    expect(dry.students.find((s) => s.studentId === classOne[1])).toMatchObject({
      action: 'detain',
      toLabel: '1-A',
      exception: true,
      rollNo: 1,
    })
    expect(dry.students.find((s) => s.studentId === classTwo[0])).toMatchObject({ action: 'leave', toLabel: null })
    expect(dry.fees.classes.map((c) => [c.className, c.accounts])).toEqual([
      ['1', 1],
      ['2', 2], // the promoted student, and the graduate with credit to hand back
    ])
    // Back on the usual path, and detained again: saving the same decision twice changes nothing.
    const undo = await admin.request<{ changed: number }>(
      'PUT',
      '/api/v1/rollover/decisions',
      { decisions: [{ studentId: classOne[1], action: 'promote' }] },
      key(),
    )
    expect(undo.body.changed).toBe(1)
    const redo = { decisions: [{ studentId: classOne[1], action: 'detain', note: 'Attendance below the minimum' }] }
    expect(
      (await admin.request<{ changed: number }>('PUT', '/api/v1/rollover/decisions', redo, key())).body.changed,
    ).toBe(1)
    expect(
      (await admin.request<{ changed: number }>('PUT', '/api/v1/rollover/decisions', redo, key())).body.changed,
    ).toBe(0)
    expect((await plan()).planHash).toBe(dry.planHash)
  })

  it('refuses a student of another school, a section of this year, and someone with no class', async () => {
    const admin = await p.as('admin')
    const [{ id: studentB }] = await q<{ id: string }>(`SELECT id FROM students WHERE school_id = $1 LIMIT 1`, [
      p.h.b.id,
    ])
    const put = (decisions: unknown[]) => admin.request('PUT', '/api/v1/rollover/decisions', { decisions }, key())
    expect((await put([{ studentId: studentB, action: 'detain' }])).status).toBe(400)
    expect((await put([{ studentId: classOne[0], action: 'promote', toSectionId: p.sections.own }])).status).toBe(400)
    expect(
      (
        await put([
          { studentId: classOne[0], action: 'detain' },
          { studentId: classOne[0], action: 'leave' },
        ])
      ).status,
    ).toBe(400)
  })
})

describe('the commit', () => {
  let reviewed: ApiRolloverPlan
  let oldYear: Record<string, string>
  let schoolB: Record<string, string>

  /** The old year's records that the commit must leave exactly as they are. */
  async function oldYearRecords() {
    const one = async (text: string) =>
      (
        await q<{ sum: string }>(
          `SELECT md5(coalesce(string_agg(md5(t::text), '' ORDER BY md5(t::text)), '')) AS sum FROM (${text}) t`,
          [p.h.a.id],
        )
      )[0]!.sum
    const old = `(SELECT id FROM academic_years WHERE school_id = $1 AND label = '2026-27')`
    return {
      ledger: await one(
        `SELECT e.* FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id WHERE a.school_id = $1 AND a.academic_year_id = ${old}`,
      ),
      accounts: await one(`SELECT * FROM fee_accounts WHERE school_id = $1 AND academic_year_id = ${old}`),
      structures: await one(`SELECT * FROM fee_structures WHERE school_id = $1 AND academic_year_id = ${old}`),
      sections: await one(`SELECT * FROM sections WHERE school_id = $1 AND academic_year_id = ${old}`),
      leave: await one(`SELECT * FROM leave_balance_entries WHERE school_id = $1 AND academic_year_id = ${old}`),
      // An enrolment is closed, never rewritten: everything but its status, last day and updated_at.
      enrolments: await one(
        `SELECT id, student_id, section_id, roll_no, starts_on, created_at FROM enrolments WHERE school_id = $1 AND academic_year_id = ${old}`,
      ),
      notes: await one(`SELECT * FROM student_notes WHERE school_id = $1`),
    }
  }

  it('refuses a plan that is not the one reviewed, a wrong confirmation, and a stale plan after a late payment', async () => {
    reviewed = await plan()
    oldYear = await oldYearRecords()
    schoolB = await snapshot(p.h.b.id, REQUEST_TABLES)
    const ack = reviewed.preflight.warnings.map((w) => w.code)
    expect((await commit({ planHash: 'f'.repeat(64), confirm: '2027-28', acknowledged: ack })).body).toMatchObject({
      error: { code: 'plan_changed' },
    })
    expect((await commit({ planHash: reviewed.planHash, confirm: '2026-27', acknowledged: ack })).status).toBe(400)

    // Another leave request arrives after the review: the warning that was ticked was for one request, not two.
    const other = await p.as('otherTeacher')
    const asked = await other.request(
      'POST',
      '/api/v1/hr/leave/requests',
      { typeCode: 'CL', from: '2027-03-30', to: '2027-03-30', reason: 'Bank work' },
      key(),
    )
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    expect((await commit({ planHash: reviewed.planHash, confirm: '2027-28', acknowledged: ack })).body).toMatchObject({
      error: { code: 'plan_changed' },
    })
    reviewed = await plan()
    expect(reviewed.preflight.warnings.find((w) => w.code === 'leave_pending')!.count).toBe(2)

    // The accountant raises next year's Class 2 fee after the plan was reviewed: the commit would bill amounts nobody
    // saw, so it refuses.
    await withSchool(p.h.appDb, p.h.a.id, async (scope) => {
      const { rows } = await scope.tx.execute<{ year_id: string; class_id: string }>(sql`
        SELECT y.id AS year_id, c.id AS class_id FROM academic_years y, classes c WHERE y.label = '2027-28' AND c.name = '2'`)
      await writeStructureVersion(scope, {
        yearId: rows[0]!.year_id,
        classId: rows[0]!.class_id,
        baseVersion: 1,
        heads: [{ name: 'Tuition', category: 'tuition', amountPaise: rupees(33_000), frequency: 'termly' }],
        source: 'edit',
        actor: { userId: null, name: 'Rollover Test' },
      })
    })
    expect((await commit({ planHash: reviewed.planHash, confirm: '2027-28', acknowledged: ack })).body).toMatchObject({
      error: { code: 'plan_changed' },
    })
    reviewed = await plan()
    expect(reviewed.fees.classes.find((c) => c.className === '2')!.annualPaise).toBe(rupees(33_000))

    // A cheque taken on the old year's account (it will bounce after the rollover), and the day closed.
    const accountant = await p.as('accountant')
    const cheque = await accountant.request<{ id: string }>(
      'POST',
      '/api/v1/fees/counter/collect',
      {
        studentId: classOne[1],
        amountPaise: rupees(10_000),
        mode: 'cheque',
        reference: '004512',
        bank: 'State Bank of India',
      },
      key(),
    )
    expect(cheque.status, JSON.stringify(cheque.body)).toBe(201)
    chequeReceiptId = cheque.body.id
    expect((await plan()).preflight.blockers.map((b) => b.code)).toEqual(['counter_open'])
    expect((await accountant.request('POST', '/api/v1/fees/day-end/close', {}, key())).status).toBe(200)
    reviewed = await plan()
    expect(reviewed.preflight.blockers).toEqual([])

    // A payment that is being written while the commit starts: its transaction holds the old year's row (the archive
    // guard's lock), so the commit waits for it, then sees it and refuses the plan that didn't have it.
    const client = new pg.Client({
      connectionString: TEST_APP_DATABASE_URL,
      options: `-c search_path=${p.h.db.schema}`,
    })
    await client.connect()
    try {
      await client.query('BEGIN')
      await client.query(`SELECT set_config('app.school_id', $1, true)`, [p.h.a.id])
      await client.query(
        `INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description,
                                     payment_mode, created_by_name)
         SELECT gen_random_uuid(), a.school_id, a.id, 'imported_payment', $2, '2027-03-31', 'Paid at the last minute',
                'cash', 'Rollover Test'
           FROM fee_accounts a JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2026-27'
          WHERE a.student_id = $1`,
        [classOne[0], -rupees(4_000)],
      )
      const racing = commit({ planHash: reviewed.planHash, confirm: '2027-28', acknowledged: ack })
      // The commit is now waiting on the year's row.
      await expect
        .poll(
          async () =>
            (
              await q<{ n: string }>(
                `SELECT count(*) AS n FROM pg_stat_activity
                  WHERE wait_event_type = 'Lock' AND query ILIKE '%academic_years%' AND query ILIKE '%FOR UPDATE%'`,
              )
            )[0]!.n,
          { timeout: 20_000, interval: 50 },
        )
        .toBe('1')
      await client.query('COMMIT')
      const r = await racing
      expect(r.status).toBe(409)
      expect(r.body).toMatchObject({ error: { code: 'plan_changed' } })
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      await client.end()
    }
    expect((await status()).body.status).toBe('draft')
    // Nothing was written by the refused commits.
    expect(
      await q(
        `SELECT 1 FROM enrolments e JOIN academic_years y ON y.id = e.academic_year_id WHERE e.school_id = $1 AND y.label = '2027-28'`,
        [p.h.a.id],
      ),
    ).toEqual([])
    // A parent starts paying online: the commit waits for the payment to settle or the order's half hour to pass.
    const parent = await p.asParent()
    const order = await parent.request<{ order: { id: string }; checkout: { provider: string; url: string } }>(
      'POST',
      '/api/v1/fees/online/orders',
      { studentId: classOne[0], amountPaise: rupees(5_000) },
      key(),
    )
    expect(order.status, JSON.stringify(order.body)).toBe(201)
    lateOrder = order.body
    expect((await plan()).preflight.blockers.map((b) => b.code)).toEqual(['online_payments_open'])
    p.h.runtime.clock.advance(31 * 60_000)
    reviewed = await plan()
    expect(reviewed.preflight.blockers).toEqual([])
    oldYear = await oldYearRecords()
    expect(reviewed.students.find((s) => s.studentId === classOne[0])!.carryPaise).toBe(rupees(16_000))
    expect(reviewed.students.find((s) => s.studentId === classOne[1])!.carryPaise).toBe(rupees(20_000))
  })

  it('commits the reviewed plan: the year turns, and the answer says what was done', async () => {
    // Every student boards (Hostel, Task 5): the leaver and the graduate lose their beds below.
    await boardEveryone()
    const before = await snapshot(p.h.a.id, REQUEST_TABLES)
    const r = await commit({ planHash: reviewed.planHash, confirm: '2027-28', acknowledged: ['leave_pending'] })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({
      committed: true,
      fromYear: '2026-27',
      toYear: '2027-28',
      summary: {
        students: 4,
        promoted: 1,
        detained: 1,
        graduated: 1,
        left: 1,
        placed: 0,
        feeAccounts: 3,
        carriedAccounts: 3,
        duesPaise: rupees(36_000),
        creditPaise: rupees(5_000),
        leaveEntries: 8,
        leaveHalfDays: 194,
      },
    })
    expect(await snapshot(p.h.a.id, REQUEST_TABLES)).not.toEqual(before)
    const years = await q<{ label: string; is_current: boolean; archived: boolean }>(
      `SELECT label, is_current, archived_at IS NOT NULL AS archived FROM academic_years WHERE school_id = $1 ORDER BY label`,
      [p.h.a.id],
    )
    expect(years).toEqual([
      { label: '2026-27', is_current: false, archived: true },
      { label: '2027-28', is_current: true, archived: false },
    ])
    const s = await status()
    expect(s.body).toMatchObject({
      fromYear: { label: '2027-28' },
      toYear: { label: '2028-29', id: null },
      status: 'none',
      last: { fromYear: '2026-27', toYear: '2027-28', summary: { promoted: 1 } },
    })
    const audit = await q<{ before: Record<string, unknown>; after: Record<string, unknown> }>(
      `SELECT before, after FROM audit_log WHERE school_id = $1 AND action = 'rollover.commit'`,
      [p.h.a.id],
    )
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      before: { currentYear: '2026-27' },
      after: {
        currentYear: '2027-28',
        promoted: 1,
        detained: 1,
        graduated: 1,
        left: 1,
        carriedOwed: '₹36,000',
        carriedCredit: '₹5,000',
      },
    })
  })

  it('the dry run equals the commit: every student is where the plan said', async () => {
    for (const planned of reviewed.students) {
      const [student] = await q<{ status: string }>(`SELECT status FROM students WHERE id = $1`, [planned.studentId])
      const places = await q<{
        year: string
        label: string
        status: string
        roll_no: number | null
        starts_on: string
        ends_on: string | null
      }>(
        `SELECT y.label AS year, c.name || '-' || s.name AS label, e.status, e.roll_no, e.starts_on::text, e.ends_on::text
           FROM enrolments e JOIN academic_years y ON y.id = e.academic_year_id
           JOIN sections s ON s.id = e.section_id JOIN classes c ON c.id = s.class_id
          WHERE e.student_id = $1 ORDER BY y.label`,
        [planned.studentId],
      )
      // The old place is closed on the year's last day, as completed.
      expect(places[0]).toMatchObject({
        year: '2026-27',
        label: planned.fromLabel,
        status: 'completed',
        ends_on: '2027-04-01',
      })
      if (planned.action === 'promote' || planned.action === 'detain') {
        expect(student!.status).toBe('active')
        expect(places[1]).toEqual({
          year: '2027-28',
          label: planned.toLabel,
          status: 'active',
          roll_no: planned.rollNo,
          starts_on: '2027-04-01',
          ends_on: null,
        })
      } else {
        expect(student!.status).toBe(planned.action === 'leave' ? 'withdrawn' : 'graduated')
        expect(places).toHaveLength(1)
      }
    }
    const kinds = Object.fromEntries(
      await Promise.all(
        reviewed.students.map(async (s) => [
          s.action,
          (await (await p.as('admin')).get<ApiStudentLifecycle>(`/api/v1/students/${s.studentId}/lifecycle`)).body
            .events[0],
        ]),
      ),
    )
    expect(kinds.promote).toMatchObject({
      kind: 'promoted',
      fromSection: '1-A',
      toSection: '2-A',
      byRollover: true,
      effectiveOn: '2027-04-01',
    })
    expect(kinds.detain).toMatchObject({ kind: 'detained', fromSection: '1-A', toSection: '1-A', byRollover: true })
    expect(kinds.graduate).toMatchObject({ kind: 'graduated', toStatus: 'graduated', effectiveOn: '2027-03-31' })
    expect(kinds.leave).toMatchObject({ kind: 'withdrawn', reasonCode: 'year_end', toStatus: 'withdrawn' })
  })

  it('a boarder who leaves or graduates loses their bed on the year’s last day; the others keep theirs', async () => {
    const stays = await q<{
      student_id: string
      from_date: string
      to_date: string | null
      end_reason: string | null
      source: string
    }>(
      `SELECT student_id, from_date::text AS from_date, to_date::text AS to_date, end_reason, source
         FROM hostel_allotments WHERE school_id = $1 ORDER BY created_at, id`,
      [p.h.a.id],
    )
    // Four stays, and a new one for each boarder who stays on (Task 7: each year's stay is its own allotment).
    expect(stays).toHaveLength(6)
    for (const planned of reviewed.students) {
      const mine = stays.filter((s) => s.student_id === planned.studentId).map(({ student_id: _, ...s }) => s)
      const leaving = planned.action === 'leave' || planned.action === 'graduate'
      expect(mine, planned.action).toEqual(
        leaving
          ? [{ from_date: '2026-06-01', to_date: '2027-03-31', end_reason: 'left_school', source: 'office' }]
          : [
              { from_date: '2026-06-01', to_date: '2027-04-01', end_reason: 'year_end', source: 'office' },
              { from_date: '2027-04-01', to_date: null, end_reason: null, source: 'rollover' },
            ],
      )
    }
    const audits = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = 'hostel_allotment.vacate'`,
      [p.h.a.id],
    )
    expect(audits[0]!.n).toBe(2)
  })

  it('every balance is carried exactly: old balances equal new opening balances, account by account and in sum', async () => {
    const carried = await q<{
      student_id: string
      amount: string
      old_balance: string
      opening: string
      entry_type: string
    }>(
      `SELECT c.student_id, c.amount_paise AS amount,
              (SELECT sum(amount_paise) FROM ledger_entries WHERE account_id = c.from_account_id) AS old_balance,
              l.amount_paise AS opening, l.entry_type
         FROM rollover_fee_carries c JOIN ledger_entries l ON l.id = c.ledger_entry_id AND l.account_id = c.to_account_id
        WHERE c.school_id = $1`,
      [p.h.a.id],
    )
    expect(carried).toHaveLength(3)
    for (const c of carried) {
      expect(c.entry_type).toBe('opening_balance')
      expect(Number(c.opening)).toBe(Number(c.old_balance))
      expect(Number(c.amount)).toBe(Number(c.old_balance))
    }
    const [sums] = await q<{ old_sum: string; openings: string }>(
      `SELECT (SELECT sum(e.amount_paise) FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id
                 JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2026-27' WHERE a.school_id = $1) AS old_sum,
              (SELECT sum(e.amount_paise) FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id
                 JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2027-28'
                WHERE a.school_id = $1 AND e.entry_type = 'opening_balance') AS openings`,
      [p.h.a.id],
    )
    expect(Number(sums!.openings)).toBe(Number(sums!.old_sum))
    expect(Number(sums!.openings)).toBe(rupees(36_000) - rupees(5_000))

    // The promoted student: last year's ₹16,000 brought forward, then this year's ₹33,000 (Class 2's new fee).
    expect(await balanceOf(classOne[0]!, '2026-27')).toBe(rupees(16_000))
    expect(await balanceOf(classOne[0]!, '2027-28')).toBe(rupees(49_000))
    const accountant = await p.as('accountant')
    const account = await accountant.get<{
      openingBalancePaise: number
      balancePaise: number
      annualFeePaise: number
      year: { label: string }
    }>(`/api/v1/fees/accounts/${classOne[0]}`)
    expect(account.body).toMatchObject({
      year: { label: '2027-28' },
      openingBalancePaise: rupees(16_000),
      annualFeePaise: rupees(33_000),
      balancePaise: rupees(49_000),
    })
    // The leaver settled last year: no account in the new year. The graduate's ₹5,000 credit has one, with nothing else on it.
    expect(
      await q(
        `SELECT 1 FROM fee_accounts a JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2027-28' WHERE a.student_id = $1`,
        [classTwo[0]],
      ),
    ).toEqual([])
    expect(await balanceOf(classTwo[1]!, '2027-28')).toBe(-rupees(5_000))
    const credit = await accountant.get<{ balancePaise: number; annualFeePaise: number }>(
      `/api/v1/fees/accounts/${classTwo[1]}`,
    )
    expect(credit.body).toMatchObject({ annualFeePaise: 0 })
  })

  it('leave is carried into the new year by each type’s cap, once', async () => {
    const entries = await q<{ code: string; half_days: number; staff_id: string }>(
      `SELECT t.code, e.half_days, e.staff_id FROM leave_balance_entries e JOIN leave_types t ON t.id = e.leave_type_id
         JOIN academic_years y ON y.id = e.academic_year_id AND y.label = '2027-28'
        WHERE e.school_id = $1 AND e.kind = 'carry_forward' ORDER BY t.code, e.half_days`,
      [p.h.a.id],
    )
    expect(entries.map((e) => `${e.code}:${e.half_days}`)).toEqual([
      'EL:30',
      'EL:30',
      'EL:30',
      'EL:30',
      'SL:14',
      'SL:20',
      'SL:20',
      'SL:20',
    ])
    expect(entries.find((e) => e.code === 'SL' && e.half_days === 14)!.staff_id).toBe(p.staffIds.teacher)
  })

  it('the old year’s records are exactly as they were, and school B has not moved', async () => {
    expect(await oldYearRecords()).toEqual(oldYear)
    expect(await snapshot(p.h.b.id, REQUEST_TABLES)).toEqual(schoolB)
    expect((await (await p.as('adminB')).get<ApiRolloverStatus>('/api/v1/rollover')).body).toMatchObject({
      status: 'none',
      fromYear: { label: '2026-27' },
      last: null,
    })
  })

  it('a second commit does nothing', async () => {
    const before = await snapshot(p.h.a.id, REQUEST_TABLES)
    const again = await commit({ planHash: reviewed.planHash, confirm: '2027-28', acknowledged: ['leave_pending'] })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(again.body).toMatchObject({
      committed: false,
      fromYear: '2026-27',
      toYear: '2027-28',
      summary: { promoted: 1, carriedAccounts: 3 },
    })
    expect(await snapshot(p.h.a.id, REQUEST_TABLES)).toEqual(before)
    expect(
      await q(`SELECT 1 FROM audit_log WHERE school_id = $1 AND action = 'rollover.commit'`, [p.h.a.id]),
    ).toHaveLength(1)
  })
})

describe('the archived year', () => {
  const asSchoolA = <T>(fn: Parameters<typeof withSchool<T>>[2]) => withSchool(p.h.appDb, p.h.a.id, fn)
  const archived = (e: unknown) => pgCodeOf(e) === 'YA001'

  it('rejects writes in the database, whoever asks', async () => {
    const old = `(SELECT id FROM academic_years WHERE label = '2026-27')`
    const statements = [
      sql.raw(`UPDATE enrolments SET roll_no = 9 WHERE academic_year_id = ${old}`),
      sql.raw(`UPDATE sections SET room = 'Moved' WHERE academic_year_id = ${old}`),
      sql.raw(`DELETE FROM sections WHERE academic_year_id = ${old}`),
      sql.raw(`INSERT INTO sections (id, school_id, academic_year_id, class_id, name)
               SELECT gen_random_uuid(), school_id, id, (SELECT id FROM classes LIMIT 1), 'Z' FROM academic_years WHERE label = '2026-27'`),
      sql.raw(`INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description, payment_mode, created_by_name)
               SELECT gen_random_uuid(), a.school_id, a.id, 'imported_payment', -100, '2027-04-02', 'Late', 'cash', 'Test'
                 FROM fee_accounts a WHERE a.academic_year_id = ${old} LIMIT 1`),
      sql.raw(`INSERT INTO leave_balance_entries (id, school_id, staff_id, leave_type_id, academic_year_id, kind, half_days, reason, created_by_name, created_at)
               SELECT gen_random_uuid(), e.school_id, e.staff_id, e.leave_type_id, e.academic_year_id, 'adjustment', 2, 'Late', 'Test', now()
                 FROM leave_balance_entries e WHERE e.academic_year_id = ${old} LIMIT 1`),
      sql.raw(`UPDATE academic_years SET is_current = true WHERE label = '2026-27'`),
      sql.raw(`UPDATE academic_years SET archived_at = NULL WHERE label = '2026-27'`),
      sql.raw(`DELETE FROM academic_years WHERE label = '2026-27'`),
    ]
    for (const statement of statements) {
      await expect(asSchoolA(({ tx }) => tx.execute(statement))).rejects.toSatisfy(archived)
    }
    // The owner of the tables is refused too, and so is the purge outside a demo, training or draft school.
    await expect(
      p.h.db.pool.query(
        `UPDATE sections SET room = 'Moved' WHERE school_id = $1 AND academic_year_id = (SELECT id FROM academic_years WHERE school_id = $1 AND label = '2026-27')`,
        [p.h.a.id],
      ),
    ).rejects.toMatchObject({ code: 'YA001' })
    const purge = asSchoolA(async ({ tx, schoolId }) => {
      await tx.execute(sql`SELECT set_config('app.year_purge', ${schoolId}, true)`)
      await tx.execute(sql.raw(`UPDATE sections SET room = 'Moved' WHERE academic_year_id = ${old}`))
    })
    await expect(purge).rejects.toSatisfy(archived)
    // A committed rollover and its records are permanent.
    const code = (wanted: string) => (e: unknown) => pgCodeOf(e) === wanted
    await expect(asSchoolA(({ tx }) => tx.execute(sql`UPDATE rollover_runs SET status = 'draft'`))).rejects.toSatisfy(
      code('YA002'),
    )
    await expect(asSchoolA(({ tx }) => tx.execute(sql`DELETE FROM rollover_runs`))).rejects.toSatisfy(code('YA002'))
    await expect(asSchoolA(({ tx }) => tx.execute(sql`DELETE FROM rollover_fee_carries`))).rejects.toSatisfy(
      code('23001'),
    )
    await expect(asSchoolA(({ tx }) => tx.execute(sql`DELETE FROM rollover_decisions`))).rejects.toSatisfy(
      code('YA002'),
    )
  })

  it('is readable through the API as it ended, and read-only', async () => {
    const admin = await p.as('admin')
    const years = await admin.get<ApiAcademicYears>('/api/v1/academic-years')
    expect(years.body).toMatchObject({ current: '2027-28' })
    expect(years.body.years.map((y) => [y.label, y.state])).toEqual([
      ['2027-28', 'current'],
      ['2026-27', 'archived'],
    ])
    // Another year is the office's to look at: a teacher asking for the year she had another class in is refused
    // (her scope is her classes of now), and is shown only the current year.
    const teacher = await p.as('teacher')
    expect((await teacher.get('/api/v1/students', year('2026-27'))).status).toBe(403)
    expect((await teacher.get<ApiAcademicYears>('/api/v1/academic-years')).body.years.map((y) => y.label)).toEqual([
      '2027-28',
    ])
    expect((await (await p.asParent()).get('/api/v1/students', year('2026-27'))).status).toBe(403)
    // The class lists as the year ended: all four students in their old sections, whatever became of them since.
    const then = await admin.get<Page<ApiStudent>>('/api/v1/students?sort=class', year('2026-27'))
    expect(then.status).toBe(200)
    expect(then.body.total).toBe(4)
    expect(then.body.items.map((s) => s.enrolment?.section.label).sort()).toEqual(['1-A', '1-A', '2-A', '2-A'])
    const now = await admin.get<Page<ApiStudent>>('/api/v1/students?sort=class')
    expect(now.body.total).toBe(2)
    expect(now.body.items.map((s) => s.enrolment?.section.label).sort()).toEqual(['1-A', '2-A'])
    // Last year's fee account and ledger, as they stood.
    const accountant = await p.as('accountant')
    const old = await accountant.get<{ year: { label: string }; balancePaise: number; ledger: unknown[] }>(
      `/api/v1/fees/accounts/${classOne[0]}`,
      year('2026-27'),
    )
    expect(old.body).toMatchObject({ year: { label: '2026-27' }, balancePaise: rupees(16_000) })
    // Read-only: a write while looking at the archived year is refused before it runs.
    const write = await admin.request(
      'PUT',
      `/api/v1/students/${classOne[0]}/enrolment`,
      { sectionId: p.sections.other },
      { headers: { 'idempotency-key': p.key(), 'x-academic-year': '2026-27' } },
    )
    expect(write.status).toBe(409)
    expect(write.body).toMatchObject({ error: { code: 'year_archived' } })
    const collect = await accountant.request(
      'POST',
      '/api/v1/fees/counter/collect',
      { studentId: classOne[0], amountPaise: rupees(1_000), mode: 'cash' },
      { headers: { 'idempotency-key': p.key(), 'x-academic-year': '2026-27' } },
    )
    expect(collect.status).toBe(409)
    // Signing out still works while looking at it (a session is not a record of the year).
    expect((await admin.get('/api/v1/me', year('2026-27'))).status).toBe(200)
  })

  it('the school goes on in the new year: fees are collected against the balance brought forward', async () => {
    // The next morning (the rollover's day was closed at the counter before the commit).
    p.h.runtime.clock.advance(24 * 60 * 60_000)
    p.signInAgain()
    const accountant = await p.as('accountant')
    const r = await accountant.request<{ lines: { label: string; amountPaise: number }[] }>(
      'POST',
      '/api/v1/fees/counter/collect',
      { studentId: classOne[0], amountPaise: rupees(16_000), mode: 'cash' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.lines).toEqual([{ label: expect.stringMatching(/brought forward/i), amountPaise: rupees(16_000) }])
    expect(await balanceOf(classOne[0]!, '2027-28')).toBe(rupees(33_000))
    expect(await balanceOf(classOne[0]!, '2026-27')).toBe(rupees(16_000))
    // Leave for the archived year can no longer be decided.
    const principal = await p.as('principal')
    const [{ id: requestId }] = await q<{ id: string }>(
      `SELECT id FROM staff_leave_requests WHERE school_id = $1 AND status = 'pending'`,
      [p.h.a.id],
    )
    const decided = await principal.request(
      'POST',
      `/api/v1/hr/leave/requests/${requestId}/decision`,
      { decision: 'approved' },
      key(),
    )
    expect(decided.status).toBe(409)
  })

  it('an online payment started before the rollover and confirmed after it lands on this year’s account', async () => {
    const before = await balanceOf(classOne[0]!, '2027-28')
    const oldBefore = await balanceOf(classOne[0]!, '2026-27')
    const query = lateOrder.checkout.url.slice(lateOrder.checkout.url.indexOf('?'))
    const res = await p.h.app.request(`/api/sim-gateway/pay${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'success', webhook: 'send' }),
    })
    expect(res.status, await res.clone().text()).toBe(200)
    expect(await balanceOf(classOne[0]!, '2027-28')).toBe(before - rupees(5_000))
    expect(await balanceOf(classOne[0]!, '2026-27')).toBe(oldBefore)
    // The gateway's record keeps naming the account the order was made for; the money is on this year's.
    const [where] = await q<{ gateway_year: string; payment_year: string; receipts: string }>(
      `SELECT gy.label AS gateway_year, py.label AS payment_year,
              (SELECT count(*) FROM fee_receipts r WHERE r.payment_id = fp.id) AS receipts
         FROM gateway_payments gp
         JOIN fee_accounts ga ON ga.id = gp.account_id JOIN academic_years gy ON gy.id = ga.academic_year_id
         JOIN fee_payments fp ON fp.gateway_payment_id = gp.id
         JOIN fee_accounts pa ON pa.id = fp.account_id JOIN academic_years py ON py.id = pa.academic_year_id
        WHERE gp.order_id = $1`,
      [lateOrder.order.id],
    )
    expect(where).toEqual({ gateway_year: '2026-27', payment_year: '2027-28', receipts: '1' })
  })

  it('a cheque of the old year that bounces is owed again on this year’s account; the old ledger is not touched', async () => {
    const oldBefore = await balanceOf(classOne[1]!, '2026-27')
    const before = await balanceOf(classOne[1]!, '2027-28')
    const accountant = await p.as('accountant')
    const r = await accountant.request<{ status: string }>(
      'POST',
      `/api/v1/fees/receipts/${chequeReceiptId}/cancel`,
      { reason: 'Cheque 004512 returned unpaid by the bank' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.status).toBe('cancelled')
    expect(await balanceOf(classOne[1]!, '2026-27')).toBe(oldBefore)
    expect(await balanceOf(classOne[1]!, '2027-28')).toBe(before + rupees(10_000))
    const again = await accountant.request(
      'POST',
      `/api/v1/fees/receipts/${chequeReceiptId}/cancel`,
      { reason: 'Twice by mistake' },
      key(),
    )
    expect(again.status).toBe(409)
    expect(await balanceOf(classOne[1]!, '2027-28')).toBe(before + rupees(10_000))
  })

  it('a graduate with a balance-only account who comes back is billed the fees of the class they join', async () => {
    const admin = await p.as('admin')
    const [{ id: section }] = await q<{ id: string }>(
      `SELECT s.id FROM sections s JOIN classes c ON c.id = s.class_id JOIN academic_years y ON y.id = s.academic_year_id
        WHERE s.school_id = $1 AND y.label = '2027-28' AND c.name = '1'`,
      [p.h.a.id],
    )
    // The account was opened under Class 2 (where they left from); they come back into Class 1.
    expect(await balanceOf(classTwo[1]!, '2027-28')).toBe(-rupees(5_000))
    const back = await admin.request(
      'POST',
      `/api/v1/students/${classTwo[1]}/reinstate`,
      { sectionId: section, note: 'Joining Class 1 again' },
      key(),
    )
    expect(back.status, JSON.stringify(back.body)).toBe(201)
    const accountant = await p.as('accountant')
    const made = await accountant.request<{ created: number; existing: number }>(
      'POST',
      '/api/v1/fees/accounts/generate',
      {},
      key(),
    )
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    expect(made.body).toMatchObject({ created: 1 })
    expect(await balanceOf(classTwo[1]!, '2027-28')).toBe(rupees(30_000) - rupees(5_000))
    const [billedUnder] = await q<{ name: string }>(
      `SELECT c.name FROM fee_accounts a JOIN fee_structures f ON f.id = a.structure_id JOIN classes c ON c.id = f.class_id
         JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2027-28' WHERE a.student_id = $1`,
      [classTwo[1]],
    )
    expect(billedUnder!.name).toBe('1')
    // An account that has been billed never changes again, whoever asks.
    await expect(
      p.h.db.pool.query(
        `UPDATE fee_accounts SET sibling_rule_id = NULL WHERE student_id = $1 AND academic_year_id = (SELECT id FROM academic_years WHERE school_id = $2 AND is_current)`,
        [classTwo[1], p.h.a.id],
      ),
    ).rejects.toMatchObject({ code: '23001' })
    // Once only.
    const twice = await accountant.request<{ created: number }>('POST', '/api/v1/fees/accounts/generate', {}, key())
    expect(twice.body.created).toBe(0)
    expect(await balanceOf(classTwo[1]!, '2027-28')).toBe(rupees(30_000) - rupees(5_000))
  })

  it('a student who left at the year’s end gets a transfer certificate from last year’s class', async () => {
    const admin = await p.as('admin')
    const r = await admin.request<{
      certificateNo: string
      data: { lastClass: string; lastYear: string; reason: string; leftOn: string }
    }>('POST', `/api/v1/students/${classTwo[0]}/certificates`, { kind: 'transfer' }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      certificateNo: 'TC/2027-28/001',
      data: { lastClass: '2-A', lastYear: '2026-27', reason: 'Left at the end of the year', leftOn: '2027-03-31' },
    })
  })
})

describe('two commits at once', () => {
  it('roll the school over once (school B)', async () => {
    const adminB = await p.as('adminB')
    expect((await adminB.request('POST', '/api/v1/rollover/prepare', {}, key())).status).toBe(200)
    expect((await adminB.request('POST', '/api/v1/rollover/fee-structures/copy', {}, key())).status).toBe(200)
    const dry = (await adminB.get<ApiRolloverPlan>('/api/v1/rollover/plan')).body
    expect(dry.preflight.blockers).toEqual([])
    const body = { planHash: dry.planHash, confirm: '2027-28', acknowledged: dry.preflight.warnings.map((w) => w.code) }
    const replies = await Promise.all([
      adminB.request<ApiRolloverCommit>('POST', '/api/v1/rollover/commit', body, key()),
      adminB.request<ApiRolloverCommit>('POST', '/api/v1/rollover/commit', body, key()),
      adminB.request<ApiRolloverCommit>('POST', '/api/v1/rollover/commit', body, key()),
    ])
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200])
    expect(replies.map((r) => r.body.committed).sort()).toEqual([false, false, true])
    const counts = await q<{ runs: string; enrolments: string; carries: string; audits: string }>(
      `SELECT (SELECT count(*) FROM rollover_runs WHERE school_id = $1 AND status = 'committed') AS runs,
              (SELECT count(*) FROM enrolments e JOIN academic_years y ON y.id = e.academic_year_id AND y.label = '2027-28' WHERE e.school_id = $1) AS enrolments,
              (SELECT count(*) FROM rollover_fee_carries WHERE school_id = $1) AS carries,
              (SELECT count(*) FROM audit_log WHERE school_id = $1 AND action = 'rollover.commit') AS audits`,
      [p.h.b.id],
    )
    expect(counts[0]).toEqual({ runs: '1', enrolments: '2', carries: '4', audits: '1' })
  })
})

describe('looking at an archived year', () => {
  it('still lets a person sign out, and nothing else is written', async () => {
    const admin = await p.as('admin')
    const refused = await admin.request(
      'POST',
      '/api/v1/rollover/prepare',
      {},
      { headers: { 'idempotency-key': p.key(), 'x-academic-year': '2026-27' } },
    )
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ error: { code: 'year_archived' } })
    const out = await admin.request('POST', '/api/v1/auth/sign-out', {}, year('2026-27'))
    expect(out.status).toBeLessThan(300)
    p.signInAgain()
  })
})

describe('the history the rollover wrote', () => {
  it('is all its own: the database had no status change to record an event for', async () => {
    const fallback = await q<{ n: string }>(
      `SELECT count(*) AS n FROM student_lifecycle_events WHERE note LIKE 'Recorded by the database%'`,
    )
    expect(fallback[0]!.n).toBe('0')
    // Nobody is in two classes on one day, in either school.
    const overlaps = await q<{ n: string }>(
      `SELECT count(*) AS n FROM enrolments a JOIN enrolments b
         ON b.school_id = a.school_id AND b.student_id = a.student_id AND b.id > a.id
        AND a.starts_on < coalesce(b.ends_on, 'infinity') AND b.starts_on < coalesce(a.ends_on, 'infinity')`,
    )
    expect(overlaps[0]!.n).toBe('0')
  })
})
