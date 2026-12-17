// Fee setup, accounts and the ledger end to end against Postgres (Prompt 16; PRD FEE-1, FEE-2): structures written as
// versions through the API (edits apply to new accounts only, a stale edit is refused, copy from the previous year),
// route fees, account generation for every class (transport for bus users, the sibling rule, configurable per school),
// balances that are the sum of the ledger, the ledger refusing UPDATE and DELETE for every role (and its one
// documented bypass), reversals tied to the entry they cancel, who may do what, audit, idempotency, and school B
// never reaching school A's fees.
//
// School A (people harness): classes 1 and 2 with two students each (Asha and Chitra in 1-A, Bharat and Dev in 2-A).
// Bharat becomes Asha's younger brother (a shared guardian) and Asha rides route R1.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ApiClassFees,
  ApiFeeAccount,
  ApiFeeHead,
  ApiFeeSetup,
  ApiRouteFee,
  GenerateAccountsResult,
} from '@shared/fee-setup'
import { withSchool } from '../../db/school-scope'
import { generateAccounts, readAccount } from '../../fees/accounts'
import { feeYear, setRouteFee, writeStructureVersion } from '../../fees/setup'
import { uuidv7 } from '../../lib/uuid'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const rupees = (n: number) => n * 100
const PLAN = [
  { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
  { seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
  { seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
]
const head = (name: string, amount: number, category: ApiFeeHead['category'] = 'other'): ApiFeeHead => ({
  name,
  category,
  amountPaise: rupees(amount),
  frequency: 'termly',
})
const CLASS_1 = [head('Tuition', 20_000, 'tuition'), head('Transport', 8_000, 'transport'), head('Activities', 3_000)]
const CLASS_2 = [head('Tuition', 36_000, 'tuition'), head('Exam', 3_000)]

let classes: Record<string, string>
let studentsA: Record<'asha' | 'bharat' | 'chitra' | 'dev', string>
let yearA: string
let routeA: string

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

async function studentIds(schoolId: string) {
  const rows = await q<{ id: string; first_name: string }>(
    `SELECT id, first_name FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [schoolId],
  )
  const of = (name: string) => rows.find((r) => r.first_name === name)!.id
  return { asha: of('Asha'), bharat: of('Bharat'), chitra: of('Chitra'), dev: of('Dev') }
}

/** Makes `younger` a sibling of `elder` (the elder's first guardian linked to the younger), as the office would. */
async function siblings(schoolId: string, elder: string, younger: string) {
  await p.h.db.pool.query(
    `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation, is_primary)
     SELECT school_id, $3, guardian_id, relation, false FROM student_guardians
      WHERE school_id = $1 AND student_id = $2 ORDER BY guardian_id LIMIT 1`,
    [schoolId, elder, younger],
  )
}

/** The school's sibling rule for the year (the onboarding team sets it per school; Prompt 18 brings its screen). */
async function siblingRule(schoolId: string, yearId: string, percentBp: number, capPaise: number | null, version = 1) {
  await p.h.db.pool.query(
    `INSERT INTO concession_rules (id, school_id, academic_year_id, rule_key, version, name, kind, percent_bp, cap_paise,
                                   applies_to, automatic, eligibility, approver_role, active, created_by_name)
     VALUES ($1, $2, $3, 'sibling', $4, 'Sibling discount', 'percent', $5, $6, 'tuition', 'sibling',
             'Younger children of families with more than one child in the school', 'accountant', true, 'Onboarding')`,
    [uuidv7(), schoolId, yearId, version, percentBp, capPaise],
  )
}

async function account(b: Browser, studentId: string) {
  const r = await b.get<ApiFeeAccount>(`/api/v1/fees/accounts/${studentId}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

const ledgerSum = async (accountId: string) =>
  Number(
    (
      await q<{ s: string }>(`SELECT coalesce(sum(amount_paise), 0) AS s FROM ledger_entries WHERE account_id = $1`, [
        accountId,
      ])
    )[0]!.s,
  )

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; name: string }>(`SELECT id, name FROM classes WHERE school_id = $1`, [p.h.a.id])
  classes = Object.fromEntries(rows.map((r) => [r.name, r.id]))
  studentsA = await studentIds(p.h.a.id)
  yearA = (await q<{ id: string }>(`SELECT id FROM academic_years WHERE school_id = $1 AND is_current`, [p.h.a.id]))[0]!
    .id
  await siblings(p.h.a.id, studentsA.asha, studentsA.bharat)
  await siblingRule(p.h.a.id, yearA, 1_000, rupees(3_000))
  routeA = uuidv7()
  await p.h.db.pool.query(
    `INSERT INTO route_fees (id, school_id, academic_year_id, route_key, name, area, amount_paise)
     VALUES ($1, $2, $3, 'r1', 'Route 1', 'Jayanagar', $4)`,
    [routeA, p.h.a.id, yearA, rupees(9_000)],
  )
  await p.h.db.pool.query(
    `INSERT INTO student_routes (school_id, academic_year_id, student_id, route_fee_id) VALUES ($1, $2, $3, $4)`,
    [p.h.a.id, yearA, studentsA.asha, routeA],
  )
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('structures: written as versions through the API', () => {
  it('the accountant sets up each class: version 1, with the instalment plan; audited and idempotent', async () => {
    const accountant = await p.as('accountant')
    const headers = key()
    const body = { baseVersion: null, heads: CLASS_1, instalments: PLAN }
    const r = await accountant.request<ApiClassFees>('PUT', `/api/v1/fees/structures/${classes['1']}`, body, headers)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.structure).toMatchObject({ version: 1, source: 'edit', heads: CLASS_1, instalments: PLAN })
    // The same request again: the stored answer, no second version.
    const again = await accountant.request<ApiClassFees>(
      'PUT',
      `/api/v1/fees/structures/${classes['1']}`,
      body,
      headers,
    )
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.body).toEqual(r.body)
    const two = await accountant.request<ApiClassFees>(
      'PUT',
      `/api/v1/fees/structures/${classes['2']}`,
      { baseVersion: null, heads: CLASS_2, instalments: PLAN },
      key(),
    )
    expect(two.status, JSON.stringify(two.body)).toBe(200)
    expect(await q(`SELECT count(*)::int AS n FROM fee_structures WHERE school_id = $1`, [p.h.a.id])).toEqual([
      { n: 2 },
    ])
    const audits = await q<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND entity_type = 'fee_structure' ORDER BY occurred_at`,
      [p.h.a.id],
    )
    expect(audits.map((a) => a.action)).toEqual(['fee_structure.update', 'fee_structure.update'])
  })

  it('refuses what a structure can’t be: two tuition heads, duplicate names, a plan out of order or outside the year', async () => {
    const accountant = await p.as('accountant')
    const put = (body: unknown) =>
      accountant.request('PUT', `/api/v1/fees/structures/${classes['2']}`, body, key()).then((r) => r.status)
    expect(await put({ baseVersion: 1, heads: [...CLASS_2, head('Tuition 2', 1, 'tuition')] })).toBe(400)
    expect(await put({ baseVersion: 1, heads: [...CLASS_2, head('exam', 1)] })).toBe(400)
    expect(
      await put({
        baseVersion: 1,
        heads: CLASS_2,
        instalments: [PLAN[1], PLAN[0]].map((x, i) => ({ ...x, seq: i + 1 })),
      }),
    ).toBe(400)
    expect(
      await put({ baseVersion: 1, heads: CLASS_2, instalments: [{ seq: 1, name: 'Term 1', dueDate: '2027-06-10' }] }),
    ).toBe(400)
    expect(await put({ baseVersion: 1, heads: [{ ...CLASS_2[0], amountPaise: 12.5 }] })).toBe(400)
    expect(await put({ baseVersion: 1, heads: [{ ...CLASS_2[0], amountPaise: -100 }] })).toBe(400)
    expect(await put({ baseVersion: 1, heads: CLASS_2, copiedFrom: '2024-25' })).toBe(400)
    expect(await q(`SELECT max(version) AS v FROM fee_structures WHERE class_id = $1`, [classes['2']])).toEqual([
      { v: 1 },
    ])
  })

  it('who may: the admin and the principal read it; only finance.edit writes; teachers and parents get nothing', async () => {
    for (const person of ['admin', 'principal', 'accountant'] as const) {
      const r = await (await p.as(person)).get<ApiFeeSetup>('/api/v1/fees/setup')
      expect(r.status, person).toBe(200)
    }
    const admin = await p.as('admin')
    const refused = await admin.request(
      'PUT',
      `/api/v1/fees/structures/${classes['1']}`,
      { baseVersion: 1, heads: CLASS_1 },
      key(),
    )
    expect(refused.status).toBe(403)
    expect((await admin.request('PUT', `/api/v1/fees/route-fees/${routeA}`, { amountPaise: 1 }, key())).status).toBe(
      403,
    )
    expect((await admin.post('/api/v1/fees/accounts/generate', {}, key())).status).toBe(403)
    expect((await (await p.as('teacher')).get('/api/v1/fees/setup')).status).toBe(403)
    expect((await (await p.asParent()).get('/api/v1/fees/setup')).status).toBe(403)
  })

  it('the setup shows every class, the routes with their riders and the sibling rule', async () => {
    const r = await (await p.as('accountant')).get<ApiFeeSetup>('/api/v1/fees/setup')
    expect(r.body.year.label).toBe('2026-27')
    expect(r.body.previousYear).toBeNull()
    expect(r.body.classes.map((c) => [c.className, c.structure?.version])).toEqual([
      ['1', 1],
      ['2', 1],
    ])
    expect(r.body.routeFees).toEqual([
      { id: routeA, key: 'r1', name: 'Route 1', area: 'Jayanagar', amountPaise: rupees(9_000), students: 1 },
    ])
    expect(r.body.siblingRule).toMatchObject({ percentBp: 1_000, capPaise: rupees(3_000), active: true })
    expect(r.body.accounts).toEqual({ generated: 0, enrolled: 4 })
  })
})

describe('generating accounts for every enrolled student', () => {
  let result: GenerateAccountsResult

  it('every student of every class gets an account: transport for bus users at their route’s fee, the sibling rule for the younger child', async () => {
    const accountant = await p.as('accountant')
    const r = await accountant.post<GenerateAccountsResult>('/api/v1/fees/accounts/generate', {}, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    result = r.body
    expect(result).toEqual({
      created: 4,
      existing: 0,
      siblingDiscounts: 1,
      missingStructure: [],
      hostelCharged: 0,
      hostelUncharged: 0,
    })

    const asha = await account(accountant, studentsA.asha)
    expect(asha.heads.map((h) => [h.name, h.amountPaise])).toEqual([
      ['Tuition', rupees(20_000)],
      ['Transport', rupees(9_000)], // the route's fee, not the structure's ₹8,000
      ['Activities', rupees(3_000)],
    ])
    expect(asha.concessions).toEqual([])
    expect(asha.annualFeePaise).toBe(rupees(32_000))
    expect(asha.instalments.map((i) => i.amountPaise)).toEqual([rupees(10_700), rupees(10_700), rupees(10_600)])

    const chitra = await account(accountant, studentsA.chitra)
    expect(chitra.heads.map((h) => h.name)).toEqual(['Tuition', 'Activities'])
    expect(chitra.annualFeePaise).toBe(rupees(23_000))

    // Bharat, Asha's younger brother: 10% of ₹36,000 tuition is ₹3,600, capped at ₹3,000.
    const bharat = await account(accountant, studentsA.bharat)
    expect(bharat.concessions).toEqual([{ name: 'Sibling discount', amountPaise: rupees(3_000) }])
    expect(bharat.annualFeePaise).toBe(rupees(36_000))
    expect(bharat.instalments.map((i) => i.amountPaise)).toEqual([rupees(12_000), rupees(12_000), rupees(12_000)])

    const dev = await account(accountant, studentsA.dev)
    expect(dev.concessions).toEqual([])
    expect(dev.annualFeePaise).toBe(rupees(39_000))
    expect(
      await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'fee_accounts.generate' AND school_id = $1`, [
        p.h.a.id,
      ]),
    ).toEqual([{ n: 1 }])
  })

  it('balance = the sum of the ledger, for every account', async () => {
    const accountant = await p.as('accountant')
    for (const id of Object.values(studentsA)) {
      const a = await account(accountant, id)
      expect(a.balancePaise).toBe(await ledgerSum(a.id))
      expect(a.balancePaise).toBe(a.ledger.reduce((s, e) => s + e.amountPaise, 0))
      expect(a.instalments.reduce((s, i) => s + i.remainingPaise, 0) - a.advancePaise).toBe(a.balancePaise)
    }
    // There is no stored balance anywhere: the accounts table has no money column but the transport fee it was made with.
    const columns = await q<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'fee_accounts'`,
    )
    expect(columns.map((c) => c.column_name).filter((c) => /balance|paid|due/.test(c))).toEqual([])
  })

  it('running it again changes nothing: one account per student per year', async () => {
    const r = await (await p.as('accountant')).post<GenerateAccountsResult>('/api/v1/fees/accounts/generate', {}, key())
    expect(r.body).toEqual({
      created: 0,
      existing: 4,
      siblingDiscounts: 0,
      missingStructure: [],
      hostelCharged: 0,
      hostelUncharged: 0,
    })
    expect(await q(`SELECT count(*)::int AS n FROM fee_accounts WHERE school_id = $1`, [p.h.a.id])).toEqual([{ n: 4 }])
  })

  it('two runs at once still make one account each', async () => {
    const studentId = uuidv7()
    const section = (
      await q<{ id: string }>(`SELECT id FROM sections WHERE school_id = $1 ORDER BY name LIMIT 1`, [p.h.a.id])
    )[0]!.id
    await p.h.db.pool.query(
      `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender) VALUES ($1, $2, 'RACE-1', 'Esha', 'Rao', '2019-05-05', 'F')`,
      [studentId, p.h.a.id],
    )
    await p.h.db.pool.query(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
       VALUES ($1, $2, $3, $4, $5, 90, 'active', '2026-04-01')`,
      [uuidv7(), p.h.a.id, studentId, yearA, section],
    )
    const accountant = await p.as('accountant')
    const both = await Promise.all([
      accountant.post<GenerateAccountsResult>('/api/v1/fees/accounts/generate', {}, key()),
      accountant.post<GenerateAccountsResult>('/api/v1/fees/accounts/generate', {}, key()),
    ])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect(both.map((r) => r.body.created).sort()).toEqual([0, 1])
    expect(await q(`SELECT count(*)::int AS n FROM fee_accounts WHERE student_id = $1`, [studentId])).toEqual([
      { n: 1 },
    ])
  })

  it('a class without a structure is reported, and its students get no account', async () => {
    const classId = uuidv7()
    const sectionId = uuidv7()
    const studentId = uuidv7()
    await p.h.db.pool.query(`INSERT INTO classes (id, school_id, name, sort_order) VALUES ($1, $2, '3', 3)`, [
      classId,
      p.h.a.id,
    ])
    await p.h.db.pool.query(
      `INSERT INTO sections (id, school_id, academic_year_id, class_id, name) VALUES ($1, $2, $3, $4, 'A')`,
      [sectionId, p.h.a.id, yearA, classId],
    )
    await p.h.db.pool.query(
      `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender) VALUES ($1, $2, 'NOSTRUCT-1', 'Farhan', 'Lal', '2018-05-05', 'M')`,
      [studentId, p.h.a.id],
    )
    await p.h.db.pool.query(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
       VALUES ($1, $2, $3, $4, $5, 1, 'active', '2026-04-01')`,
      [uuidv7(), p.h.a.id, studentId, yearA, sectionId],
    )
    const r = await (await p.as('accountant')).post<GenerateAccountsResult>('/api/v1/fees/accounts/generate', {}, key())
    expect(r.body).toMatchObject({ created: 0, missingStructure: ['3'] })
    expect(await q(`SELECT count(*)::int AS n FROM fee_accounts WHERE student_id = $1`, [studentId])).toEqual([
      { n: 0 },
    ])
  })
})

describe('edits apply to new accounts only', () => {
  it('a new version of class 1 changes nothing on accounts already generated; a stale edit is refused', async () => {
    const accountant = await p.as('accountant')
    const before = await account(accountant, studentsA.chitra)
    const edited = await accountant.request<ApiClassFees>(
      'PUT',
      `/api/v1/fees/structures/${classes['1']}`,
      { baseVersion: 1, heads: [head('Tuition', 24_000, 'tuition'), CLASS_1[1]!, CLASS_1[2]!] },
      key(),
    )
    expect(edited.status, JSON.stringify(edited.body)).toBe(200)
    expect(edited.body.structure).toMatchObject({ version: 2, instalments: PLAN }) // the plan carried over
    expect(await account(accountant, studentsA.chitra)).toEqual(before)
    // Someone else's edit was made on version 1 too: refused, nothing written.
    const stale = await accountant.request(
      'PUT',
      `/api/v1/fees/structures/${classes['1']}`,
      { baseVersion: 1, heads: CLASS_1 },
      key(),
    )
    expect(stale.status).toBe(409)
    expect(await q(`SELECT max(version) AS v FROM fee_structures WHERE class_id = $1`, [classes['1']])).toEqual([
      { v: 2 },
    ])
  })

  it('a route fee change is audited and leaves generated accounts as they were', async () => {
    const accountant = await p.as('accountant')
    const before = await account(accountant, studentsA.asha)
    const r = await accountant.request<ApiRouteFee>(
      'PUT',
      `/api/v1/fees/route-fees/${routeA}`,
      { amountPaise: rupees(11_000) },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.amountPaise).toBe(rupees(11_000))
    expect(await account(accountant, studentsA.asha)).toEqual(before)
    const [entry] = await q<{ before: unknown; after: unknown }>(
      `SELECT before, after FROM audit_log WHERE action = 'route_fee.update' AND school_id = $1`,
      [p.h.a.id],
    )
    expect(entry).toMatchObject({ before: { amountPaise: rupees(9_000) }, after: { amountPaise: rupees(11_000) } })
  })

  it('a student enrolled after the edit gets the new version and the new route fee', async () => {
    const studentId = uuidv7()
    const section = (await q<{ id: string }>(`SELECT id FROM sections WHERE class_id = $1`, [classes['1']]))[0]!.id
    await p.h.db.pool.query(
      `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender) VALUES ($1, $2, 'LATE-1', 'Gita', 'Mehra', '2019-07-07', 'F')`,
      [studentId, p.h.a.id],
    )
    await p.h.db.pool.query(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
       VALUES ($1, $2, $3, $4, $5, 91, 'active', '2026-04-01')`,
      [uuidv7(), p.h.a.id, studentId, yearA, section],
    )
    await p.h.db.pool.query(
      `INSERT INTO student_routes (school_id, academic_year_id, student_id, route_fee_id) VALUES ($1, $2, $3, $4)`,
      [p.h.a.id, yearA, studentId, routeA],
    )
    const accountant = await p.as('accountant')
    const r = await accountant.post<GenerateAccountsResult>(
      '/api/v1/fees/accounts/generate',
      { classId: classes['1'] },
      key(),
    )
    expect(r.body.created).toBe(1)
    const gita = await account(accountant, studentId)
    expect(gita.structureVersion).toBe(2)
    expect(gita.heads.map((h) => h.amountPaise)).toEqual([rupees(24_000), rupees(11_000), rupees(3_000)])
  })
})

describe('copy from the previous year', () => {
  it('copies last year’s heads as a new version (recorded as a copy), keeping this year’s plan', async () => {
    const lastYear = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO academic_years (id, school_id, label, starts_on, ends_on, is_current) VALUES ($1, $2, '2025-26', '2025-04-01', '2026-03-31', false)`,
      [lastYear, p.h.a.id],
    )
    await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      writeStructureVersion(scope, {
        yearId: lastYear,
        classId: classes['2']!,
        baseVersion: null,
        heads: [head('Tuition', 34_000, 'tuition'), head('Exam', 2_500)],
        instalments: PLAN.map((x) => ({ ...x, dueDate: `2025${x.dueDate.slice(4)}` })),
        source: 'seed',
        actor: { userId: null, name: 'Test' },
      }),
    )
    const accountant = await p.as('accountant')
    const setup = (await accountant.get<ApiFeeSetup>('/api/v1/fees/setup')).body
    expect(setup.previousYear?.label).toBe('2025-26')
    const previous = setup.previous.find((x) => x.classId === classes['2'])!
    expect(previous.heads.map((h) => h.amountPaise)).toEqual([rupees(34_000), rupees(2_500)])
    const r = await accountant.request<ApiClassFees>(
      'PUT',
      `/api/v1/fees/structures/${classes['2']}`,
      { baseVersion: 1, heads: previous.heads, copiedFrom: '2025-26' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.structure).toMatchObject({ version: 2, source: 'copy_previous_year', instalments: PLAN })
    const [row] = await q(`SELECT copied_from FROM fee_structures WHERE id = $1`, [r.body.structure!.id])
    expect(row).toEqual({ copied_from: '2025-26' })
    expect(await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'fee_structure.copy'`)).toEqual([{ n: 1 }])
  })
})

describe('the sibling rule is configurable per school', () => {
  it('school B’s own rule (5%, capped at ₹1,000) is the one its accounts get; a rule switched off gives none', async () => {
    const b = p.h.b.id
    const yearB = (
      await q<{ id: string }>(`SELECT id FROM academic_years WHERE school_id = $1 AND is_current`, [b])
    )[0]!.id
    const studentsB = await studentIds(b)
    await siblings(b, studentsB.asha, studentsB.bharat)
    await siblingRule(b, yearB, 500, rupees(1_000))
    const classB = (
      await q<{ id: string; name: string }>(`SELECT id, name FROM classes WHERE school_id = $1`, [b])
    ).reduce<Record<string, string>>((m, r) => ({ ...m, [r.name]: r.id }), {})
    const actor = { userId: null, name: 'Test' }
    const result = await withSchool(p.h.appDb, b, async (scope) => {
      for (const [name, heads] of [
        ['1', CLASS_1],
        ['2', CLASS_2],
      ] as const) {
        await writeStructureVersion(scope, {
          yearId: yearB,
          classId: classB[name]!,
          baseVersion: null,
          heads,
          instalments: PLAN,
          source: 'edit',
          actor,
        })
      }
      return generateAccounts(scope, { year: (await feeYear(scope))!, effectiveOn: '2026-10-02', actor })
    })
    expect(result).toMatchObject({ created: 4, siblingDiscounts: 1 })
    const [discount] = await q<{ total: string }>(
      `SELECT sum(-l.amount_paise) AS total FROM ledger_entries l JOIN fee_accounts a ON a.id = l.account_id
        WHERE a.student_id = $1 AND l.entry_type = 'concession'`,
      [studentsB.bharat],
    )
    expect(Number(discount!.total)).toBe(rupees(1_000)) // 5% of ₹36,000 is ₹1,800: capped at ₹1,000

    // Version 2 of A's rule switches it off: a sibling enrolled afterwards gets nothing.
    await siblingRule(p.h.a.id, yearA, 1_000, rupees(3_000), 2)
    await p.h.db.pool.query(`UPDATE concession_rules SET active = false WHERE school_id = $1 AND version = 2`, [
      p.h.a.id,
    ])
    const younger = uuidv7()
    const section = (await q<{ id: string }>(`SELECT id FROM sections WHERE class_id = $1`, [classes['2']]))[0]!.id
    await p.h.db.pool.query(
      `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender) VALUES ($1, $2, 'SIB-2', 'Hari', 'Kumar', '2020-01-01', 'M')`,
      [younger, p.h.a.id],
    )
    await p.h.db.pool.query(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
       VALUES ($1, $2, $3, $4, $5, 92, 'active', '2026-04-01')`,
      [uuidv7(), p.h.a.id, younger, yearA, section],
    )
    await siblings(p.h.a.id, studentsA.asha, younger)
    const r = await (await p.as('accountant')).post<GenerateAccountsResult>('/api/v1/fees/accounts/generate', {}, key())
    expect(r.body).toMatchObject({ created: 1, siblingDiscounts: 0 })
  })
})

describe('the ledger is append-only', () => {
  const someEntry = async (schoolId: string) =>
    (
      await q<{ id: string; account_id: string; amount_paise: string }>(
        `SELECT id, account_id, amount_paise FROM ledger_entries WHERE school_id = $1 AND entry_type = 'charge' ORDER BY id LIMIT 1`,
        [schoolId],
      )
    )[0]!

  it('app_user can’t UPDATE or DELETE an entry (no grant; the trigger)', async () => {
    const entry = await someEntry(p.h.a.id)
    for (const statement of [
      sql`UPDATE ledger_entries SET amount_paise = 1 WHERE id = ${entry.id}`,
      sql`DELETE FROM ledger_entries WHERE id = ${entry.id}`,
    ]) {
      const error = await withSchool(p.h.appDb, p.h.a.id, ({ tx }) => tx.execute(statement)).catch((e: unknown) => e)
      expect(['42501', '23001']).toContain((error as { cause?: { code?: string } }).cause?.code)
    }
    expect(await ledgerSum(entry.account_id)).not.toBe(0)
  })

  it('the owner and a superuser can’t either: UPDATE, DELETE and TRUNCATE are refused, even matching no rows', async () => {
    const entry = await someEntry(p.h.a.id)
    for (const statement of [
      `UPDATE ledger_entries SET amount_paise = 1 WHERE id = '${entry.id}'`,
      `UPDATE ledger_entries SET description = 'x' WHERE false`,
      `DELETE FROM ledger_entries WHERE id = '${entry.id}'`,
      `TRUNCATE ledger_entries CASCADE`,
      // The other fee tables are financial records too.
      `DELETE FROM fee_heads WHERE school_id = '${p.h.a.id}'`,
      `DELETE FROM fee_structures WHERE false OR school_id = '${p.h.a.id}'`,
      `TRUNCATE fee_heads CASCADE`,
      `TRUNCATE concession_rules CASCADE`,
      `SET LOCAL ROLE migrator; DELETE FROM ledger_entries WHERE id = '${entry.id}'`,
      `SET LOCAL session_replication_role = replica; DELETE FROM ledger_entries WHERE id = '${entry.id}'`,
      // The purge flag alone is not enough: school A is live, its ledger is real money.
      `SELECT set_config('app.ledger_purge', '${p.h.a.id}', true); DELETE FROM ledger_entries WHERE id = '${entry.id}'`,
      `SELECT set_config('app.ledger_purge', '${p.h.a.id}', true); DELETE FROM fee_accounts WHERE id = '${entry.account_id}'`,
    ]) {
      const client = await p.h.db.pool.connect()
      try {
        await client.query('BEGIN')
        const error = await client.query(statement).catch((e: { code?: string }) => e)
        expect((error as { code?: string }).code, statement).toBe('23001')
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    }
    expect(await q(`SELECT count(*)::int AS n FROM ledger_entries WHERE id = $1`, [entry.id])).toEqual([{ n: 1 }])
  })

  it('the one bypass: a demo, training or draft school’s ledger can be deleted wholesale, only with the purge asked for', async () => {
    // A draft school (no setup started) with an account and one entry; the superuser plays onboarding.
    const draft = uuidv7()
    await p.h.db.pool.query(`INSERT INTO schools (id, name, subdomain) VALUES ($1, 'Draft School', 'fees-draft')`, [
      draft,
    ])
    const year = uuidv7()
    const classId = uuidv7()
    const student = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO academic_years (id, school_id, label, starts_on, ends_on, is_current) VALUES ($1, $2, '2026-27', '2026-04-01', '2027-03-31', true)`,
      [year, draft],
    )
    await p.h.db.pool.query(`INSERT INTO classes (id, school_id, name) VALUES ($1, $2, '1')`, [classId, draft])
    await p.h.db.pool.query(
      `INSERT INTO students (id, school_id, admission_no, first_name, dob, gender) VALUES ($1, $2, 'D-1', 'Isha', '2019-01-01', 'F')`,
      [student, draft],
    )
    const actor = { userId: null, name: 'Test' }
    await withSchool(p.h.appDb, draft, async (scope) => {
      const { after } = await writeStructureVersion(scope, {
        yearId: year,
        classId,
        baseVersion: null,
        heads: CLASS_2,
        instalments: PLAN,
        source: 'edit',
        actor,
      })
      const accountId = uuidv7()
      await scope.tx
        .execute(sql`INSERT INTO fee_accounts (id, school_id, student_id, academic_year_id, structure_id, created_by_name)
                                 VALUES (${accountId}, ${draft}, ${student}, ${year}, ${after.id}, 'Test')`)
      await scope.tx
        .execute(sql`INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, instalment_id, structure_id, effective_on, description, created_by_name)
                                 VALUES (${uuidv7()}, ${draft}, ${accountId}, 'charge', 100, ${after.instalments[0]!.id}, ${after.id}, '2026-06-01', 'Term 1 fee', 'Test')`)
    })
    // Without the purge: refused.
    const refused = await withSchool(p.h.appDb, draft, ({ tx }) => tx.execute(sql`DELETE FROM ledger_entries`)).catch(
      (e: unknown) => e,
    )
    expect((refused as { cause?: { code?: string } }).cause?.code).toBe('23001')
    // With the purge for another school: refused.
    const wrong = await withSchool(p.h.appDb, draft, async ({ tx }) => {
      await tx.execute(sql`SELECT set_config('app.ledger_purge', ${p.h.a.id}, true)`)
      return tx.execute(sql`DELETE FROM ledger_entries`)
    }).catch((e: unknown) => e)
    expect((wrong as { cause?: { code?: string } }).cause?.code).toBe('23001')
    // With it, for this school: the whole ledger goes (the seed's --reset and the demo reset do exactly this).
    const deleted = await withSchool(p.h.appDb, draft, async ({ tx }) => {
      await tx.execute(sql`SELECT set_config('app.ledger_purge', ${draft}, true)`)
      const n = (await tx.execute(sql`DELETE FROM ledger_entries`)).rowCount
      // The rest of its fee records go the same way (the seed's reset order, children first).
      await tx.execute(sql`DELETE FROM fee_accounts`)
      await tx.execute(sql`DELETE FROM instalments`)
      await tx.execute(sql`DELETE FROM fee_heads`)
      await tx.execute(sql`DELETE FROM fee_structures`)
      return n
    })
    expect(deleted).toBe(1)
    expect(await q(`SELECT count(*)::int AS n FROM fee_structures WHERE school_id = $1`, [draft])).toEqual([{ n: 0 }])
  })

  it('a reversal names the entry it cancels: the same account, the exact opposite amount, a reason, once', async () => {
    const entry = await someEntry(p.h.a.id)
    const other = (
      await q<{ id: string }>(`SELECT id FROM fee_accounts WHERE school_id = $1 AND id <> $2 LIMIT 1`, [
        p.h.a.id,
        entry.account_id,
      ])
    )[0]!.id
    const amount = Number(entry.amount_paise)
    const reverse = (over: Record<string, unknown>) => {
      const v = {
        account: entry.account_id,
        target: entry.id,
        amount: -amount,
        reversed: amount,
        type: 'charge',
        reason: 'Charged twice',
        ...over,
      }
      return withSchool(p.h.appDb, p.h.a.id, ({ tx }) =>
        tx.execute(sql`INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description,
                                                   reverses_entry_id, reversed_amount_paise, reversed_entry_type, reason, created_by_name)
                       VALUES (${uuidv7()}, ${p.h.a.id}, ${v.account}, 'reversal', ${v.amount}, '2026-10-02', 'Reversal',
                               ${v.target}, ${v.reversed}, ${v.type}, ${v.reason}, 'Test')`),
      ).then(
        () => 'ok',
        (e: { cause?: { code?: string } }) => e.cause?.code,
      )
    }
    expect(await reverse({ account: other })).toBe('23503') // another account
    expect(await reverse({ amount: -amount + 1, reversed: amount - 1 })).toBe('23503') // not the entry's amount
    expect(await reverse({ amount: -amount + 1 })).toBe('23514') // not the opposite
    expect(await reverse({ reason: null })).toBe('23514') // no reason
    expect(await reverse({ type: 'concession' })).toBe('23503') // not the entry's type
    expect(await reverse({ type: null })).toBe('23514') // the type is required
    expect(await reverse({})).toBe('ok')
    expect(await reverse({})).toBe('23505') // reversed once only
    // A reversal is never reversed: the database refuses it, so an account can't be left unreadable.
    const [rev] = await q<{ id: string }>(`SELECT id FROM ledger_entries WHERE reverses_entry_id = $1`, [entry.id])
    expect(await reverse({ target: rev!.id, amount: amount, reversed: -amount, type: 'reversal' })).toBe('23514')
    const a = await account(
      await p.as('accountant'),
      (await q<{ student_id: string }>(`SELECT student_id FROM fee_accounts WHERE id = $1`, [entry.account_id]))[0]!
        .student_id,
    )
    expect(a.balancePaise).toBe(await ledgerSum(entry.account_id))
  })

  it('a charge’s instalment must be of its account’s structure', async () => {
    const entry = await someEntry(p.h.a.id)
    const [own] = await q<{ structure_id: string }>(`SELECT structure_id FROM fee_accounts WHERE id = $1`, [
      entry.account_id,
    ])
    const [foreign] = await q<{ id: string; structure_id: string }>(
      `SELECT id, structure_id FROM instalments WHERE school_id = $1 AND structure_id <> $2 LIMIT 1`,
      [p.h.a.id, own!.structure_id],
    )
    const charge = (structureId: string) =>
      withSchool(p.h.appDb, p.h.a.id, ({ tx }) =>
        tx.execute(sql`INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, instalment_id, structure_id, effective_on, description, created_by_name)
                       VALUES (${uuidv7()}, ${p.h.a.id}, ${entry.account_id}, 'charge', 100, ${foreign!.id}, ${structureId}, '2026-10-02', 'x', 'Test')`),
      ).then(
        () => 'ok',
        (e: { cause?: { code?: string } }) => e.cause?.code,
      )
    expect(await charge(own!.structure_id)).toBe('23503') // the instalment is another structure's
    expect(await charge(foreign!.structure_id)).toBe('23503') // and that structure isn't the account's
  })

  it('CHECKs keep each type of entry what it is', async () => {
    const entry = await someEntry(p.h.a.id)
    const insert = (type: string, amount: number, extra = sql``) =>
      withSchool(p.h.appDb, p.h.a.id, ({ tx }) =>
        tx.execute(sql`INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description, created_by_name ${extra.queryChunks.length ? sql`, payment_mode` : sql``})
                       VALUES (${uuidv7()}, ${p.h.a.id}, ${entry.account_id}, ${type}, ${amount}, '2026-10-02', 'x', 'Test' ${extra})`),
      ).then(
        () => 'ok',
        (e: { cause?: { code?: string } }) => e.cause?.code,
      )
    expect(await insert('charge', 100)).toBe('23514') // a charge needs its instalment
    expect(await insert('imported_payment', 100, sql`, 'cash'`)).toBe('23514') // a payment is negative
    expect(await insert('imported_payment', -100)).toBe('23514') // and says how it was paid
    expect(await insert('opening_balance', 0)).toBe('23514') // never zero
    expect(await insert('opening_balance', 2_000_000_000)).toBe('23514') // at most ₹1 crore
    expect(await insert('refund', -100)).toBe('23514') // not a type this build has
  })
})

describe('accounts: who may read them, and school B', () => {
  it('a role with finance.view but not fee_dues sees no account; a teacher gets 403, a parent 404 for a child not theirs', async () => {
    const admin = await p.as('admin')
    expect((await admin.get(`/api/v1/fees/accounts/${studentsA.asha}`)).status).toBe(200)
    await p.h.db.pool.query(
      `UPDATE field_permissions SET allowed = false WHERE school_id = $1 AND field = 'fee_dues' AND role = 'admin'`,
      [p.h.a.id],
    )
    try {
      expect((await (await p.as('admin')).get(`/api/v1/fees/accounts/${studentsA.asha}`)).status).toBe(403)
    } finally {
      await p.h.db.pool.query(
        `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'fee_dues' AND role = 'admin'`,
        [p.h.a.id],
      )
    }
    expect((await (await p.as('teacher')).get(`/api/v1/fees/accounts/${studentsA.asha}`)).status).toBe(403)
    // Since Prompt 17 a parent reads their own children's accounts; anyone else's is "not found".
    const [notTheirs] = await q<{ id: string }>(
      `SELECT s.id FROM students s WHERE s.school_id = $1 AND NOT EXISTS (
         SELECT 1 FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
          WHERE sg.student_id = s.id AND g.phone = $2) ORDER BY s.id LIMIT 1`,
      [p.h.a.id, p.h.phoneA],
    )
    expect((await (await p.asParent()).get(`/api/v1/fees/accounts/${notTheirs!.id}`)).status).toBe(404)
  })

  it('school B’s admin never reaches school A’s structures, routes or accounts', async () => {
    const adminB = await p.as('adminB')
    expect((await adminB.get(`/api/v1/fees/accounts/${studentsA.asha}`)).status).toBe(404)
    const setup = await adminB.get<ApiFeeSetup>('/api/v1/fees/setup')
    expect(setup.status).toBe(200)
    expect(setup.body.routeFees).toEqual([])
    expect(JSON.stringify(setup.body)).not.toContain(classes['1']!)
    // Writes by id to A's records, as school B: A's route is not there for B, and nothing of A's changes.
    const before = (await (await p.as('accountant')).get<ApiFeeSetup>('/api/v1/fees/setup')).body.routeFees
    const yearB = (
      await q<{ id: string }>(`SELECT id FROM academic_years WHERE school_id = $1 AND is_current`, [p.h.b.id])
    )[0]!.id
    const error = await withSchool(p.h.appDb, p.h.b.id, (scope) => setRouteFee(scope, yearB, routeA, 1)).catch(
      (e: unknown) => e,
    )
    expect(error).toMatchObject({ code: 'not_found' })
    const accountB = await withSchool(p.h.appDb, p.h.b.id, async (scope) =>
      readAccount(scope, studentsA.asha, (await feeYear(scope))!, '2026-10-02'),
    )
    expect(accountB).toBeNull()
    expect((await (await p.as('accountant')).get<ApiFeeSetup>('/api/v1/fees/setup')).body.routeFees).toEqual(before)
  })
})
