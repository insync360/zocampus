// Shared setup and helpers for the night roll call tests (Hostel, Task 10): hostel-rollcall.test.ts and
// hostel-rollcall-sync.test.ts each load it in their own module scope.
//
// School A (people harness) has four students. Both buildings are for anyone. The test clock starts at 10:00 IST on
// Friday 2 October 2026: the boarders are allotted that day, so the nights of 2 and 3 October have them.
import { expect } from 'vitest'
import type { ApiAllotment, ApiHostelBuilding } from '@shared/hostel'
import type { ApiRollcall, ApiRollcallWrite } from '@shared/hostel-rollcall'
import { seedSchoolUsers } from '../../db/seed/users'
import { uuidv7 } from '../../lib/uuid'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness } from './people-harness'

/** Set by setupRollcall. */
export const rc = {} as { p: PeopleHarness; b1: ApiHostelBuilding; b2: ApiHostelBuilding }

export const H = '/api/v1/hostel'
export const R = `${H}/rollcalls`
export const NIGHT = '2026-10-02'
export const NEXT = '2026-10-03'
export const warden = { staffId: '', email: 'warden.rollcall@people.example' }
export type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

/** School A's students: the phoneA guardian's child (absent), one on leave, one present, one in building 2. */
export const kids = { absent: '', leave: '', present: '', other: '' }

export const key = () => ({ headers: { 'idempotency-key': rc.p.key() } })
export const ist = (local: string) => `${local}+05:30`
export const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await rc.p.h.db.pool.query<T>(text, params)).rows
export const at = (local: string) => {
  rc.p.h.runtime.clock.set(ist(local))
  // A jump of hours outlives the web sessions: everyone signs in again.
  rc.p.signInAgain()
  wardenJar = undefined
}

export async function building(name: string): Promise<ApiHostelBuilding> {
  const admin = await rc.p.as('admin')
  const b = await admin.request<ApiHostelBuilding>('POST', `${H}/buildings`, { name, gender: 'any' }, key())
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

export const bed = (b: ApiHostelBuilding, number: string, label: string) =>
  b.floors
    .flatMap((f) => f.rooms)
    .find((r) => r.number === number)!
    .beds.find((x) => x.label === label)!.id

let wardenJar: Map<string, string> | undefined
export async function asWarden(): Promise<Browser> {
  const browser = new Browser(rc.p.h.app, rc.p.h.a.subdomain)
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

export async function allot(studentId: string, bedId: string) {
  const admin = await rc.p.as('admin')
  const r = await admin.request<ApiAllotment>(
    'POST',
    `${H}/allotments`,
    { studentId, bedId, charge: { amountPaise: 0, dueOn: '2026-10-02' } },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

export type Mark = { studentId: string; mark: 'present' | 'absent' | 'away_permitted'; note?: string }
export async function put(
  night: string,
  marks: Mark[],
  opts: { submit?: boolean; clientId?: string; recordedAt?: string; headers?: { 'idempotency-key': string } } = {},
  buildingId = rc.b1.id,
) {
  const w = await asWarden()
  const body = {
    marks,
    submit: opts.submit ?? false,
    clientId: opts.clientId ?? uuidv7(),
    ...(opts.recordedAt ? { recordedAt: opts.recordedAt } : {}),
  }
  return w.request<ApiRollcallWrite & Refusal>('PUT', `${R}/${buildingId}/${night}`, body, {
    headers: opts.headers ?? key().headers,
  })
}

export const boarders = (r: ApiRollcall) => r.floors.flatMap((f) => f.boarders)
export const markOf = (r: ApiRollcall, studentId: string) => boarders(r).find((b) => b.studentId === studentId)
export const notices = async (studentId: string) =>
  q<{ user_id: string; title_vars: Record<string, string>; link: string; module: string; dedupe_key: string }>(
    `SELECT user_id, title_vars, link, module, dedupe_key FROM notifications
      WHERE school_id = $1 AND title_key = 'notice.hostelAbsent' AND params ->> 'studentId' = $2 ORDER BY id`,
    [rc.p.h.a.id, studentId],
  )
export const storedMarks = async (night: string) =>
  Object.fromEntries(
    (
      await q<{ student_id: string; mark: string }>(
        `SELECT m.student_id, m.mark FROM hostel_rollcall_marks m
           JOIN hostel_rollcalls rc ON rc.id = m.rollcall_id
          WHERE rc.building_id = $1 AND rc.night = $2`,
        [rc.b1.id, night],
      )
    ).map((r) => [r.student_id, r.mark]),
  )
export const auditCount = async (action: string) =>
  (
    await q<{ n: number }>('SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = $2', [
      rc.p.h.a.id,
      action,
    ])
  )[0]!.n

/** Two buildings, a warden of the first, four boarders (one on leave 2-3 Oct), the parent signed in once; 21:00 IST. */
export async function setupRollcall(): Promise<void> {
  rc.p = await createPeopleHarness()
  const { h } = rc.p
  const [child] = await q<{ id: string }>(
    `SELECT sg.student_id AS id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
      WHERE g.school_id = $1 AND g.phone = $2 ORDER BY sg.student_id LIMIT 1`,
    [h.a.id, h.phoneA],
  )
  const rest = (
    await q<{ id: string }>('SELECT id FROM students WHERE school_id = $1 AND id <> $2 ORDER BY admission_no', [
      h.a.id,
      child!.id,
    ])
  ).map((r) => r.id)
  Object.assign(kids, { absent: child!.id, leave: rest[0]!, present: rest[1]!, other: rest[2]! })
  warden.staffId = uuidv7()
  await h.db.pool.query(
    `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
     VALUES ($1, $2, 'W-201', 'Warden Night', 'non_teaching', '2026-06-01')`,
    [warden.staffId, h.a.id],
  )
  await seedSchoolUsers(
    h.appDb,
    h.a.id,
    [{ name: 'Warden Night', email: warden.email, roles: ['warden'], staffId: warden.staffId, password: PASSWORD }],
    { hasher: h.runtime.deps.auth.hasher },
  )
  for (const id of [h.a.id, h.b.id]) {
    await h.db.pool.query(
      `UPDATE schools SET settings = settings || jsonb_build_object('modules',
         coalesce(settings -> 'modules', '{}'::jsonb) || '{"hos": true}'::jsonb) WHERE id = $1`,
      [id],
    )
  }
  rc.b1 = await building('Block One')
  rc.b2 = await building('Block Two')
  const admin = await rc.p.as('admin')
  expect(
    (await admin.request('PUT', `${H}/buildings/${rc.b1.id}/wardens`, { staffIds: [warden.staffId] }, key())).status,
  ).toBe(200)
  await allot(kids.absent, bed(rc.b1, '1', 'A'))
  await allot(kids.leave, bed(rc.b1, '1', 'B'))
  await allot(kids.present, bed(rc.b1, '2', 'A'))
  await allot(kids.other, bed(rc.b2, '1', 'A'))
  // Approved student leave for 2 and 3 October: it covers both nights.
  await h.db.pool.query(
    `INSERT INTO student_leave_requests (id, school_id, student_id, from_date, to_date, reason, status, applied_by_name,
                                         applied_at, decided_by_name, decided_at)
     VALUES ($1, $2, $3, '2026-10-02', '2026-10-03', 'Family function', 'approved', 'Parent', now(), 'Teacher', now())`,
    [uuidv7(), h.a.id, kids.leave],
  )
  // The phoneA parent signs in once, so the child has a parent account to tell.
  await rc.p.asParent()
  at('2026-10-02T21:00:00')
}
