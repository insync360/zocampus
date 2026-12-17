// The night roll call (Hostel, Task 10), end to end against Postgres: the warden of building 1 reads and takes its
// roll call and nothing of building 2's; a boarder on approved leave shows onLeave and is never stored absent (no
// notice); "Away with permission" needs a note; submitting with an absent boarder tells each parent account once, and
// neither a replay nor a resend does it again; the window closes at 06:00 IST, except for marks an offline phone
// recorded before it (a late sync, bounded, never over an admin correction, never over a newer mark); the admin
// corrects with a reason (audited); the overview; a boarder split across two stays the same day is listed once; a
// warden removed from the building gets 403 on a replay; school B never reaches school A's roll call.
//
// Setup and helpers: hostel-rollcall-harness.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiAllotment, ApiAllotmentList } from '@shared/hostel'
import type { ApiRollcall, ApiRollcallSummary } from '@shared/hostel-rollcall'
import { uuidv7 } from '../../lib/uuid'
import {
  at,
  asWarden,
  auditCount,
  bed,
  boarders,
  H,
  ist,
  key,
  kids,
  markOf,
  NEXT,
  NIGHT,
  notices,
  put,
  q,
  R,
  rc,
  setupRollcall,
  storedMarks,
  type Mark,
  type Refusal,
} from './hostel-rollcall-harness'

beforeAll(setupRollcall, 120_000)

afterAll(async () => {
  await rc.p?.close()
}, 30_000)

describe('night roll call', () => {
  it('the warden of building 1 reads its boarders by floor, with leave; building 2 is 403', async () => {
    const w = await asWarden()
    const r = await w.get<ApiRollcall>(`${R}/${rc.b1.id}/${NIGHT}`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ buildingId: rc.b1.id, night: NIGHT, status: 'not_taken', wardenCanEdit: true })
    expect(r.body.floors.map((f) => f.name)).toEqual(['Ground'])
    expect(boarders(r.body).map((b) => [b.studentId, b.roomNumber, b.bedLabel, b.mark, b.onLeave])).toEqual([
      [kids.absent, '1', 'A', null, false],
      [kids.leave, '1', 'B', null, true],
      [kids.present, '2', 'A', null, false],
    ])
    // Only what roll call needs of a boarder.
    expect(Object.keys(boarders(r.body)[0]!).sort()).toEqual(
      ['bedLabel', 'classLabel', 'guardian', 'mark', 'name', 'note', 'onLeave', 'roomNumber', 'studentId'].sort(),
    )
    expect((await w.get(`${R}/${rc.b2.id}/${NIGHT}`)).status).toBe(403)
    const other = await put(NIGHT, [{ studentId: kids.other, mark: 'present' }], {}, rc.b2.id)
    expect(other.status).toBe(403)
    // The admin reads it too, but takes no roll call.
    const admin = await rc.p.as('admin')
    expect((await admin.get(`${R}/${rc.b2.id}/${NIGHT}`)).status).toBe(200)
    expect(
      (await admin.request('PUT', `${R}/${rc.b1.id}/${NIGHT}`, { marks: [], submit: false, clientId: uuidv7() }, key()))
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
      [rc.p.h.a.id, kids.absent],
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
    const admin = await rc.p.as('admin')
    const r = await admin.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)
    expect(r.status).toBe(200)
    const one = r.body.buildings.find((b) => b.buildingId === rc.b1.id)!
    expect(one).toMatchObject({
      status: 'submitted',
      counts: { boarders: 3, present: 0, absent: 1, onLeave: 1, away: 1, unmarked: 0 },
    })
    expect(one.absentees.map((a) => a.studentId)).toEqual([kids.absent])
    expect(r.body.buildings.find((b) => b.buildingId === rc.b2.id)).toMatchObject({ status: 'not_taken' })
    // Tonight by default.
    expect((await admin.get<ApiRollcallSummary>(R)).body.night).toBe(NIGHT)
    const w = await asWarden()
    expect((await w.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)).body.buildings.map((b) => b.buildingId)).toEqual([
      rc.b1.id,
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
    const admin = await rc.p.as('admin')
    const noReason = await admin.request<Refusal>(
      'POST',
      `${R}/${rc.b1.id}/${NIGHT}/correct`,
      { marks: [{ studentId: kids.absent, mark: 'present' }], reason: '' },
      key(),
    )
    expect(noReason.status).toBe(422)
    expect(noReason.body.error.code).toBe('reason_required')

    const audits = await auditCount('hostel_rollcall.correct')
    const before = (await notices(kids.absent)).length
    const fixed = await admin.request<ApiRollcall>(
      'POST',
      `${R}/${rc.b1.id}/${NIGHT}/correct`,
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
      [rc.p.h.a.id],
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
      `${R}/${rc.b1.id}/${NIGHT}/correct`,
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
    const admin = await rc.p.as('admin')
    const fixed = await admin.request(
      'POST',
      `${R}/${rc.b1.id}/${NEXT}/correct`,
      { marks: [{ studentId: kids.absent, mark: 'absent' }], reason: 'Not in bed at the check' },
      key(),
    )
    expect(fixed.status).toBe(200)
    expect((await notices(kids.absent)).filter((n) => n.title_vars.date === NEXT).length).toBeGreaterThan(0)
  })

  it('a boarder moved the same day is listed once, in the new bed', async () => {
    const admin = await rc.p.as('admin')
    const [current] = (await admin.get<ApiAllotmentList>(`${H}/students/${kids.present}/allotments`)).body.allotments
    const moved = await admin.request<ApiAllotment>(
      'POST',
      `${H}/allotments/${current!.id}/move`,
      { bedId: bed(rc.b1, '2', 'B') },
      key(),
    )
    expect(moved.status, JSON.stringify(moved.body)).toBe(201)
    const r = await admin.get<ApiRollcall>(`${R}/${rc.b1.id}/${NEXT}`)
    const listed = boarders(r.body).filter((b) => b.studentId === kids.present)
    expect(listed.map((b) => [b.roomNumber, b.bedLabel])).toEqual([['2', 'B']])
    // The night before still shows the bed they slept in then.
    const before = await admin.get<ApiRollcall>(`${R}/${rc.b1.id}/${NIGHT}`)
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
    const admin = await rc.p.as('admin')
    expect((await admin.request('PUT', `${H}/buildings/${rc.b1.id}/wardens`, { staffIds: [] }, key())).status).toBe(200)
    const replay = await put(NEXT, marks, { clientId, headers })
    expect(replay.status).toBe(403)
    const fresh = await put(NEXT, marks)
    expect(fresh.status).toBe(403)
    expect((await (await asWarden()).get(`${R}/${rc.b1.id}/${NEXT}`)).status).toBe(403)
  })

  it("school B never reaches school A's roll call", async () => {
    const b = await rc.p.as('adminB')
    expect((await b.get(`${R}/${rc.b1.id}/${NIGHT}`)).status).toBe(404)
    expect(
      (
        await b.request(
          'POST',
          `${R}/${rc.b1.id}/${NIGHT}/correct`,
          { marks: [{ studentId: kids.absent, mark: 'present' }], reason: 'cross' },
          key(),
        )
      ).status,
    ).toBe(404)
    const summary = await b.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)
    expect(summary.status).toBe(200)
    expect(summary.body.buildings.map((x) => x.buildingId)).not.toContain(rc.b1.id)
    expect((await storedMarks(NIGHT))[kids.absent]).toBe('absent')
  })

  it('the database keeps a roll call: no delete outside a reset, and a submitted one never reopens', async () => {
    const [row] = await q<{ id: string }>('SELECT id FROM hostel_rollcalls WHERE building_id = $1 AND night = $2', [
      rc.b1.id,
      NIGHT,
    ])
    await expect(
      q(`UPDATE hostel_rollcalls SET status = 'open', submitted_at = NULL WHERE id = $1`, [row!.id]),
    ).rejects.toThrow(/stays submitted/)
    await expect(q('DELETE FROM hostel_rollcall_marks WHERE rollcall_id = $1', [row!.id])).rejects.toThrow(
      /record of the night/,
    )
    await expect(q('DELETE FROM hostel_rollcalls WHERE id = $1', [row!.id])).rejects.toThrow(/record of the night/)
  })
})
