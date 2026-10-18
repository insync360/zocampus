// The student lifecycle (Prompt 34; PRD CORE-5), end to end against Postgres: every transition, legal and illegal,
// through the API and straight at the database; the history it leaves; transfer certificates from the gapless series;
// permissions and school isolation; and that nothing historical is rewritten.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiStudent, Page } from '@shared/people'
import type { ApiCertificate, ApiStudentLifecycle } from '@shared/student-lifecycle'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import { pgCodeOf } from '../../lib/errors'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
/** School A's four students by first name (1-A: two, 2-A: two). */
let students: Record<string, string>

const TODAY = '2026-10-02'
const rupees = (n: number) => n * 100
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

async function lifecycle(studentId: string, person: Parameters<PeopleHarness['as']>[0] = 'admin') {
  const who = await p.as(person)
  return who.get<ApiStudentLifecycle>(`/api/v1/students/${studentId}/lifecycle`)
}

async function withdraw(studentId: string, body: Record<string, unknown> = { reasonCode: 'relocation' }) {
  const admin = await p.as('admin')
  return admin.request<{ student: ApiStudent; certificate: ApiCertificate | null }>(
    'POST',
    `/api/v1/students/${studentId}/withdraw`,
    body,
    key(),
  )
}

async function newStudent(firstName: string, sectionId = p.sections.own): Promise<string> {
  const admin = await p.as('admin')
  const r = await admin.request<ApiStudent>(
    'POST',
    '/api/v1/students',
    {
      firstName,
      lastName: 'Lifecycle',
      dob: '2019-05-14',
      gender: 'F',
      sectionId,
      guardians: [{ name: `${firstName} Parent`, relation: 'mother', phone: '98450 11223' }],
    },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.id
}

const count = async (table: string, where = 'true', params: unknown[] = []) =>
  Number(
    (
      await q<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE school_id = $1 AND ${where}`, [
        p.h.a.id,
        ...params,
      ])
    )[0]!.n,
  )

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ id: string; first_name: string }>(
    `SELECT id, first_name FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [p.h.a.id],
  )
  students = Object.fromEntries(rows.map((r) => [r.first_name.toLowerCase(), r.id]))
  // Fee accounts for school A, so a certificate can be refused for dues.
  await withSchool(p.h.appDb, p.h.a.id, async (scope) => {
    const year = (await feeYear(scope))!
    const actor = { userId: null, name: 'Lifecycle Test' }
    const { rows: classes } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
    for (const c of classes) {
      await writeStructureVersion(scope, {
        yearId: year.id,
        classId: c.id,
        baseVersion: null,
        heads: [{ name: 'Tuition', category: 'tuition', amountPaise: rupees(30_000), frequency: 'termly' }],
        instalments: [
          { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
          { seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
        ],
        source: 'edit',
        actor,
      })
    }
    await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
  })
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('admission and section change', () => {
  it('an admission starts the history; a change of section adds to it and keeps the old place', async () => {
    const id = await newStudent('Admitted')
    const first = await lifecycle(id)
    expect(first.status).toBe(200)
    expect(first.body.status).toBe('active')
    expect(first.body.events.map((e) => e.kind)).toEqual(['admitted'])
    expect(first.body.events[0]).toMatchObject({
      fromStatus: null,
      toStatus: 'active',
      yearLabel: '2026-27',
      effectiveOn: TODAY,
    })
    expect(first.body.enrolments).toHaveLength(1)

    const admin = await p.as('admin')
    const moved = await admin.request('PUT', `/api/v1/students/${id}/enrolment`, { sectionId: p.sections.other }, key())
    expect(moved.status, JSON.stringify(moved.body)).toBe(200)
    const after = await lifecycle(id)
    expect(after.body.events.map((e) => e.kind)).toEqual(['section_changed', 'admitted'])
    expect(after.body.events[0]).toMatchObject({
      fromSection: '1-A',
      toSection: '2-A',
      fromStatus: 'active',
      toStatus: 'active',
    })
    // History kept: the old place is closed as transferred, never deleted or rewritten.
    expect(after.body.enrolments.map((e) => [e.label, e.status])).toEqual([
      ['2-A', 'active'],
      ['1-A', 'transferred'],
    ])
  })
})

describe('withdrawal', () => {
  it('the admin withdraws a student: status, the place closed on the last day, a dated event, the audit; nothing else touched', async () => {
    const id = students.asha!
    const ledgerBefore = await q(
      `SELECT e.* FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id WHERE a.student_id = $1 ORDER BY e.entry_no`,
      [id],
    )
    const r = await withdraw(id, { reasonCode: 'relocation', note: 'Family moving to Pune', effectiveOn: '2026-09-30' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.student).toMatchObject({ id, status: 'withdrawn', enrolment: null })
    expect(r.body.certificate).toBeNull()

    const [enrolment] = await q<{ status: string; ends_on: string }>(
      `SELECT status, ends_on::text FROM enrolments WHERE student_id = $1`,
      [id],
    )
    // The place ends the day after the last day: rosters read an enrolment's end as the first day off the register.
    expect(enrolment).toEqual({ status: 'withdrawn', ends_on: '2026-10-01' })
    const history = await lifecycle(id)
    expect(history.body.events[0]).toMatchObject({
      kind: 'withdrawn',
      effectiveOn: '2026-09-30',
      fromStatus: 'active',
      toStatus: 'withdrawn',
      reasonCode: 'relocation',
      note: 'Family moving to Pune',
      fromSection: '1-A',
      byRollover: false,
    })
    const audit = await q<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE entity_id = $1 AND action = 'student.withdraw'`,
      [id],
    )
    expect(audit).toHaveLength(1)
    expect(audit[0]!.after).toMatchObject({ status: 'withdrawn', lastDay: '2026-09-30', reason: 'relocation' })
    // The ledger is exactly as it was: a withdrawn student keeps their account and what they owe.
    expect(
      await q(
        `SELECT e.* FROM ledger_entries e JOIN fee_accounts a ON a.id = e.account_id WHERE a.student_id = $1 ORDER BY e.entry_no`,
        [id],
      ),
    ).toEqual(ledgerBefore)
    // No longer on the class's list of active students.
    const admin = await p.as('admin')
    const active = await admin.get<Page<ApiStudent>>(`/api/v1/students?sectionId=${p.sections.own}`)
    expect(active.body.items.map((s) => s.id)).not.toContain(id)
    const all = await admin.get<Page<ApiStudent>>('/api/v1/students?status=withdrawn')
    expect(all.body.items.map((s) => s.id)).toContain(id)
  })

  it('a replayed request answers the same and writes nothing more; a second withdrawal is refused', async () => {
    const id = await newStudent('Replay')
    const admin = await p.as('admin')
    const headers = key()
    const first = await admin.request('POST', `/api/v1/students/${id}/withdraw`, { reasonCode: 'other' }, headers)
    const again = await admin.request('POST', `/api/v1/students/${id}/withdraw`, { reasonCode: 'other' }, headers)
    expect(first.status).toBe(201)
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await count('student_lifecycle_events', `student_id = $2 AND kind = 'withdrawn'`, [id])).toBe(1)
    const second = await withdraw(id)
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ error: { code: 'transition_refused' } })
  })

  it('refuses a last day in the future, before the student joined, or too far back', async () => {
    const id = students.bharat!
    expect((await withdraw(id, { reasonCode: 'other', effectiveOn: '2026-10-03' })).status).toBe(400)
    expect((await withdraw(id, { reasonCode: 'other', effectiveOn: '2026-03-31' })).status).toBe(400)
    expect((await withdraw(id, { reasonCode: 'other', effectiveOn: '2026-06-01' })).status).toBe(400)
    expect((await withdraw(id, { reasonCode: 'nonsense' })).status).toBe(400)
    expect((await lifecycle(id)).body.status).toBe('active')
  })

  it('only the office withdraws: the principal, a teacher, the accountant and a parent are refused; another school gets 404', async () => {
    const id = students.bharat!
    for (const person of ['principal', 'teacher', 'accountant', 'frontOffice', 'counsellor'] as const) {
      const who = await p.as(person)
      const r = await who.request('POST', `/api/v1/students/${id}/withdraw`, { reasonCode: 'other' }, key())
      expect(r.status, person).toBe(403)
    }
    const parent = await p.asParent()
    expect(
      (await parent.request('POST', `/api/v1/students/${id}/withdraw`, { reasonCode: 'other' }, key())).status,
    ).toBe(403)
    const adminB = await p.as('adminB')
    expect(
      (await adminB.request('POST', `/api/v1/students/${id}/withdraw`, { reasonCode: 'other' }, key())).status,
    ).toBe(404)
    expect((await adminB.get(`/api/v1/students/${id}/lifecycle`)).status).toBe(404)
    expect((await lifecycle(id)).body.status).toBe('active')
  })
})

describe('transfer certificates', () => {
  it('not for a student still at the school', async () => {
    const admin = await p.as('admin')
    const r = await admin.request(
      'POST',
      `/api/v1/students/${students.bharat}/certificates`,
      { kind: 'transfer' },
      key(),
    )
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ error: { details: { reason: 'still_active' } } })
  })

  it('refused while fees are due unless the office says to issue anyway; a refusal takes no number', async () => {
    const admin = await p.as('admin')
    const before = await q(`SELECT next_value FROM number_series WHERE school_id = $1 AND kind = 'tc'`, [p.h.a.id])
    const r = await admin.request('POST', `/api/v1/students/${students.asha}/certificates`, { kind: 'transfer' }, key())
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ error: { details: { reason: 'dues', duesPaise: rupees(30_000) } } })
    expect(await q(`SELECT next_value FROM number_series WHERE school_id = $1 AND kind = 'tc'`, [p.h.a.id])).toEqual(
      before,
    )
    expect(await count('student_certificates')).toBe(0)
  })

  it('issued from stored data with the first number of the series; asking again answers with the same one', async () => {
    const admin = await p.as('admin')
    const r = await admin.request<ApiCertificate>(
      'POST',
      `/api/v1/students/${students.asha}/certificates`,
      { kind: 'transfer', allowDues: true, conduct: 'Very good', remarks: 'Good at chess' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      kind: 'transfer',
      certificateNo: 'TC/2026-27/001',
      issuedOn: TODAY,
      data: {
        school: { name: 'Auth School A', board: 'CBSE' },
        student: { name: expect.stringContaining('Asha'), admissionNo: expect.stringMatching(/^AUTH-A-/) },
        lastClass: '1-A',
        lastYear: '2026-27',
        leftOn: '2026-09-30',
        reason: 'Family is relocating',
        duesPaise: rupees(30_000),
        conduct: 'Very good',
        remarks: 'Good at chess',
      },
    })
    const again = await admin.request<ApiCertificate>(
      'POST',
      `/api/v1/students/${students.asha}/certificates`,
      { kind: 'transfer', allowDues: true },
      key(),
    )
    expect(again.status).toBe(200)
    expect(again.body.id).toBe(r.body.id)
    expect(again.body.data.conduct).toBe('Very good')
    expect(await count('student_certificates')).toBe(1)
    const [series] = await q<{ next_value: string }>(
      `SELECT next_value FROM number_series WHERE school_id = $1 AND kind = 'tc' AND financial_year = '2026-27'`,
      [p.h.a.id],
    )
    expect(Number(series!.next_value)).toBe(2)
    const audit = await q<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE entity_id = $1 AND action = 'student_certificate.issue'`,
      [r.body.id],
    )
    expect(audit).toHaveLength(1)
    expect(audit[0]!.after).toMatchObject({ certificateNo: 'TC/2026-27/001', studentId: students.asha })
    const history = (await lifecycle(students.asha!)).body
    expect(history.certificates).toEqual([
      expect.objectContaining({ id: r.body.id, certificateNo: 'TC/2026-27/001', leftOn: '2026-09-30' }),
    ])
    expect(history.certificates[0]!.eventId).toBe(history.events.find((e) => e.kind === 'withdrawn')!.id)
  })

  it('a withdrawal can issue the certificate in the same write', async () => {
    const id = await newStudent('Transfer')
    const r = await withdraw(id, { reasonCode: 'transfer', certificate: { kind: 'transfer' } })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.certificate).toMatchObject({
      certificateNo: 'TC/2026-27/002',
      data: { reason: 'Transfer to another school', duesPaise: 0 },
    })
  })

  it('numbers are gapless when several are issued at once', async () => {
    const ids = [] as string[]
    for (const name of ['Gap One', 'Gap Two', 'Gap Three', 'Gap Four', 'Gap Five']) ids.push(await newStudent(name))
    for (const id of ids) expect((await withdraw(id, { reasonCode: 'transfer' })).status).toBe(201)
    const admin = await p.as('admin')
    const replies = await Promise.all(
      ids.map((id) =>
        admin.request<ApiCertificate>('POST', `/api/v1/students/${id}/certificates`, { kind: 'transfer' }, key()),
      ),
    )
    expect(replies.map((r) => r.status)).toEqual([201, 201, 201, 201, 201])
    const seqs = (
      await q<{ seq: string }>(`SELECT seq FROM student_certificates WHERE school_id = $1 ORDER BY seq`, [p.h.a.id])
    ).map((r) => Number(r.seq))
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(new Set(replies.map((r) => r.body.certificateNo)).size).toBe(5)
  })

  it('the office, the principal and the front office read a certificate; a teacher does not; another school gets 404', async () => {
    const [{ id }] = await q<{ id: string }>(
      `SELECT id FROM student_certificates WHERE school_id = $1 ORDER BY seq LIMIT 1`,
      [p.h.a.id],
    )
    for (const person of ['admin', 'principal', 'frontOffice'] as const) {
      const r = await (await p.as(person)).get<ApiCertificate>(`/api/v1/certificates/${id}`)
      expect(r.status, person).toBe(200)
      expect(r.body.certificateNo).toBe('TC/2026-27/001')
    }
    expect((await (await p.as('teacher')).get(`/api/v1/certificates/${id}`)).status).toBe(403)
    expect((await (await p.asParent()).get(`/api/v1/certificates/${id}`)).status).toBe(403)
    expect((await (await p.as('adminB')).get(`/api/v1/certificates/${id}`)).status).toBe(404)
    // A teacher's view of the history has neither the office's words nor the certificates.
    const asTeacher = await lifecycle(students.asha!, 'teacher')
    expect(asTeacher.status).toBe(403) // Asha has no section any more: outside the teacher's classes
    const asPrincipal = await lifecycle(students.asha!, 'principal')
    expect(asPrincipal.body.events[0]!.note).toBe('Family moving to Pune')
    expect(asPrincipal.body.certificates).toHaveLength(1)
  })
})

describe('reinstatement', () => {
  it('a withdrawn student comes back into a section with a new place; the old one stays closed', async () => {
    const id = students.asha!
    const admin = await p.as('admin')
    const r = await admin.request<{ student: ApiStudent }>(
      'POST',
      `/api/v1/students/${id}/reinstate`,
      { sectionId: p.sections.other, note: 'Family returned to Mysuru' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.student).toMatchObject({ status: 'active', enrolment: { sectionId: p.sections.other } })
    const history = await lifecycle(id)
    expect(history.body.events.map((e) => e.kind).slice(0, 2)).toEqual(['reinstated', 'withdrawn'])
    expect(history.body.events[0]).toMatchObject({ fromStatus: 'withdrawn', toStatus: 'active', toSection: '2-A' })
    expect(history.body.enrolments.map((e) => [e.label, e.status, e.endsOn])).toEqual([
      ['2-A', 'active', null],
      ['1-A', 'withdrawn', '2026-10-01'],
    ])
    // The certificate issued for the earlier leaving stays as it was issued.
    expect(history.body.certificates).toHaveLength(1)
    expect(
      await q(`SELECT action FROM audit_log WHERE entity_id = $1 AND action = 'student.reinstate'`, [id]),
    ).toHaveLength(1)
  })

  it('withdrawn and reinstated on the same day: never on two registers at once', async () => {
    const id = await newStudent('Mistake')
    expect((await withdraw(id)).status).toBe(201)
    const admin = await p.as('admin')
    const back = await admin.request(
      'POST',
      `/api/v1/students/${id}/reinstate`,
      { sectionId: p.sections.other, note: 'Withdrawn by mistake' },
      key(),
    )
    expect(back.status, JSON.stringify(back.body)).toBe(201)
    const places = await q<{ status: string; starts_on: string; ends_on: string | null }>(
      `SELECT status, starts_on::text, ends_on::text FROM enrolments WHERE student_id = $1 ORDER BY created_at, id`,
      [id],
    )
    // The closed place stops where the new one begins.
    expect(places).toEqual([
      { status: 'withdrawn', starts_on: TODAY, ends_on: TODAY },
      { status: 'active', starts_on: TODAY, ends_on: null },
    ])
    const onRegister = await q<{ n: string }>(
      `SELECT count(*) AS n FROM enrolments WHERE student_id = $1 AND starts_on <= $2 AND (ends_on IS NULL OR ends_on > $2)`,
      [id, TODAY],
    )
    expect(onRegister[0]!.n).toBe('1')
  })

  it('refuses a student who is already active, and a section of another school', async () => {
    const admin = await p.as('admin')
    const active = await admin.request(
      'POST',
      `/api/v1/students/${students.asha}/reinstate`,
      { sectionId: p.sections.own, note: 'Again' },
      key(),
    )
    expect(active.status).toBe(409)
    expect(active.body).toMatchObject({ error: { code: 'transition_refused' } })
    const gone = await newStudent('Gone')
    expect((await withdraw(gone)).status).toBe(201)
    const [{ id: sectionB }] = await q<{ id: string }>(`SELECT id FROM sections WHERE school_id = $1 LIMIT 1`, [
      p.h.b.id,
    ])
    const r = await admin.request(
      'POST',
      `/api/v1/students/${gone}/reinstate`,
      { sectionId: sectionB, note: 'Wrong school' },
      key(),
    )
    expect(r.status).toBe(400)
    const teacher = await p.as('teacher')
    expect(
      (
        await teacher.request(
          'POST',
          `/api/v1/students/${gone}/reinstate`,
          { sectionId: p.sections.own, note: 'Not mine' },
          key(),
        )
      ).status,
    ).toBe(403)
  })

  it('a later leaving gets its own certificate with the next number', async () => {
    const id = students.asha!
    expect((await withdraw(id, { reasonCode: 'transfer' })).status).toBe(201)
    const admin = await p.as('admin')
    const r = await admin.request<ApiCertificate>(
      'POST',
      `/api/v1/students/${id}/certificates`,
      { kind: 'transfer', allowDues: true },
      key(),
    )
    expect(r.status).toBe(201)
    expect(r.body.certificateNo).toBe('TC/2026-27/008')
    expect(r.body.data.lastClass).toBe('2-A')
    expect((await lifecycle(id)).body.certificates).toHaveLength(2)
  })
})

describe('the student file changes status through the same transitions', () => {
  it('PATCH status writes the event; withdrawn never becomes graduated', async () => {
    const id = await newStudent('Patched')
    const admin = await p.as('admin')
    const left = await admin.request<ApiStudent>('PATCH', `/api/v1/students/${id}`, { status: 'withdrawn' }, key())
    expect(left.status, JSON.stringify(left.body)).toBe(200)
    expect(left.body.status).toBe('withdrawn')
    expect((await lifecycle(id)).body.events[0]).toMatchObject({ kind: 'withdrawn', reasonCode: 'other' })
    const illegal = await admin.request('PATCH', `/api/v1/students/${id}`, { status: 'graduated' }, key())
    expect(illegal.status).toBe(409)
    expect(illegal.body).toMatchObject({ error: { code: 'transition_refused' } })
    // Back to active needs a place in class first, as before.
    expect((await admin.request('PATCH', `/api/v1/students/${id}`, { status: 'active' }, key())).status).toBe(409)
    expect(
      (await admin.request('PUT', `/api/v1/students/${id}/enrolment`, { sectionId: p.sections.own }, key())).status,
    ).toBe(200)
    const back = await admin.request<ApiStudent>('PATCH', `/api/v1/students/${id}`, { status: 'active' }, key())
    expect(back.status, JSON.stringify(back.body)).toBe(200)
    expect((await lifecycle(id)).body.events[0]).toMatchObject({
      kind: 'reinstated',
      fromStatus: 'withdrawn',
      toStatus: 'active',
    })
    const graduated = await admin.request<ApiStudent>('PATCH', `/api/v1/students/${id}`, { status: 'graduated' }, key())
    expect(graduated.status).toBe(200)
    const [enrolment] = await q<{ status: string }>(
      `SELECT status FROM enrolments WHERE student_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [id],
    )
    expect(enrolment!.status).toBe('completed')
  })
})

describe('the database holds the state machine whoever asks', () => {
  const asSchoolA = <T>(fn: Parameters<typeof withSchool<T>>[2]) => withSchool(p.h.appDb, p.h.a.id, fn)

  it('a change of status that brings no event gets one from the database: a status never moves without its history', async () => {
    const id = await newStudent('Bare')
    await asSchoolA(({ tx }) => tx.execute(sql`UPDATE students SET status = 'withdrawn' WHERE id = ${id}`))
    const history = await lifecycle(id)
    expect(history.body.status).toBe('withdrawn')
    expect(history.body.events[0]).toMatchObject({
      kind: 'withdrawn',
      fromStatus: 'active',
      toStatus: 'withdrawn',
      reasonCode: 'other',
      byName: 'School OS',
    })
    // One event per change, and none added when the writer brought its own.
    expect(history.body.events.filter((e) => e.kind === 'withdrawn')).toHaveLength(1)
    const own = await newStudent('Own')
    expect((await withdraw(own)).status).toBe(201)
    expect((await lifecycle(own)).body.events.filter((e) => e.kind === 'withdrawn')).toHaveLength(1)
  })

  it('a transition the lifecycle does not have is refused at once', async () => {
    const [{ id }] = await q<{ id: string }>(
      `SELECT id FROM students WHERE school_id = $1 AND status = 'withdrawn' LIMIT 1`,
      [p.h.a.id],
    )
    const attempt = asSchoolA(({ tx }) => tx.execute(sql`UPDATE students SET status = 'graduated' WHERE id = ${id}`))
    await expect(attempt).rejects.toSatisfy((e) => pgCodeOf(e) === 'SL001')
  })

  it('an event must agree with its kind, and the history is append-only', async () => {
    const id = students.bharat!
    const bad = asSchoolA(({ tx, schoolId }) =>
      tx.execute(sql`
        INSERT INTO student_lifecycle_events (id, school_id, student_id, kind, effective_on, from_status, to_status, txid, created_by_name)
        VALUES (gen_random_uuid(), ${schoolId}, ${id}, 'withdrawn', '2026-10-01', 'active', 'graduated', 0, 'Test')`),
    )
    await expect(bad).rejects.toSatisfy((e) => pgCodeOf(e) === '23514')
    for (const statement of [
      sql`UPDATE student_lifecycle_events SET note = 'rewritten'`,
      sql`DELETE FROM student_lifecycle_events`,
      sql`UPDATE student_certificates SET certificate_no = 'TC/2026-27/999'`,
      sql`DELETE FROM student_certificates`,
    ]) {
      await expect(asSchoolA(({ tx }) => tx.execute(statement))).rejects.toSatisfy((e) =>
        ['23001', '42501'].includes(pgCodeOf(e) ?? ''),
      )
    }
    // Not even the owner of the tables: the triggers are for every role.
    await expect(p.h.db.pool.query(`UPDATE student_lifecycle_events SET note = 'rewritten'`)).rejects.toMatchObject({
      code: '23001',
    })
    await expect(
      p.h.db.pool.query(`DELETE FROM student_certificates WHERE school_id = $1`, [p.h.a.id]),
    ).rejects.toMatchObject({ code: '23001' })
  })

  it('a certificate can only carry the number its own transaction took', async () => {
    const [event] = await q<{ id: string; student_id: string }>(
      `SELECT e.id, e.student_id FROM student_lifecycle_events e
        WHERE e.school_id = $1 AND e.kind = 'withdrawn'
          AND NOT EXISTS (SELECT 1 FROM student_certificates c WHERE c.lifecycle_event_id = e.id) LIMIT 1`,
      [p.h.a.id],
    )
    const made = asSchoolA(({ tx, schoolId }) =>
      tx.execute(sql`
        INSERT INTO student_certificates (id, school_id, student_id, kind, financial_year, seq, certificate_no,
                                          lifecycle_event_id, issued_on, data, issued_by_name)
        VALUES (gen_random_uuid(), ${schoolId}, ${event!.student_id}, 'transfer', '2026-27', 40, 'TC/2026-27/040',
                ${event!.id}, '2026-10-02', '{}'::jsonb, 'Test')`),
    )
    await expect(made).rejects.toSatisfy((e) => pgCodeOf(e) === 'SL003')
  })
})
