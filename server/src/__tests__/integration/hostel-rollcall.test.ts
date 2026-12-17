// The night roll call (Hostel, Task 10), end to end against Postgres: the warden of building 1 reads and takes its
// roll call and nothing of building 2's; a boarder on approved leave shows onLeave and is never stored absent (no
// notice); "Away with permission" needs a note; submitting with an absent boarder tells each parent account once, and
// neither a replay nor a resend does it again; the window closes at 06:00 IST, except for marks an offline phone
// recorded before it (a late sync, bounded, never over an admin correction, never over a newer mark); the admin
// corrects with a reason (audited); the overview; a boarder split across two stays the same day is listed once; a
// warden removed from the building gets 403 on a replay; school B never reaches school A's roll call.
//
// School A (people harness) has four students. Both buildings are for anyone. The test clock starts at 10:00 IST on
// Friday 2 October 2026: the boarders are allotted that day, so the nights of 2 and 3 October have them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiAllotment, ApiAllotmentList, ApiHostelBuilding } from '@shared/hostel'
import type { ApiRollcall, ApiRollcallSummary, ApiRollcallWrite } from '@shared/hostel-rollcall'
import { seedSchoolUsers } from '../../db/seed/users'
import { uuidv7 } from '../../lib/uuid'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness } from './people-harness'

let p: PeopleHarness
const H = '/api/v1/hostel'
const R = `${H}/rollcalls`
const NIGHT = '2026-10-02'
const NEXT = '2026-10-03'
const warden = { staffId: '', email: 'warden.rollcall@people.example' }
type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

/** School A's students: the phoneA guardian's child (absent), one on leave, one present, one in building 2. */
const kids = { absent: '', leave: '', present: '', other: '' }
let b1: ApiHostelBuilding
let b2: ApiHostelBuilding

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const ist = (local: string) => `${local}+05:30`
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
const at = (local: string) => {
  p.h.runtime.clock.set(ist(local))
  // A jump of hours outlives the web sessions: everyone signs in again.
  p.signInAgain()
  wardenJar = undefined
}

async function building(name: string): Promise<ApiHostelBuilding> {
  const admin = await p.as('admin')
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

const bed = (b: ApiHostelBuilding, number: string, label: string) =>
  b.floors
    .flatMap((f) => f.rooms)
    .find((r) => r.number === number)!
    .beds.find((x) => x.label === label)!.id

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

async function allot(studentId: string, bedId: string) {
  const admin = await p.as('admin')
  const r = await admin.request<ApiAllotment>(
    'POST',
    `${H}/allotments`,
    { studentId, bedId, charge: { amountPaise: 0, dueOn: '2026-10-02' } },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

type Mark = { studentId: string; mark: 'present' | 'absent' | 'away_permitted'; note?: string }
async function put(
  night: string,
  marks: Mark[],
  opts: { submit?: boolean; clientId?: string; recordedAt?: string; headers?: { 'idempotency-key': string } } = {},
  buildingId = b1.id,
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

const boarders = (r: ApiRollcall) => r.floors.flatMap((f) => f.boarders)
const markOf = (r: ApiRollcall, studentId: string) => boarders(r).find((b) => b.studentId === studentId)
const notices = async (studentId: string) =>
  q<{ user_id: string; title_vars: Record<string, string>; link: string; module: string; dedupe_key: string }>(
    `SELECT user_id, title_vars, link, module, dedupe_key FROM notifications
      WHERE school_id = $1 AND title_key = 'notice.hostelAbsent' AND params ->> 'studentId' = $2 ORDER BY id`,
    [p.h.a.id, studentId],
  )
const storedMarks = async (night: string) =>
  Object.fromEntries(
    (
      await q<{ student_id: string; mark: string }>(
        `SELECT m.student_id, m.mark FROM hostel_rollcall_marks m
           JOIN hostel_rollcalls rc ON rc.id = m.rollcall_id
          WHERE rc.building_id = $1 AND rc.night = $2`,
        [b1.id, night],
      )
    ).map((r) => [r.student_id, r.mark]),
  )
const auditCount = async (action: string) =>
  (
    await q<{ n: number }>('SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = $2', [
      p.h.a.id,
      action,
    ])
  )[0]!.n

beforeAll(async () => {
  p = await createPeopleHarness()
  const { h } = p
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
  b1 = await building('Block One')
  b2 = await building('Block Two')
  const admin = await p.as('admin')
  expect(
    (await admin.request('PUT', `${H}/buildings/${b1.id}/wardens`, { staffIds: [warden.staffId] }, key())).status,
  ).toBe(200)
  await allot(kids.absent, bed(b1, '1', 'A'))
  await allot(kids.leave, bed(b1, '1', 'B'))
  await allot(kids.present, bed(b1, '2', 'A'))
  await allot(kids.other, bed(b2, '1', 'A'))
  // Approved student leave for 2 and 3 October: it covers both nights.
  await h.db.pool.query(
    `INSERT INTO student_leave_requests (id, school_id, student_id, from_date, to_date, reason, status, applied_by_name,
                                         applied_at, decided_by_name, decided_at)
     VALUES ($1, $2, $3, '2026-10-02', '2026-10-03', 'Family function', 'approved', 'Parent', now(), 'Teacher', now())`,
    [uuidv7(), h.a.id, kids.leave],
  )
  // The phoneA parent signs in once, so the child has a parent account to tell.
  await p.asParent()
  at('2026-10-02T21:00:00')
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('night roll call', () => {
  it('the warden of building 1 reads its boarders by floor, with leave; building 2 is 403', async () => {
    const w = await asWarden()
    const r = await w.get<ApiRollcall>(`${R}/${b1.id}/${NIGHT}`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ buildingId: b1.id, night: NIGHT, status: 'not_taken', wardenCanEdit: true })
    expect(r.body.floors.map((f) => f.name)).toEqual(['Ground'])
    expect(boarders(r.body).map((b) => [b.studentId, b.roomNumber, b.bedLabel, b.mark, b.onLeave])).toEqual([
      [kids.absent, '1', 'A', null, false],
      [kids.leave, '1', 'B', null, true],
      [kids.present, '2', 'A', null, false],
    ])
    // Only what roll call needs of a boarder.
    expect(Object.keys(boarders(r.body)[0]!).sort()).toEqual(
      ['bedLabel', 'classLabel', 'mark', 'name', 'note', 'onLeave', 'roomNumber', 'studentId'].sort(),
    )
    expect((await w.get(`${R}/${b2.id}/${NIGHT}`)).status).toBe(403)
    const other = await put(NIGHT, [{ studentId: kids.other, mark: 'present' }], {}, b2.id)
    expect(other.status).toBe(403)
    // The admin reads it too, but takes no roll call.
    const admin = await p.as('admin')
    expect((await admin.get(`${R}/${b2.id}/${NIGHT}`)).status).toBe(200)
    expect(
      (await admin.request('PUT', `${R}/${b1.id}/${NIGHT}`, { marks: [], submit: false, clientId: uuidv7() }, key()))
        .status,
    ).toBe(403)
  })

  it('"Away with permission" needs a note (422), and a student not on the list is refused', async () => {
    const bare = await put(NIGHT, [{ studentId: kids.present, mark: 'away_permitted' }])
    expect(bare.status).toBe(422)
    expect(bare.body.error.code).toBe('note_required')
    const stranger = await put(NIGHT, [{ studentId: kids.other, mark: 'present' }])
    expect(stranger.status).toBe(400)
    expect(stranger.body.error.details).toEqual({ studentIds: [kids.other] })
  })

  it('a boarder on leave marked absent is stored on_leave, and nobody is told', async () => {
    const r = await put(NIGHT, [{ studentId: kids.leave, mark: 'absent' }])
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(markOf(r.body, kids.leave)).toMatchObject({ mark: 'on_leave', onLeave: true })
    expect(r.body.status).toBe('open')
    expect(await notices(kids.leave)).toEqual([])
  })

  it('submit with one absent: one notice per parent account; a replay and a resend add none', async () => {
    const audits = await auditCount('hostel_rollcall.mark')
    const headers = key().headers
    const clientId = uuidv7()
    const marks: Mark[] = [
      { studentId: kids.absent, mark: 'absent' },
      { studentId: kids.present, mark: 'away_permitted', note: 'Weekend at home' },
    ]
    const r = await put(NIGHT, marks, { submit: true, clientId, headers })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ status: 'submitted', submittedByName: 'Warden Night', replayed: false, stale: [] })
    expect(markOf(r.body, kids.present)).toMatchObject({ mark: 'away_permitted', note: 'Weekend at home' })
    expect(await auditCount('hostel_rollcall.mark')).toBe(audits + 1)

    const accounts = await q<{ id: string }>(
      `SELECT DISTINCT u.id FROM users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.role = 'parent' AND ur.school_id = $1
         JOIN guardians g ON g.phone = u.phone AND g.school_id = $1
         JOIN student_guardians sg ON sg.guardian_id = g.id AND sg.student_id = $2`,
      [p.h.a.id, kids.absent],
    )
    expect(accounts.length).toBeGreaterThan(0)
    const sent = await notices(kids.absent)
    expect(sent.map((n) => n.user_id).sort()).toEqual(accounts.map((a) => a.id).sort())
    const [firstName] = await q<{ first_name: string }>('SELECT first_name FROM students WHERE id = $1', [kids.absent])
    expect(sent[0]).toMatchObject({
      title_vars: { firstName: firstName!.first_name, date: NIGHT },
      link: `/parent?child=${kids.absent}`,
      module: 'hos',
      dedupe_key: `hostel-absent:${NIGHT}:${kids.absent}`,
    })
    // Away with permission and on leave tell nobody.
    expect(await notices(kids.present)).toEqual([])

    // The same request again (same key): the stored answer, nothing written.
    const replay = await put(NIGHT, marks, { submit: true, clientId, headers })
    expect(replay.status).toBe(200)
    // The outbox resending it with a new key: the clientId makes it a replay.
    const resend = await put(NIGHT, marks, { submit: true, clientId })
    expect(resend.status).toBe(200)
    expect(resend.body.replayed).toBe(true)
    expect(await notices(kids.absent)).toHaveLength(sent.length)
    expect(await auditCount('hostel_rollcall.mark')).toBe(audits + 1)
    // On submit, every boarder on leave is stored on_leave.
    expect(await storedMarks(NIGHT)).toEqual({
      [kids.absent]: 'absent',
      [kids.leave]: 'on_leave',
      [kids.present]: 'away_permitted',
    })
  })

  it('the overview: each building taken or not, counts and absentees; a warden sees their own', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)
    expect(r.status).toBe(200)
    const one = r.body.buildings.find((b) => b.buildingId === b1.id)!
    expect(one).toMatchObject({
      status: 'submitted',
      counts: { boarders: 3, present: 0, absent: 1, onLeave: 1, away: 1, unmarked: 0 },
    })
    expect(one.absentees.map((a) => a.studentId)).toEqual([kids.absent])
    expect(r.body.buildings.find((b) => b.buildingId === b2.id)).toMatchObject({ status: 'not_taken' })
    // Tonight by default.
    expect((await admin.get<ApiRollcallSummary>(R)).body.night).toBe(NIGHT)
    const w = await asWarden()
    expect((await w.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)).body.buildings.map((b) => b.buildingId)).toEqual([
      b1.id,
    ])
  })

  it('two phones out of order: an earlier-recorded mark never replaces a newer one', async () => {
    at('2026-10-02T22:00:00')
    const newer = await put(NIGHT, [{ studentId: kids.present, mark: 'present' }], {
      recordedAt: ist('2026-10-02T21:40:00'),
    })
    expect(newer.status, JSON.stringify(newer.body)).toBe(200)
    const older = await put(NIGHT, [{ studentId: kids.present, mark: 'absent' }], {
      recordedAt: ist('2026-10-02T21:20:00'),
    })
    expect(older.status).toBe(200)
    expect(older.body.stale).toEqual([kids.present])
    expect(markOf(older.body, kids.present)!.mark).toBe('present')
  })

  it('after 06:00 the warden is closed; marks recorded before it still sync (bounded)', async () => {
    at('2026-10-03T06:30:00')
    const closed = await put(NIGHT, [{ studentId: kids.present, mark: 'absent' }])
    expect(closed.status).toBe(409)
    expect(closed.body.error.code).toBe('rollcall_closed')
    const recordedLate = await put(NIGHT, [{ studentId: kids.present, mark: 'absent' }], {
      recordedAt: ist('2026-10-03T06:10:00'),
    })
    expect(recordedLate.body.error.code).toBe('rollcall_closed')
    // Recorded on the phone at 23:50 last night, synced now: taken.
    const late = await put(NIGHT, [{ studentId: kids.present, mark: 'away_permitted', note: 'Went home at 11' }], {
      recordedAt: ist('2026-10-02T23:50:00'),
    })
    expect(late.status, JSON.stringify(late.body)).toBe(200)
    expect(late.body).toMatchObject({ wardenCanEdit: false, stale: [] })
    expect(markOf(late.body, kids.present)).toMatchObject({ mark: 'away_permitted', note: 'Went home at 11' })
    // Too late: more than a day after the cutoff.
    at('2026-10-04T06:30:00')
    const tooLate = await put(NIGHT, [{ studentId: kids.present, mark: 'present' }], {
      recordedAt: ist('2026-10-02T23:55:00'),
    })
    expect(tooLate.body.error.code).toBe('rollcall_closed')
    at('2026-10-03T06:40:00')
  })

  it('the admin corrects with a reason (audited); absent → present sends nothing; a late sync can’t undo it', async () => {
    const admin = await p.as('admin')
    const noReason = await admin.request<Refusal>(
      'POST',
      `${R}/${b1.id}/${NIGHT}/correct`,
      { marks: [{ studentId: kids.absent, mark: 'present' }], reason: '' },
      key(),
    )
    expect(noReason.status).toBe(422)
    expect(noReason.body.error.code).toBe('reason_required')

    const audits = await auditCount('hostel_rollcall.correct')
    const before = (await notices(kids.absent)).length
    const fixed = await admin.request<ApiRollcall>(
      'POST',
      `${R}/${b1.id}/${NIGHT}/correct`,
      { marks: [{ studentId: kids.absent, mark: 'present' }], reason: 'Was in the sick room' },
      key(),
    )
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200)
    expect(fixed.body.corrected).toBe(true)
    expect(markOf(fixed.body, kids.absent)!.mark).toBe('present')
    expect(await auditCount('hostel_rollcall.correct')).toBe(audits + 1)
    const [entry] = await q<{ before: unknown; after: Record<string, unknown> }>(
      `SELECT before, after FROM audit_log WHERE school_id = $1 AND action = 'hostel_rollcall.correct'
        ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [p.h.a.id],
    )
    expect(entry).toMatchObject({
      before: { marks: { [kids.absent]: 'absent' } },
      after: { marks: { [kids.absent]: 'present' }, reason: 'Was in the sick room' },
    })
    expect(
      await q('SELECT before_mark, after_mark, reason FROM hostel_rollcall_corrections WHERE student_id = $1', [
        kids.absent,
      ]),
    ).toEqual([{ before_mark: 'absent', after_mark: 'present', reason: 'Was in the sick room' }])
    expect(await notices(kids.absent)).toHaveLength(before)

    // A phone that recorded "absent" last night syncs now: refused, and the correction stands.
    const late = await put(NIGHT, [{ studentId: kids.absent, mark: 'absent' }], {
      recordedAt: ist('2026-10-02T23:55:00'),
    })
    expect(late.status).toBe(409)
    expect(late.body.error.code).toBe('rollcall_corrected')
    expect((await storedMarks(NIGHT))[kids.absent]).toBe('present')

    // A correction to absent tells the family once (the night's notice already went: the dedupe holds).
    const again = await admin.request(
      'POST',
      `${R}/${b1.id}/${NIGHT}/correct`,
      { marks: [{ studentId: kids.absent, mark: 'absent' }], reason: 'Not in the sick room after all' },
      key(),
    )
    expect(again.status).toBe(200)
    expect(await notices(kids.absent)).toHaveLength(before)
  })

  it('a correction to absent on a night with no notice yet sends one', async () => {
    at('2026-10-03T21:00:00')
    const r = await put(NEXT, [{ studentId: kids.absent, mark: 'present' }], { submit: true })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const sentBefore = (await notices(kids.absent)).filter((n) => n.title_vars.date === NEXT)
    expect(sentBefore).toEqual([])
    const admin = await p.as('admin')
    const fixed = await admin.request(
      'POST',
      `${R}/${b1.id}/${NEXT}/correct`,
      { marks: [{ studentId: kids.absent, mark: 'absent' }], reason: 'Not in bed at the check' },
      key(),
    )
    expect(fixed.status).toBe(200)
    expect((await notices(kids.absent)).filter((n) => n.title_vars.date === NEXT).length).toBeGreaterThan(0)
  })

  it('a boarder moved the same day is listed once, in the new bed', async () => {
    const admin = await p.as('admin')
    const [current] = (await admin.get<ApiAllotmentList>(`${H}/students/${kids.present}/allotments`)).body.allotments
    const moved = await admin.request<ApiAllotment>(
      'POST',
      `${H}/allotments/${current!.id}/move`,
      { bedId: bed(b1, '2', 'B') },
      key(),
    )
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    const r = await admin.get<ApiRollcall>(`${R}/${b1.id}/${NEXT}`)
    const listed = boarders(r.body).filter((b) => b.studentId === kids.present)
    expect(listed.map((b) => [b.roomNumber, b.bedLabel])).toEqual([['2', 'B']])
    // The night before still shows the bed they slept in then.
    const before = await admin.get<ApiRollcall>(`${R}/${b1.id}/${NIGHT}`)
    expect(
      boarders(before.body)
        .filter((b) => b.studentId === kids.present)
        .map((b) => b.bedLabel),
    ).toEqual(['A'])
  })

  it('a warden removed from the building gets 403 on a replayed PUT', async () => {
    const headers = key().headers
    const clientId = uuidv7()
    const marks: Mark[] = [{ studentId: kids.absent, mark: 'present' }]
    expect((await put(NEXT, marks, { clientId, headers })).status).toBe(200)
    const admin = await p.as('admin')
    expect((await admin.request('PUT', `${H}/buildings/${b1.id}/wardens`, { staffIds: [] }, key())).status).toBe(200)
    const replay = await put(NEXT, marks, { clientId, headers })
    expect(replay.status).toBe(403)
    const fresh = await put(NEXT, marks)
    expect(fresh.status).toBe(403)
    expect((await (await asWarden()).get(`${R}/${b1.id}/${NEXT}`)).status).toBe(403)
  })

  it("school B never reaches school A's roll call", async () => {
    const b = await p.as('adminB')
    expect((await b.get(`${R}/${b1.id}/${NIGHT}`)).status).toBe(404)
    expect(
      (
        await b.request(
          'POST',
          `${R}/${b1.id}/${NIGHT}/correct`,
          { marks: [{ studentId: kids.absent, mark: 'present' }], reason: 'cross' },
          key(),
        )
      ).status,
    ).toBe(404)
    const summary = await b.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)
    expect(summary.status).toBe(200)
    expect(summary.body.buildings.map((x) => x.buildingId)).not.toContain(b1.id)
    expect((await storedMarks(NIGHT))[kids.absent]).toBe('absent')
  })

  it('the database keeps a roll call: no delete outside a reset, and a submitted one never reopens', async () => {
    const [rc] = await q<{ id: string }>('SELECT id FROM hostel_rollcalls WHERE building_id = $1 AND night = $2', [
      b1.id,
      NIGHT,
    ])
    await expect(
      q(`UPDATE hostel_rollcalls SET status = 'open', submitted_at = NULL WHERE id = $1`, [rc!.id]),
    ).rejects.toThrow(/stays submitted/)
    await expect(q('DELETE FROM hostel_rollcall_marks WHERE rollcall_id = $1', [rc!.id])).rejects.toThrow(
      /record of the night/,
    )
    await expect(q('DELETE FROM hostel_rollcalls WHERE id = $1', [rc!.id])).rejects.toThrow(/record of the night/)
  })
})
