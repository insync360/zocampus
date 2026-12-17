// The website's roll-call views and the parent's hostel line (Hostel, Task 12), end to end against Postgres:
//
//   - a parent reads only their own child's hostel line (building, room, bed: nothing else), 403 for another child,
//     403 for anyone on the staff, 409 with Hostel off;
//   - the night's overview names the school's "roll call expected by" time (22:00 until the admin sets another; only
//     the admin sets it, audited, an evening or night time);
//   - school-wide readers see which marks an offline phone synced after the 06:00 cutoff, and every correction with
//     its reason; the warden sees neither.
//
// Setup and helpers: hostel-rollcall-harness.ts (21:00 IST on Friday 2 October 2026 when the tests start).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiHostelChildLine, ApiRollcall, ApiRollcallSettings, ApiRollcallSummary } from '@shared/hostel-rollcall'
import {
  at,
  asWarden,
  auditCount,
  boarders,
  H,
  ist,
  key,
  kids,
  markOf,
  NIGHT,
  put,
  q,
  R,
  rc,
  setupRollcall,
  type Refusal,
} from './hostel-rollcall-harness'

beforeAll(setupRollcall, 120_000)

afterAll(async () => {
  await rc.p?.close()
}, 30_000)

const C = `${H}/children`

describe("the parent's hostel line", () => {
  it("a parent gets only their own child's building, room and bed; another child is 403", async () => {
    const parent = await rc.p.asParent()
    const own = await parent.get<ApiHostelChildLine>(`${C}/${kids.absent}`)
    expect(own.status, JSON.stringify(own.body)).toBe(200)
    expect(own.body).toEqual({ hostel: { buildingName: 'Block One', roomNumber: '1', bedLabel: 'A' } })
    // Another family's boarder, in this building or the other (the fixture's parent has at least one such).
    const mine = (
      await q<{ id: string }>(
        `SELECT sg.student_id AS id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
          WHERE g.school_id = $1 AND g.phone = $2`,
        [rc.p.h.a.id, rc.p.h.phoneA],
      )
    ).map((r) => r.id)
    const others = [kids.present, kids.other].filter((id) => !mine.includes(id))
    expect(others.length).toBeGreaterThan(0)
    for (const other of others) {
      const refused = await parent.get<Refusal>(`${C}/${other}`)
      expect(refused.status, other).toBe(403)
      expect(JSON.stringify(refused.body)).not.toContain('Block')
    }
    // A real student of school B.
    const [inB] = await q<{ id: string }>('SELECT id FROM students WHERE school_id = $1 ORDER BY id LIMIT 1', [
      rc.p.h.b.id,
    ])
    expect(inB).toBeDefined()
    expect((await parent.get(`${C}/${inB!.id}`)).status).toBe(403)
    // Not a student anywhere.
    expect((await parent.get(`${C}/01890000-0000-7000-8000-000000000000`)).status).toBe(403)
  })

  it('a child whose guardian link is removed is 403 from then on', async () => {
    const parent = await rc.p.asParent()
    const [guardian] = await q<{ id: string }>('SELECT id FROM guardians WHERE school_id = $1 AND phone = $2', [
      rc.p.h.a.id,
      rc.p.h.phoneA,
    ])
    const mine = (
      await q<{ id: string }>(
        'SELECT student_id AS id FROM student_guardians WHERE school_id = $1 AND guardian_id = $2',
        [rc.p.h.a.id, guardian!.id],
      )
    ).map((r) => r.id)
    const other = [kids.other, kids.present].find((id) => !mine.includes(id))!
    expect(other).toBeDefined()
    expect((await parent.get(`${C}/${other}`)).status).toBe(403)
    // Linked: the parent reads the child's line (building 2).
    await q(
      `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation) VALUES ($1, $2, $3, 'guardian')`,
      [rc.p.h.a.id, other, guardian!.id],
    )
    const read = await parent.get<ApiHostelChildLine>(`${C}/${other}`)
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body.hostel?.buildingName).toBeDefined()
    // The link removed: 403.
    await q('DELETE FROM student_guardians WHERE school_id = $1 AND student_id = $2 AND guardian_id = $3', [
      rc.p.h.a.id,
      other,
      guardian!.id,
    ])
    expect((await parent.get(`${C}/${other}`)).status).toBe(403)
  })

  it('staff never read it (parents only), and it is 409 with Hostel off', async () => {
    for (const person of ['admin', 'principal', 'teacher'] as const) {
      expect((await (await rc.p.as(person)).get(`${C}/${kids.absent}`)).status, person).toBe(403)
    }
    expect((await (await asWarden()).get(`${C}/${kids.absent}`)).status).toBe(403)
    await q(`UPDATE schools SET settings = jsonb_set(settings, '{modules,hos}', 'false'::jsonb) WHERE id = $1`, [
      rc.p.h.a.id,
    ])
    const off = await (await rc.p.asParent()).get<Refusal>(`${C}/${kids.absent}`)
    expect(off.status).toBe(409)
    expect(off.body.error.code).toBe('module_unavailable')
    await q(`UPDATE schools SET settings = jsonb_set(settings, '{modules,hos}', 'true'::jsonb) WHERE id = $1`, [
      rc.p.h.a.id,
    ])
  })
})

describe('"roll call expected by"', () => {
  it('is 22:00 until the admin sets another evening time (audited); nobody else sets it', async () => {
    const admin = await rc.p.as('admin')
    const before = await admin.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)
    expect(before.status, JSON.stringify(before.body)).toBe(200)
    expect(before.body.rollcallBy).toBe('22:00')
    const bad = await admin.request<Refusal>('PUT', `${H}/rollcall-settings`, { rollcallBy: '10:00' }, key())
    expect(bad.status).toBe(400)
    const audits = await auditCount('hostel_rollcall.settings')
    const set = await admin.request<ApiRollcallSettings>(
      'PUT',
      `${H}/rollcall-settings`,
      { rollcallBy: '21:30' },
      key(),
    )
    expect(set.status, JSON.stringify(set.body)).toBe(200)
    expect(set.body).toEqual({ rollcallBy: '21:30' })
    expect(await auditCount('hostel_rollcall.settings')).toBe(audits + 1)
    expect((await admin.get<ApiRollcallSummary>(`${R}?night=${NIGHT}`)).body.rollcallBy).toBe('21:30')
    // The warden reads it on their overview, but neither they nor the principal set it.
    expect((await (await asWarden()).get<ApiRollcallSummary>(R)).body.rollcallBy).toBe('21:30')
    for (const browser of [await asWarden(), await rc.p.as('principal')]) {
      expect((await browser.request('PUT', `${H}/rollcall-settings`, { rollcallBy: '23:00' }, key())).status).toBe(403)
    }
  })
})

describe('the office view of a night: synced late and the corrections', () => {
  it('a late change is synced late; a late copy of an unchanged mark and the leave filled in are not', async () => {
    // On time: a draft at 22:00 (absent, present).
    at('2026-10-02T22:00:00')
    const draft = await put(NIGHT, [
      { studentId: kids.absent, mark: 'absent' },
      { studentId: kids.present, mark: 'present' },
    ])
    expect(draft.status, JSON.stringify(draft.body)).toBe(200)
    // The phone's 22:30 marks arrive at 07:00: one changed, one the same; the submit fills in the leave.
    at('2026-10-03T07:00:00')
    const late = await put(
      NIGHT,
      [
        { studentId: kids.absent, mark: 'present' },
        { studentId: kids.present, mark: 'present' },
      ],
      { submit: true, recordedAt: ist('2026-10-02T22:30:00') },
    )
    expect(late.status, JSON.stringify(late.body)).toBe(200)
    // The unchanged copy counts as applied for the phone.
    expect(late.body.stale).toEqual([])
    // The warden's own answer carries no office fields.
    expect(boarders(late.body).some((b) => 'syncedLate' in b)).toBe(false)
    expect('corrections' in late.body).toBe(false)
    const warden = await (await asWarden()).get<ApiRollcall>(`${R}/${rc.b1.id}/${NIGHT}`)
    expect(boarders(warden.body).some((b) => 'syncedLate' in b)).toBe(false)
    expect('corrections' in warden.body).toBe(false)

    for (const person of ['admin', 'principal'] as const) {
      const office = await (await rc.p.as(person)).get<ApiRollcall>(`${R}/${rc.b1.id}/${NIGHT}`)
      expect(office.status, JSON.stringify(office.body)).toBe(200)
      expect(markOf(office.body, kids.absent)).toMatchObject({ mark: 'present', syncedLate: true })
      expect(markOf(office.body, kids.present)).toMatchObject({ mark: 'present', syncedLate: false })
      expect(markOf(office.body, kids.leave)).toMatchObject({ mark: 'on_leave', syncedLate: false })
      expect(office.body.corrections).toEqual([])
    }
    // The copy kept the on-time mark's time.
    const [kept] = await q<{ marked_at: Date }>(
      `SELECT m.marked_at FROM hostel_rollcall_marks m JOIN hostel_rollcalls r ON r.id = m.rollcall_id
        WHERE r.building_id = $1 AND r.night = $2 AND m.student_id = $3`,
      [rc.b1.id, NIGHT, kids.present],
    )
    expect(new Date(kept!.marked_at).toISOString()).toBe(new Date(ist('2026-10-02T22:00:00')).toISOString())
  })

  it('a correction shows Corrected and its history, newest first, with the reason; it is no longer synced late', async () => {
    at('2026-10-03T09:00:00')
    const admin = await rc.p.as('admin')
    const fixed = await admin.request<ApiRollcall>(
      'POST',
      `${R}/${rc.b1.id}/${NIGHT}/correct`,
      { marks: [{ studentId: kids.absent, mark: 'absent' }], reason: 'Left before lights out' },
      key(),
    )
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200)
    expect(fixed.body.corrected).toBe(true)
    expect(markOf(fixed.body, kids.absent)).toMatchObject({ mark: 'absent', syncedLate: false })
    expect(fixed.body.corrections).toEqual([
      {
        studentId: kids.absent,
        name: markOf(fixed.body, kids.absent)!.name,
        beforeMark: 'present',
        afterMark: 'absent',
        reason: 'Left before lights out',
        correctedByName: expect.any(String),
        correctedAt: new Date(ist('2026-10-03T09:00:00')).toISOString(),
      },
    ])
    const principal = await (await rc.p.as('principal')).get<ApiRollcall>(`${R}/${rc.b1.id}/${NIGHT}`)
    expect(principal.body.corrections).toEqual(fixed.body.corrections)
    const warden = await (await asWarden()).get<ApiRollcall>(`${R}/${rc.b1.id}/${NIGHT}`)
    expect(warden.body.corrected).toBe(true)
    expect('corrections' in warden.body).toBe(false)
  })
})

describe("the parent's hostel line, after leaving", () => {
  it('a child who has left the hostel has no line', async () => {
    await q(`UPDATE hostel_allotments SET to_date = '2026-10-03', end_reason = 'left_hostel' WHERE student_id = $1`, [
      kids.absent,
    ])
    const parent = await rc.p.asParent()
    expect((await parent.get<ApiHostelChildLine>(`${C}/${kids.absent}`)).body).toEqual({ hostel: null })
  })
})
