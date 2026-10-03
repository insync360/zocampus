// The People API (Prompt 9; PRD CORE-2), end to end against Postgres: the students list (server-side pagination,
// filters, sort), scope (a teacher sees only her sections, a parent only her children), field rules (guardian
// phones), and writes (create, update, enrolment, guardian) that persist, are audited in the same transaction and
// replay idempotently.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiSection, ApiStudent, Page } from '@shared/people'
import { STUDENT_FIELDS } from '../../routes/students'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness

beforeAll(async () => {
  p = await createPeopleHarness()
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const list = (q = '') => `/api/v1/students${q ? `?${q}` : ''}`

function newStudent(sectionId: string, extra: Record<string, unknown> = {}) {
  return {
    firstName: 'Meghana',
    lastName: 'Rao',
    dob: '2019-05-14',
    gender: 'F',
    house: 'Kaveri',
    sectionId,
    guardians: [{ name: 'Suma Rao', relation: 'mother', phone: '98450 11223', email: 'suma@example.com' }],
    ...extra,
  }
}

async function auditFor(entityId: string) {
  const { rows } = await p.h.db.pool.query(
    `SELECT actor_type, action, entity_type, before, after FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`,
    [entityId],
  )
  return rows
}

describe('GET /students', () => {
  it('pages, sorts and counts on the server', async () => {
    const admin = await p.as('admin')
    const first = await admin.get<Page<ApiStudent>>(list('limit=3&sort=name'))
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ total: 4, page: 1, limit: 3 })
    expect(first.body.items).toHaveLength(3)
    const names = first.body.items.map((s) => s.firstName)
    expect(names).toEqual([...names].sort())
    const second = await admin.get<Page<ApiStudent>>(list('limit=3&page=2&sort=name'))
    expect(second.body.items).toHaveLength(1)
    expect(first.body.items.map((s) => s.id)).not.toContain(second.body.items[0]!.id)
    const desc = await admin.get<Page<ApiStudent>>(list('sort=name&order=desc&limit=1'))
    expect(desc.body.items[0]!.firstName).toBe(second.body.items[0]!.firstName)
  })

  it('returns each student with their enrolment, guardians (primary first) and latest note date', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<Page<ApiStudent>>(list('sort=class'))
    const s = r.body.items[0]!
    expect(s.enrolment).toMatchObject({ section: { label: expect.stringMatching(/^[12]-A$/) }, rollNo: 1 })
    expect(s.guardians).toHaveLength(2)
    expect(s.guardians[0]).toMatchObject({ isPrimary: true, phone: expect.stringMatching(/^\+91/) })
    expect(s.lastNoteOn).toBe('2026-07-01')
  })

  it('filters by section, class and search (name, admission number, guardian name)', async () => {
    const admin = await p.as('admin')
    const bySection = await admin.get<Page<ApiStudent>>(list(`sectionId=${p.sections.own}`))
    expect(bySection.body.total).toBe(2)
    expect(bySection.body.items.every((s) => s.enrolment?.sectionId === p.sections.own)).toBe(true)
    expect((await admin.get<Page<ApiStudent>>(list('className=2'))).body.total).toBe(2)
    const byName = await admin.get<Page<ApiStudent>>(list('q=asha'))
    expect(byName.body.items.map((s) => s.firstName)).toEqual(['Asha'])
    const byAdmission = await admin.get<Page<ApiStudent>>(list('q=AUTH-A-0002'))
    expect(byAdmission.body.total).toBe(1)
    const byGuardian = await admin.get<Page<ApiStudent>>(list('q=Mother%20Lal'))
    expect(byGuardian.body.items.map((s) => s.lastName)).toEqual(['Lal'])
    // A LIKE wildcard is a literal character, not "anything".
    expect((await admin.get<Page<ApiStudent>>(list('q=%25'))).body.total).toBe(0)
  })

  it('refuses a bad query with 400 (limit over the maximum, unknown sort)', async () => {
    const admin = await p.as('admin')
    expect((await admin.get(list('limit=501'))).status).toBe(400)
    expect((await admin.get(list('sort=password'))).status).toBe(400)
  })
})

describe('scope', () => {
  it('a teacher lists only her own sections’ students, and reads only those', async () => {
    const teacher = await p.as('teacher')
    const mine = await teacher.get<Page<ApiStudent>>(list())
    expect(mine.status).toBe(200)
    expect(mine.body.total).toBe(2)
    expect(mine.body.items.every((s) => s.enrolment?.sectionId === p.sections.own)).toBe(true)
    // Asking for the other section by filter gives nothing, not an error that confirms it exists.
    expect((await teacher.get<Page<ApiStudent>>(list(`sectionId=${p.sections.other}`))).body.total).toBe(0)

    const admin = await p.as('admin')
    const all = await admin.get<Page<ApiStudent>>(list())
    const other = all.body.items.find((s) => s.enrolment?.sectionId === p.sections.other)!
    const r = await teacher.get(`/api/v1/students/${other.id}`)
    expect(r.status).toBe(403)
    expect((await teacher.get(`/api/v1/students/${mine.body.items[0]!.id}`)).status).toBe(200)
    // An id that doesn't exist is refused the same way (no hint whether it exists).
    expect((await teacher.get('/api/v1/students/00000000-0000-4000-8000-000000000000')).status).toBe(403)
    expect((await admin.get('/api/v1/students/00000000-0000-4000-8000-000000000000')).status).toBe(404)
  })

  it('sections: a teacher gets hers, the office every section of the year', async () => {
    const teacher = await p.as('teacher')
    const own = await teacher.get<ApiSection[]>('/api/v1/sections')
    expect(own.body.map((s) => s.id)).toEqual([p.sections.own])
    const admin = await p.as('admin')
    const all = await admin.get<ApiSection[]>('/api/v1/sections')
    expect(all.body.map((s) => s.label)).toEqual(['1-A', '2-A'])
  })

  it('a parent lists only her own children, and reads only them', async () => {
    const parent = await p.asParent()
    const mine = await parent.get<Page<ApiStudent>>(list())
    expect(mine.status).toBe(200)
    expect(mine.body.total).toBeGreaterThan(0)
    for (const child of mine.body.items) {
      expect(child.guardians.some((g) => g.phone === p.h.phoneA)).toBe(true)
    }
    const admin = await p.as('admin')
    const all = await admin.get<Page<ApiStudent>>(list())
    const notMine = all.body.items.find((s) => !mine.body.items.some((m) => m.id === s.id))!
    expect((await parent.get(`/api/v1/students/${notMine.id}`)).status).toBe(403)
    const sections = await parent.get<ApiSection[]>('/api/v1/sections')
    expect(sections.body.map((s) => s.id).sort()).toEqual(
      [...new Set(mine.body.items.map((s) => s.enrolment!.sectionId))].sort(),
    )
    // Parents can't write.
    expect((await parent.post('/api/v1/students', newStudent(p.sections.own))).status).toBe(403)
  })

  it('school B’s admin never sees school A’s students', async () => {
    const adminA = await p.as('admin')
    const a = await adminA.get<Page<ApiStudent>>(list())
    const adminB = await p.as('adminB')
    const b = await adminB.get<Page<ApiStudent>>(list())
    expect(b.body.items.some((s) => a.body.items.some((x) => x.id === s.id))).toBe(false)
    expect((await adminB.get(`/api/v1/students/${a.body.items[0]!.id}`)).status).toBe(404)
  })
})

describe('field rules', () => {
  it('every field rule key is a real property of an allowed response', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<Page<ApiStudent>>(list('limit=1'))
    for (const key of Object.keys(STUDENT_FIELDS)) expect(r.body.items[0]!.guardians[0], key).toHaveProperty(key)
  })

  it('guardian phones and emails are stripped, and not searchable, without guardian_phones', async () => {
    const admin = await p.as('admin')
    const set = (on: boolean) =>
      admin.request(
        'PUT',
        '/api/v1/settings/permissions',
        { fields: { guardian_phones: { teacher: on } } },
        {
          headers: { 'idempotency-key': p.key() },
        },
      )
    const teacher = await p.as('teacher')
    const before = await teacher.get<Page<ApiStudent>>(list('limit=1'))
    const phone = before.body.items[0]!.guardians[0]!.phone!
    expect((await teacher.get<Page<ApiStudent>>(list(`q=${phone.slice(-6)}`))).body.total).toBe(1)
    expect((await set(false)).status).toBe(200)
    try {
      const after = await teacher.get<Page<ApiStudent>>(list('limit=1'))
      expect(after.body.items[0]!.guardians[0]).not.toHaveProperty('phone')
      expect(after.body.items[0]!.guardians[0]).not.toHaveProperty('email')
      expect(after.body.items[0]!.guardians[0]).toHaveProperty('name')
      expect((await teacher.get<Page<ApiStudent>>(list(`q=${phone.slice(-6)}`))).body.total).toBe(0)
    } finally {
      expect((await set(true)).status).toBe(200)
    }
  })
})

describe('POST /students', () => {
  it('the admin adds a student: persisted with guardian and enrolment, audited with the phone masked', async () => {
    const admin = await p.as('admin')
    const key = p.key()
    const r = await admin.request<ApiStudent>('POST', '/api/v1/students', newStudent(p.sections.own), {
      headers: { 'idempotency-key': key },
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      firstName: 'Meghana',
      status: 'active',
      // Synthetic schools have no "<letters>-<year>-" numbers yet: the series starts.
      admissionNo: 'ADM-2026-0001',
      enrolment: { sectionId: p.sections.own, rollNo: 3, startsOn: '2026-10-02' },
      guardians: [{ name: 'Suma Rao', relation: 'mother', isPrimary: true, phone: '+919845011223' }],
      lastNoteOn: null,
    })
    // Persisted: a second read finds it.
    expect((await admin.get<ApiStudent>(`/api/v1/students/${r.body.id}`)).body.admissionNo).toBe('ADM-2026-0001')
    const entries = await auditFor(r.body.id)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ actor_type: 'user', action: 'student.create', entity_type: 'student' })
    expect(entries[0].after.guardians[0].phone).toBe('••••1223')
    expect(entries[0].after.dob).toBe('[redacted]')
    expect(JSON.stringify(entries[0].after)).not.toContain('9845011223')

    // The same key again: the stored answer, nothing created twice.
    const replay = await admin.request<ApiStudent>('POST', '/api/v1/students', newStudent(p.sections.own), {
      headers: { 'idempotency-key': key },
    })
    expect(replay.status).toBe(201)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(replay.body.id).toBe(r.body.id)
    expect(await auditFor(r.body.id)).toHaveLength(1)
  })

  it('the teacher of that section sees the new student; the other teacher doesn’t', async () => {
    const admin = await p.as('admin')
    const created = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      newStudent(p.sections.own, { firstName: 'Visible', admissionNo: 'AUTH-A-0100' }),
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(created.status).toBe(201)
    const teacher = await p.as('teacher')
    const mine = await teacher.get<Page<ApiStudent>>(list('q=Visible'))
    expect(mine.body.items.map((s) => s.id)).toEqual([created.body.id])
    expect((await teacher.get(`/api/v1/students/${created.body.id}`)).status).toBe(200)
    const other = await p.as('otherTeacher')
    expect((await other.get<Page<ApiStudent>>(list('q=Visible'))).body.total).toBe(0)
    expect((await other.get(`/api/v1/students/${created.body.id}`)).status).toBe(403)
  })

  it('continues the series, refuses duplicates (409) and bad input (400)', async () => {
    const admin = await p.as('admin')
    const post = (body: unknown) =>
      admin.request<ApiStudent & { error?: { code: string } }>('POST', '/api/v1/students', body, {
        headers: { 'idempotency-key': p.key() },
      })
    const next = await post(newStudent(p.sections.other, { firstName: 'Second' }))
    expect(next.body.admissionNo).toBe('ADM-2026-0002')
    expect(next.body.enrolment?.rollNo).toBe(3)
    expect((await post(newStudent(p.sections.other, { admissionNo: 'ADM-2026-0002' }))).status).toBe(409)
    expect((await post(newStudent(p.sections.other, { rollNo: 1 }))).status).toBe(409)
    const badPhone = await post(
      newStudent(p.sections.other, { guardians: [{ name: 'X', relation: 'father', phone: '12' }] }),
    )
    expect(badPhone.status).toBe(400)
    expect(badPhone.body.error?.code).toBe('validation_failed')
    expect(
      (await post({ ...newStudent(p.sections.other), sectionId: '00000000-0000-4000-8000-000000000000' })).status,
    ).toBe(400)
    expect((await post({ ...newStudent(p.sections.other), guardians: [] })).status).toBe(400)
    expect((await post({ ...newStudent(p.sections.other), schoolId: p.h.b.id })).status).toBe(400)
  })

  it('a teacher can’t add students (403), and nothing is written', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.request('POST', '/api/v1/students', newStudent(p.sections.own, { firstName: 'Nope' }), {
      headers: { 'idempotency-key': p.key() },
    })
    expect(r.status).toBe(403)
    const { rows } = await p.h.db.pool.query(`SELECT count(*)::int AS n FROM students WHERE first_name = 'Nope'`)
    expect(rows[0].n).toBe(0)
  })
})

describe('updates', () => {
  it('PATCH changes the student and their roll number, audited with only what changed', async () => {
    const admin = await p.as('admin')
    const created = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      newStudent(p.sections.own, { firstName: 'Patchy', admissionNo: 'AUTH-A-0200' }),
      { headers: { 'idempotency-key': p.key() } },
    )
    const r = await admin.request<ApiStudent>(
      'PATCH',
      `/api/v1/students/${created.body.id}`,
      { house: 'Ganga', rollNo: 40 },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ house: 'Ganga', enrolment: { rollNo: 40 } })
    const entries = await auditFor(created.body.id)
    expect(entries.at(-1)).toMatchObject({
      action: 'student.update',
      before: { house: 'Kaveri', rollNo: created.body.enrolment!.rollNo },
      after: { house: 'Ganga', rollNo: 40 },
    })
  })

  it('moves a student to another section: the old enrolment is closed, the new one opens', async () => {
    const admin = await p.as('admin')
    const created = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      newStudent(p.sections.own, { firstName: 'Mover', admissionNo: 'AUTH-A-0300' }),
      { headers: { 'idempotency-key': p.key() } },
    )
    const r = await admin.request<ApiStudent>(
      'PUT',
      `/api/v1/students/${created.body.id}/enrolment`,
      { sectionId: p.sections.other },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.enrolment?.sectionId).toBe(p.sections.other)
    const { rows } = await p.h.db.pool.query(
      `SELECT status, ends_on::text AS ends_on FROM enrolments WHERE student_id = $1 ORDER BY created_at, id`,
      [created.body.id],
    )
    expect(rows).toEqual([
      { status: 'transferred', ends_on: '2026-10-02' },
      { status: 'active', ends_on: null },
    ])
    // Now the other teacher's, not the first teacher's.
    expect((await (await p.as('otherTeacher')).get(`/api/v1/students/${created.body.id}`)).status).toBe(200)
    expect((await (await p.as('teacher')).get(`/api/v1/students/${created.body.id}`)).status).toBe(403)
  })

  it('a student made inactive can’t be made active again until placed in a section (409), then can', async () => {
    const admin = await p.as('admin')
    const created = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      newStudent(p.sections.own, { firstName: 'Leaver', admissionNo: 'AUTH-A-0500' }),
      { headers: { 'idempotency-key': p.key() } },
    )
    const path = `/api/v1/students/${created.body.id}`
    const patch = (body: unknown) =>
      admin.request<ApiStudent>('PATCH', path, body, { headers: { 'idempotency-key': p.key() } })
    const withdrawn = await patch({ status: 'withdrawn' })
    expect(withdrawn.body).toMatchObject({ status: 'withdrawn', enrolment: null })
    const back = await patch({ status: 'active' })
    expect(back.status).toBe(409)
    expect((await patch({ rollNo: 7 })).status).toBe(409)
    expect((await admin.get<ApiStudent>(path)).body.status).toBe('withdrawn')
    const placed = await admin.request<ApiStudent>(
      'PUT',
      `${path}/enrolment`,
      { sectionId: p.sections.own },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(placed.status, JSON.stringify(placed.body)).toBe(200)
    const active = await patch({ status: 'active' })
    expect(active.status).toBe(200)
    expect(active.body).toMatchObject({ status: 'active', enrolment: { sectionId: p.sections.own } })
  })

  it('PATCH /guardians relation: every link in scope; the audit shows it only when the links agree', async () => {
    const admin = await p.as('admin')
    const a = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      newStudent(p.sections.own, { firstName: 'Sibling', admissionNo: 'AUTH-A-0600' }),
      { headers: { 'idempotency-key': p.key() } },
    )
    const b = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      newStudent(p.sections.other, { firstName: 'Sibling', lastName: 'Two', admissionNo: 'AUTH-A-0601' }),
      { headers: { 'idempotency-key': p.key() } },
    )
    const guardianId = a.body.guardians[0]!.id
    // The same guardian on the sibling, linked differently.
    await p.h.db.pool.query(
      `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation) VALUES ($1, $2, $3, 'guardian')`,
      [p.h.a.id, b.body.id, guardianId],
    )
    const r = await admin.request<Record<string, unknown>>(
      'PATCH',
      `/api/v1/guardians/${guardianId}`,
      { relation: 'mother' },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const { rows } = await p.h.db.pool.query(
      `SELECT relation FROM student_guardians WHERE guardian_id = $1 ORDER BY relation`,
      [guardianId],
    )
    expect(rows).toEqual([{ relation: 'mother' }, { relation: 'mother' }])
    const entries = await auditFor(guardianId)
    // Before, the two links disagreed (mother, guardian): no single "before" relation to show.
    expect(entries.at(-1)).toMatchObject({ action: 'guardian.update', after: { relation: 'mother' } })
    expect(entries.at(-1).before ?? {}).not.toHaveProperty('relation')
  })

  it('PATCH /guardians changes contact details and relation, audited with the phone masked', async () => {
    const admin = await p.as('admin')
    const created = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      newStudent(p.sections.own, { firstName: 'Guarded', admissionNo: 'AUTH-A-0400' }),
      { headers: { 'idempotency-key': p.key() } },
    )
    const guardian = created.body.guardians[0]!
    const r = await admin.request<Record<string, unknown>>(
      'PATCH',
      `/api/v1/guardians/${guardian.id}`,
      { phone: '+91 98450 99887', relation: 'guardian' },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ phone: '+919845099887', relation: 'guardian' })
    const entries = await auditFor(guardian.id)
    expect(entries[0]).toMatchObject({
      action: 'guardian.update',
      before: { phone: '••••1223', relation: 'mother' },
      after: { phone: '••••9887', relation: 'guardian' },
    })
    const teacher = await p.as('teacher')
    expect(
      (
        await teacher.request(
          'PATCH',
          `/api/v1/guardians/${guardian.id}`,
          { name: 'X' },
          {
            headers: { 'idempotency-key': p.key() },
          },
        )
      ).status,
    ).toBe(403)
  })
})
