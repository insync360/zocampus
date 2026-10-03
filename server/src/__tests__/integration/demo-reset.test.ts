// "Reset demo school" (Prompt 11; PLAT-8) against Postgres: the platform owner reloads Aarambh from the mock data with
// the seed's own loader; every other school is refused; it is audited; demo people with accounts keep their roles.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app'
import { createDatabase } from '../../db/pool'
import { createPlatformDatabase } from '../../db/school-scope'
import { readAarambh, TEST_SCHOOL_B } from '../../db/seed/demo'
import { demoUsers } from '../../db/seed/demo-users'
import { loadSchool, schoolIdFor } from '../../db/seed/load'
import { seedSchoolUsers } from '../../db/seed/users'
import type { DemoResetResult } from '../../platform/demo-reset'
import { settlingSends, type Harness } from './auth-harness'
import { loadImportFixture } from './leak/import-fixture'
import { createTestRuntime, createTestSchema } from './test-db'
import { idem, platformPeople, type PlatformPeople } from './platform-harness'

let h: Harness
let p: PlatformPeople
const aarambh = readAarambh()
const DEMO = schoolIdFor(aarambh.school.key)
const B = schoolIdFor(TEST_SCHOOL_B.school.key)

beforeAll(async () => {
  const db = await createTestSchema()
  const runtime = createTestRuntime(db)
  const appDb = createDatabase(db.appPool)
  const platformDb = createPlatformDatabase(db.platformPool)
  await loadSchool(appDb, platformDb, aarambh)
  await loadSchool(appDb, platformDb, TEST_SCHOOL_B)
  // Demo sign-ins, as db:seed makes them locally.
  await seedSchoolUsers(appDb, DEMO, demoUsers(aarambh, 'demo password 123'), { hasher: runtime.deps.auth.hasher })
  const app = settlingSends(createApp(runtime.deps), runtime)
  const school = { id: DEMO, subdomain: 'aarambh', name: aarambh.school.name }
  h = {
    db,
    runtime,
    app,
    appDb,
    platformDb,
    a: school,
    b: school,
    c: school,
    phoneA: '',
    phoneB: '',
    sharedPhone: '',
    async close() {
      await runtime.close()
      await db.drop()
    },
  }
  p = await platformPeople(h)
}, 180_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

const count = async (table: string, school: string) =>
  (await h.db.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE school_id = $1`, [school])).rows[0].n
const reset = (school: string, who = p.owner) =>
  who.post<DemoResetResult>(`/api/platform/schools/${school}/demo-reset`, {}, idem())

// A reload is the whole demo school in one transaction (since Prompt 16 its fee accounts and ledger too): seconds on a
// loaded machine, so a budget, not a retry.
describe('reset the demo school', { timeout: 30_000 }, () => {
  it('refuses any school but the demo school, and support', async () => {
    const before = await count('students', B)
    expect((await reset(B)).status).toBe(409)
    expect(await count('students', B)).toBe(before)
    expect((await reset(DEMO, p.support)).status).toBe(403)
  })

  it('reloads Aarambh from the mock: edits undone, extra rows gone, people relinked, audited', async () => {
    const [rahul] = aarambh.students.filter((s) => s.firstName === 'Rahul' && s.lastName === 'Sharma')
    await h.db.pool.query(`UPDATE students SET first_name = 'Changed' WHERE school_id = $1 AND admission_no = $2`, [
      DEMO,
      rahul!.admissionNo,
    ])
    await h.db.pool.query(
      `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
       SELECT gen_random_uuid(), school_id, id, '2026-11-01', '2026-11-01', 'Extra', 'school'
         FROM academic_years WHERE school_id = $1 AND is_current`,
      [DEMO],
    )
    // A committed import batch (Prompt 10): its history goes with the reload.
    await loadImportFixture(h.appDb, DEMO, p.ownerId)
    const r = await reset(DEMO)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.counts).toMatchObject({ students: 160, guardians: 299, staff: 36 })
    expect(r.body.deleted).toMatchObject({ import_batches: 1, import_rows: 1, import_records: 1 })
    expect(await count('import_batches', DEMO)).toBe(0)
    // The demo's twelve holidays (HR's list, Prompt 22) and the extra one.
    expect(r.body.deleted).toMatchObject({ students: 160, holidays: 13 })
    expect(r.body.relinkedPeople).toBe(6)
    const { rows } = await h.db.pool.query(
      `SELECT first_name FROM students WHERE school_id = $1 AND admission_no = $2`,
      [DEMO, rahul!.admissionNo],
    )
    expect(rows).toEqual([{ first_name: 'Rahul' }])
    // The seed's twelve (HR's list, Prompt 22) are back; the extra one is gone.
    expect(await count('holidays', DEMO)).toBe(12)
    expect(
      (await h.db.pool.query(`SELECT 1 FROM holidays WHERE school_id = $1 AND name = 'Extra'`, [DEMO])).rowCount,
    ).toBe(0)
    // Priya still has her teacher role and staff record.
    const { rows: roles } = await h.db.pool.query(
      `SELECT ur.role FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.school_id = $1 AND u.email LIKE 'priya%'`,
      [DEMO],
    )
    expect(roles).toEqual([{ role: 'teacher' }])
    const { rows: audit } = await h.db.pool.query(
      `SELECT actor_id::text FROM platform_audit WHERE school_id = $1 AND action = 'school.demo_reset'`,
      [DEMO],
    )
    expect(audit).toEqual([{ actor_id: p.ownerId }])
  })

  it('refuses while an import is running in the demo school', async () => {
    const { batchId } = await loadImportFixture(h.appDb, DEMO, p.ownerId)
    await h.db.pool.query(`UPDATE import_batches SET status = 'committing' WHERE id = $1`, [batchId])
    expect((await reset(DEMO)).status).toBe(409)
    await h.db.pool.query(`UPDATE import_batches SET status = 'committed' WHERE id = $1`, [batchId])
  })

  it('refuses a suspended demo school (read-only) until it is resumed', async () => {
    await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'suspended' WHERE id = $1`, [DEMO])
    try {
      expect((await reset(DEMO)).status).toBe(409)
    } finally {
      await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'live' WHERE id = $1`, [DEMO])
    }
  })
})
