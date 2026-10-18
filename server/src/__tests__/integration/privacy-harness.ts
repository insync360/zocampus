// Shared by the privacy integration tests (Prompt 35): the people harness's schools, the Kumar family at school A
// (the parent the harness signs in), a second family there, and a few helpers.
import { expect } from 'vitest'
import { Browser, lastCode, type Harness } from './auth-harness'
import { loadAttendanceFixture } from './leak/attendance-fixture'
import { loadAuthFixture } from './leak/auth-fixture'
import { loadCircularsFixture } from './leak/circulars-fixture'
import { loadExamsFixture } from './leak/exams-fixture'
import { loadFeesFixture } from './leak/fees-fixture'
import { loadHrFixture } from './leak/hr-fixture'
import { loadImportFixture } from './leak/import-fixture'
import { pgCode } from './leak/leak-checks'
import { loadLearningFixture } from './leak/learning-fixture'
import { loadMessagingFixture } from './leak/messaging-fixture'
import { loadNotificationsFixture } from './leak/notifications-fixture'
import { loadOnboardingFixture } from './leak/onboarding-fixture'
import { loadPaymentsFixture } from './leak/payments-fixture'
import { loadPayrollFixture } from './leak/payroll-fixture'
import { loadLifecycleFixture } from './leak/lifecycle-fixture'
import { loadPrivacyFixture } from './leak/privacy-fixture'
import { loadSupportFixture, supportFixtureUser } from './leak/support-fixture'
import { loadThreadsFixture } from './leak/threads-fixture'
import { loadTimetableFixture } from './leak/timetable-fixture'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

export interface Family {
  studentId: string
  studentName: string
  admissionNo: string
  father: { id: string; name: string; phone: string }
  mother: { id: string; name: string; phone: string }
}

export interface PrivacyHarness extends PeopleHarness {
  /** The harness parent's family (the father is `asParent()`), and another family at the same school. */
  kumar: Family
  lal: Family
  /** A parent at school A by phone, signed in with a code. */
  parent(phone: string): Promise<Browser>
  one<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<T[]>
  /** POST or PUT with a fresh idempotency key. */
  write<T = Record<string, unknown>>(
    browser: Browser,
    method: 'POST' | 'PUT' | 'PATCH',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }>
  /** Uploads bytes through a signed link the API gave. */
  put(url: string, headers: Record<string, string>, body: Uint8Array): Promise<number>
  /** Downloads a signed link. */
  download(url: string): Promise<Buffer>
}

export async function createPrivacyHarness(): Promise<PrivacyHarness> {
  const p = await createPeopleHarness()
  const one = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await p.h.db.pool.query(text, values)).rows as T[]
  const familyOf = async (studentKeyOrder: number): Promise<Family> => {
    const [student] = await one<{ id: string; first_name: string; last_name: string; admission_no: string }>(
      'SELECT id, first_name, last_name, admission_no FROM students WHERE school_id = $1 ORDER BY admission_no OFFSET $2 LIMIT 1',
      [p.h.a.id, studentKeyOrder],
    )
    const guardians = await one<{ id: string; name: string; phone: string; relation: string }>(
      `SELECT g.id, g.name, g.phone, sg.relation FROM guardians g
         JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
        WHERE g.school_id = $1 AND sg.student_id = $2`,
      [p.h.a.id, student!.id],
    )
    const pick = (relation: string) => {
      const g = guardians.find((x) => x.relation === relation)!
      return { id: g.id, name: g.name, phone: g.phone }
    }
    return {
      studentId: student!.id,
      studentName: `${student!.first_name} ${student!.last_name}`,
      admissionNo: student!.admission_no,
      father: pick('father'),
      mother: pick('mother'),
    }
  }
  const kumar = await familyOf(0)
  const lal = await familyOf(1)
  // The harness's parent is the first family's father.
  expect(kumar.father.phone).toBe(p.h.phoneA)
  const jars = new Map<string, Map<string, string>>()
  return {
    ...p,
    kumar,
    lal,
    one,
    async parent(phone) {
      const browser = new Browser(p.h.app, p.h.a.subdomain)
      const known = jars.get(phone)
      if (known) {
        for (const [k, v] of known) browser.cookies.set(k, v)
        return browser
      }
      await browser.open()
      expect((await browser.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
      const r = await browser.post('/api/v1/auth/otp/verify', { phone, code: lastCode(p.h, phone) })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      jars.set(phone, new Map(browser.cookies))
      return browser
    },
    async write(browser, method, path, body) {
      const r = await browser.request(method, path, body ?? {}, { headers: { 'idempotency-key': p.key() } })
      return { status: r.status, body: r.body as never }
    },
    async put(url, headers, body) {
      return (await p.h.app.request(url, { method: 'PUT', headers, body })).status
    },
    async download(url) {
      const res = await p.h.app.request(url)
      expect(res.status).toBe(200)
      return Buffer.from(await res.arrayBuffer())
    },
  }
}

/**
 * Rows in EVERY school table for one school, loaded the way the leak suite loads them (its fixtures): the erasure and
 * offboarding tests need a school that has a little of everything. Returns the student the fixtures hang their rows
 * on (the first by id) and that student's guardians, first by id first (the fees fixture names that one as a payer).
 */
export async function loadEverything(
  h: Harness,
  schoolId: string,
  key: string,
): Promise<{ studentId: string; guardianIds: string[]; userId: string }> {
  const { userId } = await loadAuthFixture(h.appDb, schoolId, key)
  await loadImportFixture(h.appDb, schoolId, userId)
  await loadAttendanceFixture(h.appDb, schoolId, userId)
  await loadOnboardingFixture(h.db.pool, schoolId)
  await loadNotificationsFixture(h.db.pool, schoolId, userId)
  await loadTimetableFixture(h.appDb, schoolId)
  // The fees fixture takes the counter day's advisory lock shared and then exclusive in one transaction. Advisory
  // locks are per database, and every harness school has the same id in its own schema, so two test files loading it
  // at the same moment can deadlock: Postgres rolls one back whole, and it is simply loaded again.
  for (let attempt = 1; ; attempt++) {
    try {
      await loadFeesFixture(h.appDb, schoolId)
      break
    } catch (error) {
      if (pgCode(error) !== '40P01' || attempt >= 5) throw error
    }
  }
  await loadPaymentsFixture(h.appDb, schoolId)
  await loadMessagingFixture(h.db.pool, schoolId)
  await loadCircularsFixture(h.db.pool, schoolId)
  await loadLearningFixture(h.db.pool, schoolId)
  await loadExamsFixture(h.db.pool, schoolId)
  await loadThreadsFixture(h.db.pool, schoolId)
  await loadHrFixture(h.db.pool, schoolId)
  await loadPayrollFixture(h.db.pool, schoolId)
  await loadLifecycleFixture(h.db.pool, schoolId)
  await loadPrivacyFixture(h.db.pool, schoolId)
  await loadSupportFixture(h.db.pool, schoolId, await supportFixtureUser(h.db.pool), userId)
  const { rows: students } = await h.db.pool.query<{ id: string }>(
    'SELECT id FROM students WHERE school_id = $1 ORDER BY id LIMIT 1',
    [schoolId],
  )
  const { rows: guardians } = await h.db.pool.query<{ guardian_id: string }>(
    'SELECT guardian_id FROM student_guardians WHERE school_id = $1 AND student_id = $2 ORDER BY guardian_id',
    [schoolId, students[0]!.id],
  )
  return { studentId: students[0]!.id, guardianIds: guardians.map((g) => g.guardian_id), userId }
}

/** How many rows a school has in each table that has a school_id column (as the superuser, past RLS). */
export async function rowsPerTable(h: Harness, schoolId: string): Promise<Record<string, number>> {
  const { rows: tables } = await h.db.pool.query<{ table_name: string }>(
    `SELECT c.table_name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = $1 AND c.column_name = 'school_id' AND t.table_type = 'BASE TABLE' ORDER BY 1`,
    [h.db.schema],
  )
  const counts: Record<string, number> = {}
  for (const { table_name } of tables) {
    const { rows } = await h.db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "${table_name}" WHERE school_id = $1`,
      [schoolId],
    )
    counts[table_name] = rows[0]!.n
  }
  return counts
}
