// The year rollover on the demo school (Prompt 34's DONE WHEN): a dry run of Aarambh lists every student's next
// class; committing it creates 2027-28 correctly; and resetting the demo school restores 2026-27. The demo school may
// roll over on any day (its records aren't real), and only such a school can be reset once it has an archived year.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, type Database } from '../../db/pool'
import { createPlatformDatabase, withSchool, type PlatformDatabase, type SchoolScope } from '../../db/school-scope'
import { readAarambh } from '../../db/seed/demo'
import { demoUsers } from '../../db/seed/demo-users'
import { loadSchool, schoolIdFor } from '../../db/seed/load'
import { seedSchoolUsers } from '../../db/seed/users'
import { fixedClock } from '../../lib/clock'
import { commitRollover } from '../../rollover/commit'
import { copyFeeStructures, prepareNextYear } from '../../rollover/prepare'
import { rolloverPlan, saveDecisions } from '../../rollover/status'
import { createTestSchema, type TestDatabase } from './test-db'

const NOW = new Date('2026-10-02T04:30:00.000Z')
const clock = fixedClock(NOW.toISOString())
const SCHOOL = schoolIdFor('aarambh')

let db: TestDatabase
let app: Database
let platform: PlatformDatabase
let adminId: string
const aarambh = readAarambh()

const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = [SCHOOL]) =>
  (await db.pool.query<T>(text, params)).rows
const asAdmin = <T>(fn: (scope: SchoolScope) => Promise<T>) =>
  withSchool(app, SCHOOL, fn, { userId: adminId, role: 'admin' })

/** What a reset must put back: the school's records by table. */
async function counts() {
  const tables = [
    'academic_years',
    'sections',
    'students',
    'enrolments',
    'fee_structures',
    'fee_accounts',
    'ledger_entries',
    'student_routes',
    'route_fees',
    'concession_rules',
    'leave_balance_entries',
    'timetable_slots',
    'subject_teachers',
    'student_lifecycle_events',
    'student_certificates',
    'rollover_runs',
    'rollover_decisions',
    'rollover_fee_carries',
  ]
  const out: Record<string, number> = {}
  for (const table of tables) {
    out[table] = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE school_id = $1`))[0]!.n)
  }
  return out
}

beforeAll(async () => {
  db = await createTestSchema()
  app = createDatabase(db.appPool)
  platform = createPlatformDatabase(db.platformPool)
  await loadSchool(app, platform, aarambh, { now: NOW })
  // The demo's people, without passwords (nobody signs in here): the commit checks its actor is an admin of the school.
  await seedSchoolUsers(app, SCHOOL, demoUsers(aarambh), {
    hasher: { hash: async () => '', verify: async () => false } as never,
  })
  adminId = (
    await q<{ user_id: string }>(`SELECT user_id FROM user_roles WHERE school_id = $1 AND role = 'admin' LIMIT 1`)
  )[0]!.user_id
}, 180_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

describe('rolling the demo school over', { timeout: 120_000 }, () => {
  let seeded: Record<string, number>
  const actor = () => ({ userId: adminId, name: 'Ramesh Pai' })

  it('the dry run lists every student’s next class and what is carried', async () => {
    seeded = await counts()
    expect(seeded).toMatchObject({ students: 160, enrolments: 160, fee_accounts: 160, rollover_runs: 0 })
    const prepared = await asAdmin((scope) => prepareNextYear(scope, clock, { copyTimetable: true }, actor()))
    // Every section of the school again (32), which already include the ones promotions need (10-B, 9-A, 7-B).
    expect(prepared).toMatchObject({ fromYear: '2026-27', toYear: '2027-28', yearCreated: true, sectionsAdded: 32 })
    expect(prepared.timetableLessonsAdded).toBe(192)
    expect(prepared.routeFeesAdded).toBe(6)
    const before = await rolloverPlanOf()
    expect(before.preflight.blockers.map((b) => b.code)).toEqual(['no_fee_structure'])
    expect(await asAdmin((scope) => copyFeeStructures(scope, actor()))).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
    ])

    const dry = await rolloverPlanOf()
    // A demo school is never "too early".
    expect(dry.preflight.blockers).toEqual([])
    expect(dry.students).toHaveLength(160)
    expect(dry.totals).toMatchObject({ students: 160, promote: 120, graduate: 40, detain: 0, leave: 0, unplaced: 0 })
    expect(dry.classes.map((c) => [c.className, c.toClassName, c.students])).toEqual([
      ['6', '7', 40],
      ['8', '9', 40],
      ['9', '10', 40],
      ['10', null, 40],
    ])
    for (const s of dry.students) {
      if (s.fromLabel === '10-A') expect(s).toMatchObject({ action: 'graduate', toLabel: null })
      else
        expect(s).toMatchObject({
          action: 'promote',
          toLabel: { '9-B': '10-B', '8-A': '9-A', '6-B': '7-B' }[s.fromLabel],
        })
    }
    const rahul = dry.students.find((s) => s.name === 'Rahul Sharma')!
    expect(rahul).toMatchObject({ fromLabel: '10-A', action: 'graduate', carryPaise: 2_000_000 })
    expect(dry.preflight.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['exams_unpublished', 'leave_pending', 'concessions_pending']),
    )
  })

  const rolloverPlanOf = () => asAdmin((scope) => rolloverPlan(scope, clock))

  it('committing it creates 2027-28 correctly', async () => {
    const ananya = (await rolloverPlanOf()).students.find((s) => s.name === 'Ananya Sharma')!
    await asAdmin((scope) => saveDecisions(scope, clock, [{ studentId: ananya.studentId, action: 'detain' }], actor()))
    const dry = await rolloverPlanOf()
    const [{ owed }] = await q<{ owed: string }>(
      `SELECT coalesce(sum(e.amount_paise), 0) AS owed FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id WHERE a.school_id = $1`,
    )
    const started = Date.now()
    const done = await asAdmin((scope) =>
      commitRollover(
        scope,
        clock,
        { planHash: dry.planHash, confirm: '2027-28', acknowledged: dry.preflight.warnings.map((w) => w.code) },
        actor(),
      ),
    )
    const ms = Date.now() - started
    console.info(`rollover commit, demo school (160 students): ${ms} ms`)
    expect(done).toMatchObject({
      committed: true,
      summary: { students: 160, promoted: 119, detained: 1, graduated: 40 },
    })
    expect(ms).toBeLessThan(60_000)

    const years = await q<{ label: string; is_current: boolean; archived: boolean }>(
      `SELECT label, is_current, archived_at IS NOT NULL AS archived FROM academic_years WHERE school_id = $1 AND label >= '2026-27' ORDER BY label`,
    )
    expect(years).toEqual([
      { label: '2026-27', is_current: false, archived: true },
      { label: '2027-28', is_current: true, archived: false },
    ])
    const placed = await q<{ label: string; n: string }>(
      `SELECT c.name || '-' || s.name AS label, count(*) AS n
         FROM enrolments e JOIN sections s ON s.id = e.section_id JOIN classes c ON c.id = s.class_id
         JOIN academic_years y ON y.id = e.academic_year_id AND y.label = '2027-28'
        WHERE e.school_id = $1 AND e.status = 'active' GROUP BY 1 ORDER BY 1`,
    )
    expect(Object.fromEntries(placed.map((r) => [r.label, Number(r.n)]))).toEqual({
      '10-B': 40,
      '6-B': 1,
      '7-B': 39,
      '9-A': 40,
    })
    expect(
      await q(
        `SELECT 1 FROM enrolments e JOIN academic_years y ON y.id = e.academic_year_id AND y.label = '2026-27' WHERE e.school_id = $1 AND e.status = 'active'`,
      ),
    ).toEqual([])
    const [statuses] = await q<{ active: string; graduated: string }>(
      `SELECT count(*) FILTER (WHERE status = 'active') AS active, count(*) FILTER (WHERE status = 'graduated') AS graduated FROM students WHERE school_id = $1`,
    )
    expect(statuses).toEqual({ active: '120', graduated: '40' })
    // Every paisa owed or held last year is an opening balance this year.
    const [{ openings }] = await q<{ openings: string }>(
      `SELECT coalesce(sum(e.amount_paise), 0) AS openings
         FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id
         JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2027-28'
        WHERE a.school_id = $1 AND e.entry_type = 'opening_balance'`,
    )
    expect(Number(openings)).toBe(Number(owed))
    expect(Number(openings)).toBe((done.summary.duesPaise ?? 0) - (done.summary.creditPaise ?? 0))
    // Bus riders who continue keep their route.
    expect(done.summary.riders).toBeGreaterThan(0)
    // Ananya, detained in 6-B, owes last year's balance and this year's fees.
    const [account] = await q<{ opening: string; charges: string }>(
      `SELECT sum(e.amount_paise) FILTER (WHERE e.entry_type = 'opening_balance') AS opening,
              sum(e.amount_paise) FILTER (WHERE e.entry_type = 'charge') AS charges
         FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id
         JOIN academic_years y ON y.id = a.academic_year_id AND y.label = '2027-28'
        WHERE a.student_id = $1`,
      [ananya.studentId],
    )
    expect(Number(account!.opening)).toBe(ananya.carryPaise)
    expect(Number(account!.charges)).toBeGreaterThan(0)
  })

  it('a plain re-seed of the rolled-over school is refused with the way out; a reset restores 2026-27', async () => {
    await expect(loadSchool(app, platform, aarambh, { now: NOW })).rejects.toThrow(/rolled over.*--reset/)
    const started = Date.now()
    await loadSchool(app, platform, aarambh, { now: NOW, reset: true })
    console.info(`demo reset after a rollover: ${Date.now() - started} ms`)
    expect(await counts()).toEqual(seeded)
    const years = await q<{ label: string; is_current: boolean; archived: boolean }>(
      `SELECT label, is_current, archived_at IS NOT NULL AS archived FROM academic_years WHERE school_id = $1 ORDER BY label DESC LIMIT 1`,
    )
    expect(years).toEqual([{ label: '2026-27', is_current: true, archived: false }])
    expect(await q(`SELECT 1 FROM students WHERE school_id = $1 AND status <> 'active'`)).toEqual([])
    // And it can be rolled over again from the start.
    const again = await asAdmin((scope) => prepareNextYear(scope, clock, { copyTimetable: false }, actor()))
    expect(again).toMatchObject({ yearCreated: true, sectionsAdded: 32, timetableLessonsAdded: 0 })
  })
})
