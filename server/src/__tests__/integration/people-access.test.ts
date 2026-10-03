// Who may see a student's office notes and documents (Prompt 9): fixed actions narrower than students.view.
//
//                 notes view  notes add  documents view  documents upload  lastNoteOn
//   admin         yes         yes        yes             yes               shown
//   principal     yes         yes        yes             no                shown
//   counsellor    yes         yes        no              no                shown
//   front office  no          no         yes             yes               (no students.view: no list)
//   teacher       no          no         no              no                null
//   parent        no          no         own children    no                null
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiDocument, ApiStudent, DocumentLink, DocumentUploadTicket, Page } from '@shared/people'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
let child: ApiStudent
let notMine: ApiStudent
let uploaded: ApiDocument

const file = new TextEncoder().encode('%PDF-1.4 the file')

beforeAll(async () => {
  p = await createPeopleHarness()
  const parent = await p.asParent()
  const mine = await parent.get<Page<ApiStudent>>('/api/v1/students')
  child = mine.body.items[0]!
  const admin = await p.as('admin')
  const all = await admin.get<Page<ApiStudent>>('/api/v1/students?limit=50')
  notMine = all.body.items.find((s) => !mine.body.items.some((m) => m.id === s.id))!
  // A real file on the child's file, uploaded by the office.
  const describe = {
    docType: 'Transfer certificate',
    fileName: 'tc.pdf',
    contentType: 'application/pdf',
    sizeBytes: file.byteLength,
  }
  const ticket = await admin.request<DocumentUploadTicket>('POST', `/api/v1/students/${child.id}/documents`, describe, {
    headers: { 'idempotency-key': p.key() },
  })
  await p.h.app.request(ticket.body.upload.url, { method: 'PUT', headers: ticket.body.upload.headers, body: file })
  const done = await admin.request<ApiDocument>(
    'POST',
    `/api/v1/students/${child.id}/documents/${ticket.body.document.id}/complete`,
    { ...describe, uploadId: ticket.body.upload.uploadId },
    { headers: { 'idempotency-key': p.key() } },
  )
  expect(done.status, JSON.stringify(done.body)).toBe(200)
  uploaded = done.body
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

type Who = Person | 'parent'
const browserOf = (who: Who): Promise<Browser> => (who === 'parent' ? p.asParent() : p.as(who))

async function attempt(who: Who, studentId: string) {
  const b = await browserOf(who)
  const write = <T>(path: string, body: unknown) =>
    b.request<T>('POST', path, body, { headers: { 'idempotency-key': p.key() } })
  return {
    notesView: (await b.get(`/api/v1/students/${studentId}/notes`)).status,
    notesAdd: (
      await write(`/api/v1/students/${studentId}/notes`, { kind: 'remark', category: 'Academic', text: `By ${who}` })
    ).status,
    docsView: (await b.get(`/api/v1/students/${studentId}/documents`)).status,
    docsUpload: (
      await write(`/api/v1/students/${studentId}/documents`, {
        docType: `Upload by ${who}`,
        fileName: 'x.pdf',
        contentType: 'application/pdf',
        sizeBytes: 10,
      })
    ).status,
  }
}

describe('office notes and documents, by role', () => {
  const matrix: [Who, { notesView: number; notesAdd: number; docsView: number; docsUpload: number }][] = [
    ['admin', { notesView: 200, notesAdd: 201, docsView: 200, docsUpload: 201 }],
    ['principal', { notesView: 200, notesAdd: 201, docsView: 200, docsUpload: 403 }],
    ['counsellor', { notesView: 200, notesAdd: 201, docsView: 403, docsUpload: 403 }],
    ['frontOffice', { notesView: 403, notesAdd: 403, docsView: 200, docsUpload: 201 }],
    ['teacher', { notesView: 403, notesAdd: 403, docsView: 403, docsUpload: 403 }],
    ['parent', { notesView: 403, notesAdd: 403, docsView: 200, docsUpload: 403 }],
  ]
  for (const [who, expected] of matrix) {
    it(`${who}: ${JSON.stringify(expected)}`, async () => {
      // The teacher's own section, so students.view alone would have let her in.
      const target = who === 'teacher' ? await teacherStudent() : child
      expect(await attempt(who, target.id)).toEqual(expected)
    })
  }

  it('a parent downloads her own child’s document, but never another child’s', async () => {
    const parent = await p.asParent()
    const docs = await parent.get<ApiDocument[]>(`/api/v1/students/${child.id}/documents`)
    expect(docs.body.map((d) => d.id)).toContain(uploaded.id)
    const link = await parent.get<DocumentLink>(`/api/v1/students/${child.id}/documents/${uploaded.id}/download`)
    expect(link.status).toBe(200)
    const downloaded = await p.h.app.request(link.body.url)
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(file)
    expect((await parent.get(`/api/v1/students/${notMine.id}/documents`)).status).toBe(403)
    const admin = await p.as('admin')
    const theirs = await admin.get<ApiDocument[]>(`/api/v1/students/${notMine.id}/documents`)
    const doc = theirs.body[0]!
    expect((await parent.get(`/api/v1/students/${notMine.id}/documents/${doc.id}/download`)).status).toBe(403)
  })
})

async function teacherStudent(): Promise<ApiStudent> {
  const teacher = await p.as('teacher')
  return (await teacher.get<Page<ApiStudent>>('/api/v1/students?limit=1')).body.items[0]!
}

describe('lastNoteOn', () => {
  it('is shown only to roles that may read notes, in lists and single records', async () => {
    for (const who of ['admin', 'principal', 'counsellor'] as const) {
      const b = await p.as(who)
      const list = await b.get<Page<ApiStudent>>('/api/v1/students')
      expect(
        list.body.items.some((s) => s.lastNoteOn !== null),
        who,
      ).toBe(true)
    }
    for (const who of ['teacher', 'parent'] as const) {
      const b = await browserOf(who)
      const list = await b.get<Page<ApiStudent>>('/api/v1/students')
      expect(list.body.items.length, who).toBeGreaterThan(0)
      expect(
        list.body.items.every((s) => s.lastNoteOn === null),
        who,
      ).toBe(true)
      const one = await b.get<ApiStudent>(`/api/v1/students/${list.body.items[0]!.id}`)
      expect(one.body.lastNoteOn, who).toBeNull()
    }
  })

  it('create and update responses carry it for the office; the section’s teacher sees null on the same record', async () => {
    const admin = await p.as('admin')
    const created = await admin.request<ApiStudent>(
      'POST',
      '/api/v1/students',
      {
        firstName: 'Noted',
        dob: '2019-05-14',
        gender: 'F',
        sectionId: p.sections.own,
        admissionNo: 'AUTH-A-0900',
        guardians: [{ name: 'Rao', relation: 'mother', phone: '98450 11999' }],
      },
      { headers: { 'idempotency-key': p.key() } },
    )
    await admin.request(
      'POST',
      `/api/v1/students/${created.body.id}/notes`,
      { kind: 'remark', category: 'Academic', text: 'Noted.' },
      { headers: { 'idempotency-key': p.key() } },
    )
    const patched = await admin.request<ApiStudent>(
      'PATCH',
      `/api/v1/students/${created.body.id}`,
      { house: 'Ganga' },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(patched.body.lastNoteOn).toBe('2026-10-02')
    const teacher = await p.as('teacher')
    expect((await teacher.get<ApiStudent>(`/api/v1/students/${created.body.id}`)).body.lastNoteOn).toBeNull()
    // Front office views students (a fixed grant, not a column of the editable table): the whole school, no notes.
    const frontOffice = await p.as('frontOffice')
    const list = await frontOffice.get<{ total: number }>('/api/v1/students')
    expect(list.status).toBe(200)
    expect(list.body.total).toBeGreaterThan(0)
    const one = await frontOffice.get<ApiStudent>(`/api/v1/students/${created.body.id}`)
    expect(one.status).toBe(200)
    expect(one.body.lastNoteOn).toBeNull()
    // View only: no writes to students.
    expect(
      (
        await frontOffice.request(
          'PATCH',
          `/api/v1/students/${created.body.id}`,
          { house: 'Yamuna' },
          { headers: { 'idempotency-key': p.key() } },
        )
      ).status,
    ).toBe(403)
  })
})
