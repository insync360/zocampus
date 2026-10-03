// Attendance registers (Prompt 13; PRD ATT-1, ATT-2, ATT-3), end to end against Postgres: opening a register with its
// pre-fill, submitting once (a second submission is refused, a resend replays), the offline phone's queue resending
// the same submission three times, corrections with a reason and their audit, scope, and history.
//
// School A (people harness): section 1-A is the teacher's (T-001), 2-A the other teacher's; two students in each. The
// clock is fixed at 2 October 2026, 10:00 IST.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiOpenRegister, ApiRegister, ApiRegisterSummary, MarkStatus } from '@shared/attendance'
import type { Page } from '@shared/people'
import { createDatabase } from '../../db/pool'
import { withSchool } from '../../db/school-scope'
import { openRegister, registerSection } from '../../attendance/registers'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
let roster: { own: string[]; other: string[] }

beforeAll(async () => {
  p = await createPeopleHarness()
  const rosterOf = async (sectionId: string) =>
    (
      await p.h.db.pool.query<{ id: string }>(
        `SELECT student_id AS id FROM enrolments WHERE section_id = $1 AND status = 'active' ORDER BY roll_no`,
        [sectionId],
      )
    ).rows.map((r) => r.id)
  roster = { own: await rosterOf(p.sections.own), other: await rosterOf(p.sections.other) }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const REGISTERS = '/api/v1/attendance/registers'
const openUrl = (sectionId: string, date: string, period?: number) =>
  `${REGISTERS}/open?sectionId=${sectionId}&date=${date}${period ? `&period=${period}` : ''}`

function body(sectionId: string, date: string, statuses: MarkStatus[], period: number | null = null) {
  const ids = sectionId === p.sections.own ? roster.own : roster.other
  return {
    sectionId,
    date,
    period,
    marks: ids.map((studentId, i) => ({ studentId, status: statuses[i] ?? 'present' })),
  }
}

async function count(sql: string, params: unknown[]) {
  return (await p.h.db.pool.query<{ n: number }>(sql, params)).rows[0]!.n
}

const registersAt = (sectionId: string, date: string) =>
  count(
    'SELECT count(*)::int AS n FROM attendance_registers WHERE school_id = $1 AND section_id = $2 AND register_date = $3',
    [p.h.a.id, sectionId, date],
  )

async function auditFor(entityId: string) {
  const { rows } = await p.h.db.pool.query(
    `SELECT action, entity_type, before, after FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`,
    [entityId],
  )
  return rows
}

describe('opening a register (ATT-2)', () => {
  it('a new morning register: the roster in roll order, nobody marked yet, everyone starts present', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.get<ApiOpenRegister>(openUrl(p.sections.own, '2026-09-01'))
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.register).toBeNull()
    expect(r.body.morning).toBeNull()
    expect(r.body.section).toMatchObject({ id: p.sections.own, label: '1-A' })
    expect(r.body.roster.map((s) => s.id)).toEqual(roster.own)
    expect(r.body.prefill).toEqual(roster.own.map((studentId) => ({ studentId, status: 'present', source: 'default' })))
  })

  it("a period register starts from the morning's absences and leave", async () => {
    const teacher = await p.as('teacher')
    const morning = await teacher.post(REGISTERS, body(p.sections.own, '2026-09-02', ['absent', 'leave']), {
      headers: { 'idempotency-key': p.key() },
    })
    expect(morning.status, JSON.stringify(morning.body)).toBe(201)
    const r = await teacher.get<ApiOpenRegister>(openUrl(p.sections.own, '2026-09-02', 1))
    expect(r.status).toBe(200)
    expect(r.body.morning?.marks).toHaveLength(2)
    expect(r.body.prefill).toEqual([
      { studentId: roster.own[0], status: 'absent', source: 'morning' },
      { studentId: roster.own[1], status: 'leave', source: 'morning' },
    ])
  })

  it('approved leave starts as leave, over a morning absence (the leave source Prompt 14 fills)', async () => {
    const app = createDatabase(p.h.db.appPool)
    const opened = await withSchool(app, p.h.a.id, async (scope) => {
      const section = (await registerSection(scope, p.sections.own))!
      return openRegister(scope, section, '2026-09-02', 2, async (_scope, ids, date) => {
        expect(date).toBe('2026-09-02')
        expect(ids).toEqual(roster.own)
        return [{ studentId: roster.own[0]!, reason: 'Family function', note: null }]
      })
    })
    expect(opened.prefill.map((r) => [r.status, r.source])).toEqual([
      ['leave', 'leave'],
      ['leave', 'morning'],
    ])
    expect(opened.leave).toEqual([{ studentId: roster.own[0], reason: 'Family function', note: null }])
  })

  it('a submitted register opens with its own marks', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.get<ApiOpenRegister>(openUrl(p.sections.own, '2026-09-02'))
    expect(r.body.register?.marks).toHaveLength(2)
    expect(r.body.prefill.map((x) => [x.status, x.source])).toEqual([
      ['absent', 'register'],
      ['leave', 'register'],
    ])
  })
})

describe('submitting (ATT-1)', () => {
  it('stores one mark per student, with who and when, and audits it', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.post<ApiRegister>(REGISTERS, body(p.sections.own, '2026-09-03', ['present', 'late']), {
      headers: { 'idempotency-key': p.key() },
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      date: '2026-09-03',
      period: null,
      markedAt: '10:00',
      markedBy: { staffId: p.staffIds.teacher },
      counts: { total: 2, present: 2, late: 1, absent: 0, leave: 0, halfday: 0 },
      corrections: 0,
    })
    expect(r.body.marks).toHaveLength(2)
    const entries = await auditFor(r.body.id)
    expect(entries).toEqual([
      expect.objectContaining({
        action: 'attendance.submit',
        entity_type: 'attendance_register',
        before: null,
        after: expect.objectContaining({ section: '1-A', registerDate: '2026-09-03', total: 2, late: 1 }),
      }),
    ])
  })

  it('a register is submitted once: a second submission (another key, another person) gets 409 and who did it', async () => {
    const teacher = await p.as('teacher')
    const admin = await p.as('admin')
    const first = await teacher.post<ApiRegister>(REGISTERS, body(p.sections.own, '2026-09-04', ['absent']), {
      headers: { 'idempotency-key': p.key() },
    })
    expect(first.status).toBe(201)
    for (const [who, browser] of [
      ['teacher', teacher],
      ['admin', admin],
    ] as const) {
      const again = await browser.post(REGISTERS, body(p.sections.own, '2026-09-04', ['present']), {
        headers: { 'idempotency-key': p.key() },
      })
      expect(again.status, who).toBe(409)
      expect(again.body).toMatchObject({
        error: {
          code: 'conflict',
          details: { reason: 'already_submitted', registerId: first.body.id, markedAt: '10:00' },
        },
      })
    }
    expect(await registersAt(p.sections.own, '2026-09-04')).toBe(1)
    const marks = await p.h.db.pool.query(
      `SELECT status FROM attendance_marks WHERE register_id = $1 ORDER BY status`,
      [first.body.id],
    )
    expect(marks.rows.map((m) => m.status)).toEqual(['absent', 'present'])
  })

  it('two submissions at once: exactly one wins', async () => {
    const [teacher, admin] = [await p.as('teacher'), await p.as('admin')]
    const results = await Promise.all([
      teacher.post(REGISTERS, body(p.sections.own, '2026-09-05', ['absent']), {
        headers: { 'idempotency-key': p.key() },
      }),
      admin.post(REGISTERS, body(p.sections.own, '2026-09-05', ['late']), { headers: { 'idempotency-key': p.key() } }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([201, 409])
    expect(await registersAt(p.sections.own, '2026-09-05')).toBe(1)
  })

  it('an offline submission replayed three times creates one register (the queue resends the same key)', async () => {
    const teacher = await p.as('teacher')
    const key = p.key()
    const queued = body(p.sections.own, '2026-09-07', ['absent', 'present'])
    const send = () => teacher.post<ApiRegister>(REGISTERS, queued, { headers: { 'idempotency-key': key } })
    // The phone sends, loses the answer, and sends again on reconnect and on the next open.
    const replies = [await send(), await send(), await send()]
    expect(replies.map((r) => r.status)).toEqual([201, 201, 201])
    expect(replies.slice(1).map((r) => r.headers.get('idempotent-replayed'))).toEqual(['true', 'true'])
    expect(new Set(replies.map((r) => r.body.id)).size).toBe(1)
    expect(await registersAt(p.sections.own, '2026-09-07')).toBe(1)
    expect(
      await count('SELECT count(*)::int AS n FROM attendance_marks WHERE register_id = $1', [replies[0]!.body.id]),
    ).toBe(2)
    // One audit entry: the replays ran nothing.
    expect(await auditFor(replies[0]!.body.id)).toHaveLength(1)
  })

  it('three concurrent resends of the same submission still make one register', async () => {
    const teacher = await p.as('teacher')
    const key = p.key()
    const queued = body(p.sections.own, '2026-09-08', ['late', 'late'])
    const replies = await Promise.all(
      [1, 2, 3].map(() => teacher.post<ApiRegister>(REGISTERS, queued, { headers: { 'idempotency-key': key } })),
    )
    // The first runs; the others either replay its answer or are told it is still in progress (the phone retries).
    for (const r of replies) expect([201, 409]).toContain(r.status)
    expect(replies.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1)
    expect(await registersAt(p.sections.own, '2026-09-08')).toBe(1)
    const retry = await teacher.post<ApiRegister>(REGISTERS, queued, { headers: { 'idempotency-key': key } })
    expect(retry.status).toBe(201)
    expect(await registersAt(p.sections.own, '2026-09-08')).toBe(1)
  })

  it('a resend days later, after the key store has forgotten the key, gets the same register back', async () => {
    const teacher = await p.as('teacher')
    const key = p.key()
    const queued = body(p.sections.own, '2026-09-09', ['present', 'absent'])
    const first = await teacher.post<ApiRegister>(REGISTERS, queued, { headers: { 'idempotency-key': key } })
    expect(first.status).toBe(201)
    // The 24-hour idempotency record expires (the hourly cleanup deletes it).
    await p.h.db.pool.query('DELETE FROM idempotency_keys WHERE key = $1', [key])
    const late = await teacher.post<ApiRegister>(REGISTERS, queued, { headers: { 'idempotency-key': key } })
    expect(late.status, JSON.stringify(late.body)).toBe(200)
    expect(late.body.id).toBe(first.body.id)
    expect(await registersAt(p.sections.own, '2026-09-09')).toBe(1)
    expect(await auditFor(first.body.id)).toHaveLength(1)
    // The same key can't be spent on another register.
    await p.h.db.pool.query('DELETE FROM idempotency_keys WHERE key = $1', [key])
    const other = await teacher.post(REGISTERS, body(p.sections.own, '2026-09-11', []), {
      headers: { 'idempotency-key': key },
    })
    expect(other.status).toBe(422)
    expect(await registersAt(p.sections.own, '2026-09-11')).toBe(0)
  })

  it('refuses a register that leaves out a student, adds one from elsewhere, or marks one twice', async () => {
    const teacher = await p.as('teacher')
    const date = '2026-09-12'
    const send = (marks: { studentId: string; status: MarkStatus }[]) =>
      teacher.post(
        REGISTERS,
        { sectionId: p.sections.own, date, period: null, marks },
        {
          headers: { 'idempotency-key': p.key() },
        },
      )
    const missing = await send([{ studentId: roster.own[0]!, status: 'present' }])
    expect(missing.status).toBe(400)
    expect(missing.body).toMatchObject({ error: { details: { reason: 'roster_mismatch', missing: [roster.own[1]] } } })
    const extra = await send([
      ...roster.own.map((studentId) => ({ studentId, status: 'present' as const })),
      { studentId: roster.other[0]!, status: 'absent' },
    ])
    expect(extra.body).toMatchObject({ error: { details: { extra: [roster.other[0]] } } })
    const twice = await send(
      [...roster.own, roster.own[0]!].map((studentId) => ({ studentId, status: 'present' as const })),
    )
    expect(twice.body).toMatchObject({ error: { details: { duplicate: [roster.own[0]] } } })
    expect(await registersAt(p.sections.own, date)).toBe(0)
  })

  it("refuses a day that hasn't come, a day outside the year, and a period not in the bell schedule", async () => {
    const teacher = await p.as('teacher')
    const send = (b: ReturnType<typeof body>) => teacher.post(REGISTERS, b, { headers: { 'idempotency-key': p.key() } })
    expect((await send(body(p.sections.own, '2026-10-03', []))).status).toBe(400)
    expect((await send(body(p.sections.own, '2026-03-31', []))).status).toBe(400)
    expect((await send(body(p.sections.own, '2026-09-14', [], 3))).status).toBe(400)
    expect((await send(body(p.sections.own, '2026-09-14', [], 2))).status).toBe(201)
  })

  it('validates the body: statuses, ids, a period of 1–20 or null', async () => {
    const teacher = await p.as('teacher')
    const bad = [
      { ...body(p.sections.own, '2026-09-15', []), marks: [{ studentId: roster.own[0], status: 'holiday' }] },
      { ...body(p.sections.own, '2026-09-15', []), period: 0 },
      { ...body(p.sections.own, '2026-09-15', []), date: '2026-02-30' },
      { ...body(p.sections.own, '2026-09-15', []), sectionId: 'sec-1a' },
      { ...body(p.sections.own, '2026-09-15', []), schoolId: p.h.b.id },
    ]
    for (const b of bad) {
      const r = await teacher.post(REGISTERS, b, { headers: { 'idempotency-key': p.key() } })
      expect(r.status, JSON.stringify(b)).toBe(400)
    }
  })
})

describe('corrections (ATT-3)', () => {
  let registerId: string

  beforeAll(async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.post<ApiRegister>(REGISTERS, body(p.sections.own, '2026-10-02', ['present', 'present']), {
      headers: { 'idempotency-key': p.key() },
    })
    registerId = r.body.id
  })

  const correct = async (who: Parameters<PeopleHarness['as']>[0], b: unknown, key = p.key()) =>
    (await p.as(who)).post<ApiRegister>(`${REGISTERS}/${registerId}/corrections`, b, {
      headers: { 'idempotency-key': key },
    })

  it('changes only the named marks, records who, when, what and why, and audits it', async () => {
    const r = await correct('teacher', {
      reason: 'Student arrived late',
      marks: [
        { studentId: roster.own[0], status: 'late' },
        { studentId: roster.own[1], status: 'present' },
      ],
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.counts).toMatchObject({ present: 2, late: 1 })
    expect(r.body.corrections).toBe(1)
    expect(r.body.correctionList).toEqual([
      expect.objectContaining({
        reason: 'Student arrived late',
        atTime: '10:00',
        by: expect.objectContaining({ staffId: p.staffIds.teacher }),
        changes: [{ studentId: roster.own[0], from: 'present', to: 'late' }],
      }),
    ])
    const entries = await auditFor(registerId)
    expect(entries.find((e) => e.action === 'attendance.correct')).toMatchObject({
      action: 'attendance.correct',
      before: { marks: { [roster.own[0]!]: 'present' } },
      after: { marks: { [roster.own[0]!]: 'late' }, reason: 'Student arrived late', section: '1-A' },
    })
  })

  it('needs a reason, and refuses a correction that changes nothing or names a student not on the register', async () => {
    expect((await correct('teacher', { marks: [{ studentId: roster.own[0], status: 'absent' }] })).status).toBe(400)
    expect(
      (await correct('teacher', { reason: '   ', marks: [{ studentId: roster.own[0], status: 'absent' }] })).status,
    ).toBe(400)
    const same = await correct('teacher', { reason: 'Other', marks: [{ studentId: roster.own[0], status: 'late' }] })
    expect(same.status).toBe(400)
    const stranger = await correct('teacher', {
      reason: 'Other',
      marks: [{ studentId: roster.other[0], status: 'absent' }],
    })
    expect(stranger.status).toBe(400)
    expect(
      await count('SELECT count(*)::int AS n FROM attendance_corrections WHERE register_id = $1', [registerId]),
    ).toBe(1)
  })

  it('a resent correction (same key) is applied once', async () => {
    const key = p.key()
    const b = { reason: 'Marked wrongly', marks: [{ studentId: roster.own[1], status: 'absent' }] }
    const first = await correct('teacher', b, key)
    const again = await correct('teacher', b, key)
    expect([first.status, again.status]).toEqual([200, 200])
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(
      await count('SELECT count(*)::int AS n FROM attendance_corrections WHERE register_id = $1', [registerId]),
    ).toBe(2)
  })

  it('another teacher, a parent and another school cannot correct it', async () => {
    const b = { reason: 'Other', marks: [{ studentId: roster.own[0], status: 'present' }] }
    expect((await correct('otherTeacher', b)).status).toBe(403)
    const parent = await p.asParent()
    expect(
      (await parent.post(`${REGISTERS}/${registerId}/corrections`, b, { headers: { 'idempotency-key': p.key() } }))
        .status,
    ).toBe(403)
    expect((await correct('adminB', b)).status).toBe(404)
    expect(
      await count('SELECT count(*)::int AS n FROM attendance_corrections WHERE register_id = $1', [registerId]),
    ).toBe(2)
  })

  it('the admin can correct any register of the school', async () => {
    const r = await correct('admin', { reason: 'Other', marks: [{ studentId: roster.own[0], status: 'present' }] })
    expect(r.status).toBe(200)
    // The clock is fixed, so the corrections share a time: find the admin's.
    expect(r.body.correctionList.map((k) => k.by.staffId)).toContain(p.staffIds.admin)
    expect(r.body.corrections).toBe(3)
  })

  it('a register from an earlier day is locked for the teacher (the admin may still correct it)', async () => {
    // 4 September: the teacher's own section, submitted by her earlier in this file (today is 2 October).
    const { rows } = await p.h.db.pool.query<{ id: string }>(
      `SELECT id FROM attendance_registers WHERE section_id = $1 AND register_date = '2026-09-04' AND period IS NULL`,
      [p.sections.own],
    )
    const past = rows[0]!.id
    const b = { reason: 'Marked wrongly', marks: [{ studentId: roster.own[1], status: 'late' }] }
    const teacher = await p.as('teacher')
    const refused = await teacher.post(`${REGISTERS}/${past}/corrections`, b, {
      headers: { 'idempotency-key': p.key() },
    })
    expect(refused.status).toBe(403)
    expect(await count('SELECT count(*)::int AS n FROM attendance_corrections WHERE register_id = $1', [past])).toBe(0)
    const admin = await p.as('admin')
    const fixed = await admin.post(`${REGISTERS}/${past}/corrections`, b, { headers: { 'idempotency-key': p.key() } })
    expect(fixed.status).toBe(200)
  })
})

describe('scope', () => {
  it("a teacher can't open, submit or read another teacher's section (403 whether or not it exists)", async () => {
    const teacher = await p.as('teacher')
    expect((await teacher.get(openUrl(p.sections.other, '2026-10-02'))).status).toBe(403)
    const submit = await teacher.post(REGISTERS, body(p.sections.other, '2026-10-02', []), {
      headers: { 'idempotency-key': p.key() },
    })
    expect(submit.status).toBe(403)
    expect(await registersAt(p.sections.other, '2026-10-02')).toBe(0)
    expect((await teacher.get(openUrl('0192f000-0000-7000-8000-00000000dead', '2026-10-02'))).status).toBe(403)
    expect((await teacher.get(`${REGISTERS}/0192f000-0000-7000-8000-00000000dead`)).status).toBe(403)

    const other = await p.as('otherTeacher')
    const theirs = await other.post<ApiRegister>(REGISTERS, body(p.sections.other, '2026-10-02', []), {
      headers: { 'idempotency-key': p.key() },
    })
    expect(theirs.status).toBe(201)
    expect((await teacher.get(`${REGISTERS}/${theirs.body.id}`)).status).toBe(403)
    const list = await teacher.get<Page<ApiRegisterSummary>>(`${REGISTERS}?from=2026-10-02`)
    expect(list.body.items.map((r) => r.section.id)).not.toContain(p.sections.other)
  })

  it('a register a teacher submitted outside her sections is hers to read and correct (her own period)', async () => {
    // A period register in 2-A that the teacher took (a period she teaches there), written as the seed writes the
    // demo's P2 9-B and P3 8-A: until Prompt 12's subject assignments, her sections are her class-teacher sections.
    const { rows } = await p.h.db.pool.query<{ id: string }>(
      `INSERT INTO attendance_registers (id, school_id, section_id, register_date, period, submitted_by_staff_id,
                                         submitted_by_name, submitted_at)
       VALUES ('0192f000-0000-7000-8000-00000000a201', $1, $2, '2026-10-02', 1, $3, 'The teacher', now())
       RETURNING id`,
      [p.h.a.id, p.sections.other, p.staffIds.teacher],
    )
    const id = rows[0]!.id
    await p.h.db.pool.query(
      `INSERT INTO attendance_marks (school_id, register_id, student_id, status)
       SELECT $1, $2, unnest($3::uuid[]), 'present'`,
      [p.h.a.id, id, roster.other],
    )
    const teacher = await p.as('teacher')
    expect((await teacher.get(`${REGISTERS}/${id}`)).status).toBe(200)
    expect((await teacher.get(openUrl(p.sections.other, '2026-10-02', 1))).status).toBe(200)
    const list = await teacher.get<Page<ApiRegisterSummary>>(`${REGISTERS}?from=2026-10-02`)
    expect(list.body.items.map((r) => r.id)).toContain(id)
    const fix = await teacher.post(
      `${REGISTERS}/${id}/corrections`,
      { reason: 'Marked wrongly', marks: [{ studentId: roster.other[0], status: 'absent' }] },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(fix.status, JSON.stringify(fix.body)).toBe(200)
    // The section's other registers (the other teacher's morning register that day) stay out of reach.
    expect((await teacher.get(openUrl(p.sections.other, '2026-10-02'))).status).toBe(403)
  })

  it('a parent has no registers (Prompt 14 shows them their children’s days)', async () => {
    const parent = await p.asParent()
    expect((await parent.get(openUrl(p.sections.own, '2026-09-03'))).status).toBe(403)
    const list = await parent.get<Page<ApiRegisterSummary>>(`${REGISTERS}?from=2026-09-01&to=2026-09-30`)
    expect(list.status).toBe(200)
    expect(list.body.items).toEqual([])
  })

  it("roles without attendance (the accountant) can't read registers at all", async () => {
    const accountant = await p.as('accountant')
    expect((await accountant.get(`${REGISTERS}?from=2026-09-01`)).status).toBe(403)
  })
})

describe('scope from the timetable (Prompt 12)', () => {
  // Today is Friday 2 October 2026. The teacher (class teacher of 1-A) teaches 2-A periods 2 and 3 on Fridays; the
  // other teacher (class teacher of 2-A) teaches 2-A period 1 on Wednesdays, which the teacher covers on Wed 23 Sep.
  let yearId: string
  let subjectId: string

  beforeAll(async () => {
    const a = p.h.a.id
    const one = async (sql: string) => (await p.h.db.pool.query<{ id: string }>(sql, [a])).rows[0]!.id
    yearId = await one('SELECT id FROM academic_years WHERE school_id = $1 AND is_current')
    subjectId = await one('SELECT id FROM subjects WHERE school_id = $1 ORDER BY code LIMIT 1')
    await p.h.db.pool.query(
      `INSERT INTO timetable_slots (id, school_id, academic_year_id, section_id, day, period, subject_id, teacher_id)
       VALUES ('0192f000-0000-7000-8000-00000000b001', $1, $2, $3, 5, 2, $4, $5),
              ('0192f000-0000-7000-8000-00000000b005', $1, $2, $3, 5, 3, $4, $5),
              ('0192f000-0000-7000-8000-00000000b002', $1, $2, $3, 3, 1, $4, $6)`,
      [a, yearId, p.sections.other, subjectId, p.staffIds.teacher, p.staffIds.otherTeacher],
    )
    await p.h.db.pool.query(
      `INSERT INTO substitutions (id, school_id, academic_year_id, on_date, section_id, period, subject_id,
                                  absent_teacher_id, substitute_id, assigned_at)
       VALUES ('0192f000-0000-7000-8000-00000000b003', $1, $2, '2026-09-23', $3, 1, $4, $5, $6, now()),
              ('0192f000-0000-7000-8000-00000000b006', $1, $2, '2026-09-16', $3, 1, $4, $5, $6, now()),
              ('0192f000-0000-7000-8000-00000000b004', $1, $2, '2026-10-02', $3, 3, $4, $6, $5, now())`,
      [a, yearId, p.sections.other, subjectId, p.staffIds.otherTeacher, p.staffIds.teacher],
    )
  })

  const submit = async (who: Parameters<PeopleHarness['as']>[0], date: string, period: number | null) =>
    (await p.as(who)).post<ApiRegister>(REGISTERS, body(p.sections.other, date, [], period), {
      headers: { 'idempotency-key': p.key() },
    })

  it('she marks a period she teaches by the timetable, today, and sees the morning carry-over', async () => {
    const open = await (await p.as('teacher')).get<ApiOpenRegister>(openUrl(p.sections.other, '2026-10-02', 2))
    expect(open.status).toBe(200)
    // The other teacher's morning register for 2-A today (scope tests) carries into hers.
    expect(open.body.morning).not.toBeNull()
    const r = await submit('teacher', '2026-10-02', 2)
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect((await (await p.as('teacher')).get(`${REGISTERS}/${r.body.id}`)).status).toBe(200)
  })

  it('not her lesson on an earlier week (the timetable has no history), another weekday, or another period', async () => {
    expect((await submit('teacher', '2026-09-25', 2)).status).toBe(403) // last Friday
    expect((await submit('teacher', '2026-10-01', 2)).status).toBe(403) // a Thursday
    expect((await submit('teacher', '2026-10-02', 4)).status).toBe(403)
    expect(await registersAt(p.sections.other, '2026-09-25')).toBe(0)
  })

  it("reading a period of a section she teaches but doesn't take: no morning marks", async () => {
    const open = await (await p.as('teacher')).get<ApiOpenRegister>(openUrl(p.sections.other, '2026-10-02', 4))
    expect(open.status).toBe(200)
    expect(open.body.morning).toBeNull()
    expect(open.body.prefill.every((x) => x.source !== 'morning')).toBe(true)
  })

  it('she marks a period she covers, only on that date, and it shows in her list', async () => {
    expect((await submit('teacher', '2026-09-16', 1)).status).toBe(201)
    const covered = await p.as('admin')
    // Someone else marks the covered period: it still shows in her registers.
    expect(
      (
        await covered.post(REGISTERS, body(p.sections.other, '2026-09-23', [], 1), {
          headers: { 'idempotency-key': p.key() },
        })
      ).status,
    ).toBe(201)
    const list = await (await p.as('teacher')).get<Page<ApiRegisterSummary>>(`${REGISTERS}?from=2026-09-23`)
    expect(list.body.items.some((x) => x.section.id === p.sections.other && x.period === 1)).toBe(true)
    // A week later, without cover: the other teacher's lesson.
    expect((await submit('teacher', '2026-09-30', 1)).status).toBe(403)
  })

  it('not her own lesson on a day someone covers it for her', async () => {
    expect((await submit('teacher', '2026-10-02', 3)).status).toBe(403)
  })

  it('the morning register stays with the class teacher', async () => {
    expect((await submit('teacher', '2026-10-02', null)).status).toBe(403)
    expect((await (await p.as('teacher')).get(openUrl(p.sections.other, '2026-10-02'))).status).toBe(403)
  })
})

describe("the server's date", () => {
  it("GET /me says what day it is in India, by the server's clock", async () => {
    const me = await (await p.as('teacher')).get<{ today: string; now: string }>('/api/v1/me')
    expect(me.body.today).toBe('2026-10-02')
    expect(me.body.now).toBe('2026-10-02T04:30:00.000Z')
  })
})

describe('history', () => {
  it("lists the caller's registers newest first, with counts, filtered by section and dates", async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.get<Page<ApiRegisterSummary>>(`${REGISTERS}?from=2026-09-01&to=2026-09-09&limit=500`)
    expect(r.status).toBe(200)
    const dates = r.body.items.map((x) => x.date)
    expect(dates).toEqual([...dates].sort().reverse())
    expect(r.body.items.every((x) => x.section.id === p.sections.own)).toBe(true)
    const day = r.body.items.find((x) => x.date === '2026-09-04')
    expect(day).toMatchObject({
      counts: { total: 2, absent: 1, present: 1 },
      markedBy: { staffId: p.staffIds.teacher },
    })
    const admin = await p.as('admin')
    const all = await admin.get<Page<ApiRegisterSummary>>(`${REGISTERS}?from=2026-10-02&sectionId=${p.sections.other}`)
    expect(all.body.items.every((x) => x.section.id === p.sections.other)).toBe(true)
    expect(all.body.total).toBeGreaterThanOrEqual(2)
  })

  it('pages, and refuses a range that runs backwards or is too long', async () => {
    const teacher = await p.as('teacher')
    const page = await teacher.get<Page<ApiRegisterSummary>>(
      `${REGISTERS}?from=2026-09-01&to=2026-09-30&limit=2&page=2`,
    )
    expect(page.body).toMatchObject({ page: 2, limit: 2 })
    expect(page.body.items).toHaveLength(2)
    expect((await teacher.get(`${REGISTERS}?from=2026-09-10&to=2026-09-01`)).status).toBe(400)
    expect((await teacher.get(`${REGISTERS}?from=2025-01-01&to=2026-09-01`)).status).toBe(400)
  })

  it("school B sees none of school A's registers", async () => {
    const adminB = await p.as('adminB')
    const list = await adminB.get<Page<ApiRegisterSummary>>(`${REGISTERS}?from=2026-09-01&to=2026-09-30`)
    expect(list.body.items).toEqual([])
    expect((await adminB.get(openUrl(p.sections.own, '2026-09-03'))).status).toBe(404)
    const submit = await adminB.post(REGISTERS, body(p.sections.own, '2026-09-18', []), {
      headers: { 'idempotency-key': p.key() },
    })
    expect(submit.status).toBe(404)
    expect(await registersAt(p.sections.own, '2026-09-18')).toBe(0)
  })
})
