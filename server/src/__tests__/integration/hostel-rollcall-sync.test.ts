// The night roll call's edge cases (Hostel, Task 10, review fix round 1), end to end against Postgres:
//
//   - leave approved after the warden's draft: the child marked absent in the draft is stored on_leave at submit, and
//     the family gets no absence alert;
//   - a phone resending a write that already landed, after the late-sync window, gets the replay answer, not 409;
//   - a warden's mark recorded at or before the admin's correction of that boarder is not applied (named in `stale`);
//     one recorded after it is an ordinary newer mark;
//   - each boarder carries the primary guardian's name and phone, for night emergencies.
//
// Setup and helpers: hostel-rollcall-harness.ts (21:00 IST on Friday 2 October 2026 when the tests start).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiRollcall } from '@shared/hostel-rollcall'
import { uuidv7 } from '../../lib/uuid'
import {
  at,
  asWarden,
  boarders,
  ist,
  key,
  kids,
  markOf,
  NIGHT,
  notices,
  put,
  q,
  R,
  rc,
  setupRollcall,
  storedMarks,
} from './hostel-rollcall-harness'

beforeAll(setupRollcall, 120_000)

afterAll(async () => {
  await rc.p?.close()
}, 30_000)

describe('night roll call: leave, resends, corrections, guardians', () => {
  it('leave approved after a draft marked the child absent: stored on_leave at submit, and no alert', async () => {
    const draft = await put(NIGHT, [{ studentId: kids.absent, mark: 'absent' }])
    expect(draft.status, JSON.stringify(draft.body)).toBe(200)
    expect(draft.body.status).toBe('open')
    // The office approves the child's leave for that date.
    await q(
      `INSERT INTO student_leave_requests (id, school_id, student_id, from_date, to_date, reason, status,
                                           applied_by_name, applied_at, decided_by_name, decided_at)
       VALUES ($1, $2, $3, $4, $4, 'Went home', 'approved', 'Parent', now(), 'Teacher', now())`,
      [uuidv7(), rc.p.h.a.id, kids.absent, NIGHT],
    )
    // The warden submits without sending the child again.
    const sent = await put(NIGHT, [{ studentId: kids.present, mark: 'present' }], { submit: true })
    expect(sent.status, JSON.stringify(sent.body)).toBe(200)
    expect(sent.body.status).toBe('submitted')
    expect(markOf(sent.body, kids.absent)).toMatchObject({ mark: 'on_leave', onLeave: true })
    expect((await storedMarks(NIGHT))[kids.absent]).toBe('on_leave')
    expect(await notices(kids.absent)).toEqual([])
  })

  it("a warden's mark recorded at or before the admin's correction of that boarder is stale", async () => {
    at('2026-10-02T22:00:00')
    const admin = await rc.p.as('admin')
    const fixed = await admin.request<ApiRollcall>(
      'POST',
      `${R}/${rc.b1.id}/${NIGHT}/correct`,
      { marks: [{ studentId: kids.present, mark: 'absent' }], reason: 'Not in bed at the check' },
      key(),
    )
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200)
    at('2026-10-02T22:30:00')
    // Recorded on the phone at the very moment of the correction: the correction stands.
    const same = await put(NIGHT, [{ studentId: kids.present, mark: 'present' }], {
      recordedAt: ist('2026-10-02T22:00:00'),
    })
    expect(same.status, JSON.stringify(same.body)).toBe(200)
    expect(same.body.stale).toEqual([kids.present])
    expect((await storedMarks(NIGHT))[kids.present]).toBe('absent')
    // Recorded before it: the same.
    const earlier = await put(NIGHT, [{ studentId: kids.present, mark: 'present' }], {
      recordedAt: ist('2026-10-02T21:50:00'),
    })
    expect(earlier.body.stale).toEqual([kids.present])
    expect((await storedMarks(NIGHT))[kids.present]).toBe('absent')
    // Recorded after it: an ordinary newer mark.
    const later = await put(NIGHT, [{ studentId: kids.present, mark: 'present' }], {
      recordedAt: ist('2026-10-02T22:10:00'),
    })
    expect(later.body.stale).toEqual([])
    expect((await storedMarks(NIGHT))[kids.present]).toBe('present')
  })

  it('a resend of a write that landed gets the replay answer even after the late-sync window', async () => {
    const clientId = uuidv7()
    const marks = [{ studentId: kids.present, mark: 'away_permitted' as const, note: 'Gone to a cousin' }]
    const first = await put(NIGHT, marks, { clientId, recordedAt: ist('2026-10-02T22:20:00') })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.replayed).toBe(false)
    // The answer was lost; the outbox resends it two days later with a new Idempotency-Key.
    at('2026-10-04T09:00:00')
    const resend = await put(NIGHT, marks, { clientId, recordedAt: ist('2026-10-02T22:20:00') })
    expect(resend.status, JSON.stringify(resend.body)).toBe(200)
    expect(resend.body.replayed).toBe(true)
    expect(markOf(resend.body, kids.present)).toMatchObject({ mark: 'away_permitted', note: 'Gone to a cousin' })
    // A new write that late is still closed.
    const fresh = await put(NIGHT, marks, { recordedAt: ist('2026-10-02T22:25:00') })
    expect(fresh.status).toBe(409)
    expect(fresh.body.error.code).toBe('rollcall_closed')
  })

  it("each boarder carries the primary guardian's name and phone; nothing else about the student", async () => {
    const w = await asWarden()
    const r = await w.get<ApiRollcall>(`${R}/${rc.b1.id}/${NIGHT}`)
    expect(r.status).toBe(200)
    const [primary] = await q<{ name: string; phone: string }>(
      `SELECT g.name, g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
        WHERE sg.student_id = $1 ORDER BY sg.is_primary DESC, g.id LIMIT 1`,
      [kids.absent],
    )
    expect(markOf(r.body, kids.absent)!.guardian).toEqual({ name: primary!.name, phone: primary!.phone })
    expect(Object.keys(boarders(r.body)[0]!).sort()).toEqual(
      ['bedLabel', 'classLabel', 'guardian', 'mark', 'name', 'note', 'onLeave', 'roomNumber', 'studentId'].sort(),
    )
  })
})
