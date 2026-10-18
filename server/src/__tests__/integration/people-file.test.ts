// The student file and the staff API (Prompt 9; PRD CORE-2, CORE-3), end to end against Postgres: office notes,
// the health record (health_notes field rule), documents through the local file store (signed upload, completion,
// signed download; expired and tampered links refused), and staff records (salaries field rule, the employee-id
// series, scope).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ApiDocument,
  ApiStaff,
  ApiStudent,
  ApiStudentHealth,
  ApiStudentNote,
  DocumentLink,
  DocumentUploadTicket,
  Page,
} from '@shared/people'
import { HEALTH_FIELDS } from '../../routes/student-file'
import { STAFF_FIELDS } from '../../routes/staff'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
let ownStudent: ApiStudent
let otherStudent: ApiStudent

beforeAll(async () => {
  p = await createPeopleHarness()
  const admin = await p.as('admin')
  const all = await admin.get<Page<ApiStudent>>('/api/v1/students?sort=class')
  ownStudent = all.body.items.find((s) => s.enrolment?.sectionId === p.sections.own)!
  otherStudent = all.body.items.find((s) => s.enrolment?.sectionId === p.sections.other)!
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const write = async <T>(person: Parameters<PeopleHarness['as']>[0], method: string, path: string, body: unknown) =>
  (await p.as(person)).request<T>(method, path, body, { headers: { 'idempotency-key': p.key() } })

describe('office notes', () => {
  it('the office adds a note (dated today by default, audited with the text redacted); in-scope roles read them', async () => {
    const r = await write<ApiStudentNote>('admin', 'POST', `/api/v1/students/${ownStudent.id}/notes`, {
      kind: 'incident',
      category: 'Discipline',
      text: 'Phone 98450 11223 confiscated during lunch.',
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({ date: '2026-10-02', kind: 'incident', category: 'Discipline' })
    expect(r.body.by).toContain('(admin)')
    const { rows } = await p.h.db.pool.query(`SELECT after FROM audit_log WHERE entity_id = $1`, [r.body.id])
    expect(rows[0].after).toMatchObject({ note: '[redacted]', category: 'Discipline' })

    // The principal reads them (students.notes.view); teachers don't, even for their own section's students.
    const principal = await p.as('principal')
    const notes = await principal.get<ApiStudentNote[]>(`/api/v1/students/${ownStudent.id}/notes`)
    expect(notes.body[0]!.id).toBe(r.body.id)
    expect(notes.body.at(-1)!.date).toBe('2026-07-01')
    expect((await (await p.as('teacher')).get(`/api/v1/students/${ownStudent.id}/notes`)).status).toBe(403)
    // The record shows the latest note date.
    const listed = await principal.get<ApiStudent>(`/api/v1/students/${ownStudent.id}`)
    expect(listed.body.lastNoteOn).toBe('2026-10-02')
  })

  it('takes an earlier date, refuses a future one, and refuses teachers (no students.edit)', async () => {
    const back = await write<ApiStudentNote>('admin', 'POST', `/api/v1/students/${ownStudent.id}/notes`, {
      kind: 'remark',
      category: 'Sports',
      text: 'Relay team.',
      date: '2026-09-15',
    })
    expect(back.body.date).toBe('2026-09-15')
    const future = await write('admin', 'POST', `/api/v1/students/${ownStudent.id}/notes`, {
      kind: 'remark',
      category: 'Sports',
      text: 'Later.',
      date: '2026-10-03',
    })
    expect(future.status).toBe(400)
    const teacher = await write('teacher', 'POST', `/api/v1/students/${ownStudent.id}/notes`, {
      kind: 'remark',
      category: 'Sports',
      text: 'Nope.',
    })
    expect(teacher.status).toBe(403)
  })
})

describe('health record', () => {
  it('reads the seeded record; the accountant (no health_notes) gets none of it', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<ApiStudentHealth>(`/api/v1/students/${ownStudent.id}/health`)
    expect(r.body).toMatchObject({ bloodGroup: 'O+', allergies: 'None', emergencyContact: { relation: 'Uncle' } })
    for (const key of Object.keys(HEALTH_FIELDS).filter((k) => k !== 'phone')) expect(r.body, key).toHaveProperty(key)
    expect(r.body.emergencyContact).toHaveProperty('phone')
    const accountant = await p.as('accountant')
    const hidden = await accountant.get<ApiStudentHealth>(`/api/v1/students/${ownStudent.id}/health`)
    expect(hidden.status).toBe(200)
    expect(hidden.body).toEqual({ studentId: ownStudent.id })
  })

  it('the office updates it (audited without the contents); a role without health_notes can’t', async () => {
    const r = await write<ApiStudentHealth>('admin', 'PUT', `/api/v1/students/${ownStudent.id}/health`, {
      allergies: 'Peanuts',
      emergencyContact: { name: 'Ravi Kumar', relation: 'Uncle' },
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({
      allergies: 'Peanuts',
      bloodGroup: 'O+',
      // No phone in the request: the stored number stays.
      emergencyContact: { name: 'Ravi Kumar', phone: expect.stringMatching(/^\+91/) },
    })
    const { rows } = await p.h.db.pool.query(
      `SELECT before, after FROM audit_log WHERE action = 'student_health.update' AND entity_id = $1`,
      [ownStudent.id],
    )
    expect(rows[0]).toEqual({ before: { health: '[redacted]' }, after: { health: '[redacted]' } })

    const admin = await p.as('admin')
    expect(
      (
        await admin.request(
          'PUT',
          '/api/v1/settings/permissions',
          { fields: { health_notes: { admin: false } } },
          {
            headers: { 'idempotency-key': p.key() },
          },
        )
      ).status,
    ).toBe(200)
    try {
      const refused = await write('admin', 'PUT', `/api/v1/students/${ownStudent.id}/health`, { allergies: 'None' })
      expect(refused.status).toBe(403)
    } finally {
      await admin.request(
        'PUT',
        '/api/v1/settings/permissions',
        { fields: { health_notes: { admin: true } } },
        {
          headers: { 'idempotency-key': p.key() },
        },
      )
    }
  })
})

describe('health record: the emergency phone', () => {
  const setPhones = async (on: boolean) => {
    const admin = await p.as('admin')
    const r = await admin.request(
      'PUT',
      '/api/v1/settings/permissions',
      { fields: { guardian_phones: { admin: on } } },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(r.status).toBe(200)
  }
  const storedPhone = async () =>
    (await p.h.db.pool.query(`SELECT emergency_phone FROM student_health WHERE student_id = $1`, [otherStudent.id]))
      .rows[0].emergency_phone as string | null

  it('without guardian_phones: editing the contact keeps the stored number; setting or clearing it is refused', async () => {
    const before = await storedPhone()
    expect(before).toMatch(/^\+91/)
    await setPhones(false)
    try {
      const edit = await write<ApiStudentHealth>('admin', 'PUT', `/api/v1/students/${otherStudent.id}/health`, {
        emergencyContact: { name: 'Lata Kumar', relation: 'Aunt' },
      })
      expect(edit.status, JSON.stringify(edit.body)).toBe(200)
      expect(edit.body.emergencyContact).toEqual({ name: 'Lata Kumar', relation: 'Aunt' })
      expect(await storedPhone()).toBe(before)
      for (const phone of ['98450 11111', null, '']) {
        const refused = await write('admin', 'PUT', `/api/v1/students/${otherStudent.id}/health`, {
          emergencyContact: { name: 'Lata Kumar', relation: 'Aunt', phone },
        })
        expect(refused.status, String(phone)).toBe(403)
      }
      expect(await storedPhone()).toBe(before)
    } finally {
      await setPhones(true)
    }
  })

  it('with guardian_phones: null clears the number, a value sets it', async () => {
    const cleared = await write<ApiStudentHealth>('admin', 'PUT', `/api/v1/students/${otherStudent.id}/health`, {
      emergencyContact: { name: 'Lata Kumar', relation: 'Aunt', phone: null },
    })
    expect(cleared.status).toBe(200)
    expect(await storedPhone()).toBeNull()
    await write('admin', 'PUT', `/api/v1/students/${otherStudent.id}/health`, {
      emergencyContact: { name: 'Lata Kumar', relation: 'Aunt', phone: '98450 22222' },
    })
    expect(await storedPhone()).toBe('+919845022222')
  })
})

describe('documents', () => {
  const file = new TextEncoder().encode('%PDF-1.4 a small test file')
  const describeFile = {
    docType: 'Birth certificate',
    fileName: 'birth cert (scan).pdf',
    contentType: 'application/pdf',
    sizeBytes: file.byteLength,
  }

  async function put(url: string, headers: Record<string, string>, body: Uint8Array) {
    return p.h.app.request(url, { method: 'PUT', headers, body })
  }

  it('uploads through a signed link, completes, and downloads through another', async () => {
    const ticket = await write<DocumentUploadTicket>('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      docType: 'Transfer certificate',
    })
    expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
    expect(ticket.body.document).toMatchObject({ docType: 'Transfer certificate', uploadedAt: null })
    expect(ticket.body.upload.url).toMatch(/^\/api\/dev\/files\//)

    // Completing before the file arrives is refused, and changes nothing.
    const early = await write(
      'admin',
      'POST',
      `/api/v1/students/${ownStudent.id}/documents/${ticket.body.document.id}/complete`,
      {
        ...describeFile,
        docType: 'Transfer certificate',
        uploadId: ticket.body.upload.uploadId,
      },
    )
    expect(early.status).toBe(409)

    // The link checks the type and size it was signed for.
    expect((await put(ticket.body.upload.url, { 'content-type': 'image/png' }, file)).status).toBe(400)
    expect((await put(ticket.body.upload.url, ticket.body.upload.headers, file.subarray(1))).status).toBe(400)
    expect((await put(ticket.body.upload.url, ticket.body.upload.headers, file)).status).toBe(200)

    const done = await write<ApiDocument>(
      'admin',
      'POST',
      `/api/v1/students/${ownStudent.id}/documents/${ticket.body.document.id}/complete`,
      { ...describeFile, docType: 'Transfer certificate', uploadId: ticket.body.upload.uploadId },
    )
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(done.body).toMatchObject({
      fileName: 'birth cert (scan).pdf',
      sizeBytes: file.byteLength,
      uploadedAt: expect.any(String),
    })

    // The principal may view documents (students.documents.view).
    const viewer = await p.as('principal')
    const docs = await viewer.get<ApiDocument[]>(`/api/v1/students/${ownStudent.id}/documents`)
    expect(docs.body.map((d) => d.docType).sort()).toEqual(['Birth certificate', 'Transfer certificate'])
    const link = await viewer.get<DocumentLink>(`/api/v1/students/${ownStudent.id}/documents/${done.body.id}/download`)
    expect(link.status).toBe(200)
    const downloaded = await p.h.app.request(link.body.url)
    expect(downloaded.status).toBe(200)
    // The file name in the header is cleaned (as S3's is).
    expect(downloaded.headers.get('content-disposition')).toBe('attachment; filename="birth-cert-scan-.pdf"')
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(file)

    // A second upload of the same document that is never completed leaves the document, and what download serves,
    // as they were: each upload has its own key.
    const again = await write<DocumentUploadTicket>('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      docType: 'Transfer certificate',
    })
    expect(again.body.document.id).toBe(done.body.id)
    expect(again.body.upload.uploadId).not.toBe(ticket.body.upload.uploadId)
    const replacement = new TextEncoder().encode('%PDF-1.4 a DIFFERENT file!')
    expect(replacement.byteLength).toBe(file.byteLength)
    expect((await put(again.body.upload.url, again.body.upload.headers, replacement)).status).toBe(200)
    const relink = await viewer.get<DocumentLink>(
      `/api/v1/students/${ownStudent.id}/documents/${done.body.id}/download`,
    )
    expect(new Uint8Array(await (await p.h.app.request(relink.body.url)).arrayBuffer())).toEqual(file)
    // Completing with a made-up upload id finds no file there; without one the request is invalid.
    const completePath = `/api/v1/students/${ownStudent.id}/documents/${done.body.id}/complete`
    const madeUp = {
      ...describeFile,
      docType: 'Transfer certificate',
      uploadId: '01a1001b-10dd-75a2-8e43-ee12bb75c3e4',
    }
    expect((await write('admin', 'POST', completePath, madeUp)).status).toBe(409)
    const noId = { ...describeFile, docType: 'Transfer certificate' }
    expect((await write('admin', 'POST', completePath, noId)).status).toBe(400)

    // Completing the newer upload replaces the file; completing the older ticket afterwards can't roll it back.
    const newer = { ...describeFile, docType: 'Transfer certificate', uploadId: again.body.upload.uploadId }
    expect((await write('admin', 'POST', completePath, newer)).status).toBe(200)
    const older = { ...describeFile, docType: 'Transfer certificate', uploadId: ticket.body.upload.uploadId }
    expect((await write('admin', 'POST', completePath, older)).status).toBe(409)
    const latest = await viewer.get<DocumentLink>(
      `/api/v1/students/${ownStudent.id}/documents/${done.body.id}/download`,
    )
    expect(new Uint8Array(await (await p.h.app.request(latest.body.url)).arrayBuffer())).toEqual(replacement)

    // Teachers get neither the list nor a link (documents aren't part of students.view).
    const otherTeacher = await p.as('otherTeacher')
    expect((await otherTeacher.get(`/api/v1/students/${ownStudent.id}/documents`)).status).toBe(403)
    expect(
      (await otherTeacher.get(`/api/v1/students/${ownStudent.id}/documents/${done.body.id}/download`)).status,
    ).toBe(403)

    const { rows } = await p.h.db.pool.query(`SELECT action FROM audit_log WHERE entity_id = $1`, [done.body.id])
    expect(rows).toEqual([{ action: 'student_document.upload' }, { action: 'student_document.upload' }])
  })

  it('refuses to complete an upload whose bytes are not its declared type (an SVG sent as a PNG), and keeps the file it had (Prompt 36)', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
    const disguised = { ...describeFile, docType: 'Aadhaar card', fileName: 'aadhaar.png', contentType: 'image/png' }
    const ticket = await write<DocumentUploadTicket>('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...disguised,
      sizeBytes: svg.byteLength,
    })
    expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
    // The signed link takes it (it checks only the declared type and size, like S3)...
    expect((await put(ticket.body.upload.url, ticket.body.upload.headers, svg)).status).toBe(200)
    const before = await p.h.db.pool.query('SELECT file_key FROM student_documents WHERE id = $1', [
      ticket.body.document.id,
    ])
    // ...but completing it reads the bytes, and they are no PNG.
    const done = await write(
      'admin',
      'POST',
      `/api/v1/students/${ownStudent.id}/documents/${ticket.body.document.id}/complete`,
      { ...disguised, sizeBytes: svg.byteLength, uploadId: ticket.body.upload.uploadId },
    )
    expect(done.status).toBe(400)
    expect(done.body).toMatchObject({ error: { code: 'bad_request' } })
    const after = await p.h.db.pool.query('SELECT file_key FROM student_documents WHERE id = $1', [
      ticket.body.document.id,
    ])
    expect(after.rows).toEqual(before.rows)
  })

  it('refuses a tampered or expired link, the wrong method, and files we don’t take', async () => {
    const ticket = await write<DocumentUploadTicket>('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      docType: 'Photo',
      fileName: 'photo.pdf',
    })
    const url = ticket.body.upload.url
    // Change the signed description (the first character after the path), not the MAC's last character: that one
    // carries padding bits, so some changes to it decode to the same bytes.
    const at = url.lastIndexOf('/') + 1
    const tampered = `${url.slice(0, at)}${url[at] === 'e' ? 'f' : 'e'}${url.slice(at + 1)}`
    expect((await put(tampered, ticket.body.upload.headers, file)).status).toBe(403)
    // A PUT link can't download.
    expect((await p.h.app.request(url)).status).toBe(403)
    p.h.runtime.clock.advance(16 * 60 * 1000)
    try {
      expect((await put(url, ticket.body.upload.headers, file)).status).toBe(403)
    } finally {
      p.h.runtime.clock.set('2026-10-02T04:30:00.000Z')
    }
    const exe = await write('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      contentType: 'application/x-msdownload',
    })
    expect(exe.status).toBe(400)
    const huge = await write('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      sizeBytes: 11 * 1024 * 1024,
    })
    expect(huge.status).toBe(400)
    const unmasked = await write('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      maskedValue: '1234 5678 9012',
    })
    expect(unmasked.status).toBe(400)
    const masked = await write('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      maskedValue: 'XXXX XXXX 9012',
    })
    expect(masked.status).toBe(201)
    const full = await write('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
      ...describeFile,
      maskedValue: '123456789012',
    })
    expect(full.status).toBe(400)
    // Separators don't hide a full number; a bank's IFSC isn't a personal number.
    const cases: [string, number][] = [
      ['1234-5678-9012', 400],
      ['A/c 12345678', 400],
      ['A/c XXXXXX4410 · HDFC0001234', 201],
      // Two IFSC-shaped codes would hide 12 digits.
      ['ABCD0123456 ABCD0789012', 400],
    ]
    for (const [maskedValue, status] of cases) {
      const r = await write('admin', 'POST', `/api/v1/students/${ownStudent.id}/documents`, {
        ...describeFile,
        maskedValue,
      })
      expect(r.status, maskedValue).toBe(status)
    }
    // A seeded document with no file has no link.
    const viewer = await p.as('principal')
    const docs = await viewer.get<ApiDocument[]>(`/api/v1/students/${ownStudent.id}/documents`)
    const photo = docs.body.find((d) => d.docType === 'Photo')!
    expect((await viewer.get(`/api/v1/students/${ownStudent.id}/documents/${photo.id}/download`)).status).toBe(404)
  })
})

describe('staff', () => {
  it('lists staff with paging and filters; the class teacher’s section comes with the record', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<Page<ApiStaff>>('/api/v1/staff?sort=employeeId&limit=2')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ total: 4, limit: 2 })
    expect(r.body.items.map((s) => s.employeeId)).toEqual(['N-001', 'P-001'])
    const teaching = await admin.get<Page<ApiStaff>>('/api/v1/staff?staffType=teaching&q=Teacher%20One')
    expect(teaching.body.items).toHaveLength(1)
    expect(teaching.body.items[0]!.classTeacherOf.map((s) => s.label)).toEqual(['1-A'])
    for (const key of Object.keys(STAFF_FIELDS)) expect(teaching.body.items[0], key).toHaveProperty(key)
  })

  it('teachers can’t read the staff directory; school B never sees A’s staff', async () => {
    const teacher = await p.as('teacher')
    expect((await teacher.get('/api/v1/staff')).status).toBe(403)
    expect((await teacher.get(`/api/v1/staff/${p.staffIds.principal}`)).status).toBe(403)
    const adminB = await p.as('adminB')
    expect((await adminB.get(`/api/v1/staff/${p.staffIds.principal}`)).status).toBe(404)
    const b = await adminB.get<Page<ApiStaff>>('/api/v1/staff')
    expect(b.body.items.some((s) => s.id === p.staffIds.principal)).toBe(false)
  })

  it('adds staff with the next employee id of their type, audited; pay only with salaries', async () => {
    const r = await write<ApiStaff>('admin', 'POST', '/api/v1/staff', {
      name: 'Kiran Rao',
      staffType: 'teaching',
      department: 'Academics',
      designation: 'TGT Science',
      phone: '9845012345',
      joiningDate: '2026-10-01',
      basicPayPaise: 5_200_000,
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      employeeId: 'T-003',
      phone: '+919845012345',
      basicPayPaise: 5_200_000,
      status: 'active',
    })
    const { rows } = await p.h.db.pool.query(`SELECT action, after FROM audit_log WHERE entity_id = $1`, [r.body.id])
    expect(rows[0]).toMatchObject({ action: 'staff.create', after: { name: 'Kiran Rao', phone: '••••2345' } })
    const office = await write<ApiStaff>('admin', 'POST', '/api/v1/staff', {
      name: 'Asha Office',
      staffType: 'non_teaching',
      joiningDate: '2026-10-01',
    })
    expect(office.body.employeeId).toBe('N-002')
    expect(
      (
        await write('admin', 'POST', '/api/v1/staff', {
          name: 'Dup',
          staffType: 'teaching',
          employeeId: 'T-003',
          joiningDate: '2026-10-01',
        })
      ).status,
    ).toBe(409)

    // Without "HM can see salaries" the admin neither sees nor sets pay.
    const admin = await p.as('admin')
    await admin.request(
      'PUT',
      '/api/v1/settings/permissions',
      { fields: { salaries: { admin: false } } },
      {
        headers: { 'idempotency-key': p.key() },
      },
    )
    try {
      const read = await admin.get<ApiStaff>(`/api/v1/staff/${r.body.id}`)
      expect(read.body).not.toHaveProperty('basicPayPaise')
      expect((await write('admin', 'PATCH', `/api/v1/staff/${r.body.id}`, { basicPayPaise: 1 })).status).toBe(403)
      expect(
        (
          await write('admin', 'POST', '/api/v1/staff', {
            name: 'X',
            staffType: 'teaching',
            joiningDate: '2026-10-01',
            basicPayPaise: 1,
          })
        ).status,
      ).toBe(403)
    } finally {
      await admin.request(
        'PUT',
        '/api/v1/settings/permissions',
        { fields: { salaries: { admin: true } } },
        {
          headers: { 'idempotency-key': p.key() },
        },
      )
    }
  })

  it('PATCH updates a record (audited); notice period needs a last working day', async () => {
    const r = await write<ApiStaff>('admin', 'PATCH', `/api/v1/staff/${p.staffIds.otherTeacher}`, {
      designation: 'Senior teacher',
    })
    expect(r.status).toBe(200)
    expect(r.body.designation).toBe('Senior teacher')
    expect(
      (await write('admin', 'PATCH', `/api/v1/staff/${p.staffIds.otherTeacher}`, { status: 'notice_period' })).status,
    ).toBe(400)
    const ok = await write<ApiStaff>('admin', 'PATCH', `/api/v1/staff/${p.staffIds.otherTeacher}`, {
      status: 'notice_period',
      lastWorkingDay: '2026-12-31',
    })
    expect(ok.body).toMatchObject({ status: 'notice_period', lastWorkingDay: '2026-12-31' })
    const { rows } = await p.h.db.pool.query(
      `SELECT before, after FROM audit_log WHERE action = 'staff.update' AND entity_id = $1 ORDER BY occurred_at, id`,
      [p.staffIds.otherTeacher],
    )
    expect(rows[0]).toEqual({ before: { designation: 'Teacher' }, after: { designation: 'Senior teacher' } })
  })

  it('staff documents: upload, complete and list', async () => {
    // A PNG's signature, then anything (the bytes are checked on completion: storage/sniff.ts).
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    const ticket = await write<DocumentUploadTicket>('admin', 'POST', `/api/v1/staff/${p.staffIds.teacher}/documents`, {
      docType: 'PAN card',
      fileName: 'pan.png',
      contentType: 'image/png',
      sizeBytes: bytes.byteLength,
      maskedValue: 'XXXXX1234X',
    })
    expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
    // The seeded PAN card row is reused (one per type), not duplicated.
    const { rows: before } = await p.h.db.pool.query(
      `SELECT count(*)::int AS n FROM staff_documents WHERE staff_id = $1 AND doc_type = 'PAN card'`,
      [p.staffIds.teacher],
    )
    expect(before[0].n).toBe(1)
    expect(
      (
        await p.h.app.request(ticket.body.upload.url, {
          method: 'PUT',
          headers: ticket.body.upload.headers,
          body: bytes,
        })
      ).status,
    ).toBe(200)
    const done = await write<ApiDocument>(
      'admin',
      'POST',
      `/api/v1/staff/${p.staffIds.teacher}/documents/${ticket.body.document.id}/complete`,
      {
        docType: 'PAN card',
        fileName: 'pan.png',
        contentType: 'image/png',
        sizeBytes: bytes.byteLength,
        uploadId: ticket.body.upload.uploadId,
      },
    )
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(done.body).toMatchObject({ fileName: 'pan.png', contentType: 'image/png', maskedValue: 'XXXXX1234X' })
    const list = await (await p.as('admin')).get<ApiDocument[]>(`/api/v1/staff/${p.staffIds.teacher}/documents`)
    expect(list.body).toHaveLength(1)
    expect((await (await p.as('teacher')).get(`/api/v1/staff/${p.staffIds.teacher}/documents`)).status).toBe(403)
  })
})
