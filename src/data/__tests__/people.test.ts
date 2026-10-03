// The people data layer (Prompt 9): the '@/mock' selectors read the client cache in an API session and the mock store
// in a dev-switcher session; loaders fill the cache; actions call the API, update the cache and invalidate queries.
// The API client is a stub, so no server is needed.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { ApiDocument, ApiSection, ApiStaff, ApiStudent, DocumentUploadTicket, Page } from '@shared/people'
import { ApiError, type ApiClient } from '@/lib/api'
import { getAllStaff, getAllStudents, getChildrenOf, getGuardian, getGuardiansOf, getStaff, getStudent, getStudentsBySection, getStudentTimeline, isNewStudent, sectionLabel } from '@/mock'
import { useDataStore } from '@/store/data'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { combineLoaders, fromQuery, READY } from '@/data/loader'
import { clearCachesOnSessionChange, queryClient, shouldRetry } from '@/data/queryClient'
import { dataSourceOf } from '@/data/source'
import { bridgeFor, identityBridge } from '@/data/people/bridge'
import { createPeopleApi, fetchAllPages } from '@/data/people/api'
import { loadChildren, loadRoster, loadStaff, loadStudentFile, loadStudents, peopleKeys } from '@/data/people/loaders'
import { apiActions, contentTypeOf } from '@/data/people/actions'

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────────────────────

const U = (n: number) => `0199a000-0000-7000-8000-${String(n).padStart(12, '0')}`
const SEC_10A: ApiSection = { id: U(1), className: '10', sectionName: 'A', label: '10-A', academicYearId: U(2), room: 'Room 204', classTeacherId: U(30), classSortOrder: 10 }
const SEC_9B: ApiSection = { id: U(3), className: '9', sectionName: 'B', label: '9-B', academicYearId: U(2), room: 'Room 112', classTeacherId: null, classSortOrder: 9 }

function apiStudent(over: Partial<ApiStudent> = {}): ApiStudent {
  return {
    id: U(100),
    admissionNo: 'APS-2017-0412',
    firstName: 'Rahul',
    lastName: 'Sharma',
    dob: '2010-09-04',
    gender: 'M',
    house: 'Kaveri',
    apaarId: '143780628158',
    status: 'active',
    enrolment: { id: U(101), sectionId: SEC_10A.id, section: SEC_10A, rollNo: 12, startsOn: '2026-04-01' },
    guardians: [
      { id: U(200), name: 'Suresh Sharma', relation: 'father', isPrimary: true, phone: '+919845022187', email: 'suresh.sharma@example.com', language: 'en', hasWhatsapp: true },
      { id: U(201), name: 'Kavita Sharma', relation: 'mother', isPrimary: false, phone: '+919845022188', email: null, language: 'hi', hasWhatsapp: true },
    ],
    lastNoteOn: '2026-09-01',
    createdAt: '2026-10-01T00:00:00Z',
    ...over,
  }
}

const ANANYA = apiStudent({
  id: U(110),
  admissionNo: 'APS-2021-0873',
  firstName: 'Ananya',
  enrolment: null,
  guardians: [{ id: U(200), name: 'Suresh Sharma', relation: 'father', isPrimary: true, phone: '+919845022187', email: null, language: 'en', hasWhatsapp: true }],
  lastNoteOn: null,
})

function apiStaff(over: Partial<ApiStaff> = {}): ApiStaff {
  return {
    id: U(30),
    employeeId: 'APS-T-001',
    name: 'Priya Sharma',
    staffType: 'teaching',
    department: 'Mathematics',
    designation: 'TGT Mathematics',
    phone: '+919845011111',
    email: 'priya@aarambh.edu.in',
    qualification: 'M.Sc.',
    joiningDate: '2015-06-01',
    employmentType: 'permanent',
    status: 'active',
    lastWorkingDay: null,
    reportingToId: null,
    basicPayPaise: 5_200_000,
    classTeacherOf: [SEC_10A],
    createdAt: '2026-10-01T00:00:00Z',
    ...over,
  }
}

const page = <T>(items: T[]): Page<T> => ({ items, total: items.length, page: 1, limit: 500 })

/** A stub ApiClient: answers by method and path, records every call. */
function stubClient(routes: Record<string, (body?: unknown) => unknown>) {
  const calls: { method: string; path: string; body?: unknown; options?: unknown }[] = []
  const handle = (method: string) => async (path: string, bodyOrOptions?: unknown, options?: unknown) => {
    const body = method === 'GET' || method === 'DELETE' ? undefined : bodyOrOptions
    calls.push({ method, path, body, options: method === 'GET' ? bodyOrOptions : options })
    const route = routes[`${method} ${path}`]
    if (!route) throw new ApiError({ code: 'not_found', status: 404, message: `no stub for ${method} ${path}` })
    return route(body)
  }
  const client = { get: handle('GET'), post: handle('POST'), put: handle('PUT'), patch: handle('PATCH'), delete: handle('DELETE') } as unknown as ApiClient
  return { client, calls }
}

function signInServer(role: MeResponse['activeRole'], userId: string, subdomain = 'aarambh') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'Aarambh Public School', subdomain },
    currentRole: role === 'parent' ? 'parent' : role === 'teacher' ? 'teacher' : 'admin',
    currentUser: { id: userId, name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
}

beforeEach(() => {
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

// ── The switch ───────────────────────────────────────────────────────────────────────────────────────────────────

describe('data source', () => {
  it('is the API for a real session and the mock for the dev switcher or the offline flag', () => {
    expect(dataSourceOf('server', false)).toBe('api')
    expect(dataSourceOf('mock', false)).toBe('mock')
    expect(dataSourceOf(null, false)).toBe('mock')
    expect(dataSourceOf('server', true)).toBe('mock')
  })
})

describe('demo bridge', () => {
  it('keeps the mock id for the demo school by natural key, and the API id otherwise', () => {
    const demo = bridgeFor('aarambh')
    expect(demo.student(U(100), 'APS-2017-0412')).toBe('stu-rahul')
    expect(demo.student(U(999), 'NEW-2026-0001')).toBe(U(999))
    expect(demo.section(SEC_10A)).toBe('sec-10a')
    expect(demo.guardian({ id: U(200), name: 'Suresh Sharma', phone: '+919845022187' }, 'stu-rahul')).toBe('gdn-suresh')
    // Phone hidden by a field rule: matched by name among that student's guardians.
    expect(demo.guardian({ id: U(201), name: 'Kavita Sharma' }, 'stu-rahul')).toBe('gdn-kavita')
    expect(bridgeFor('test-school-b')).toBe(identityBridge)
    expect(identityBridge.student(U(100), 'APS-2017-0412')).toBe(U(100))
  })
})

// ── Selectors over the cache ─────────────────────────────────────────────────────────────────────────────────────

describe('selectors in an API session', () => {
  it('read the cache once the loader filled it, keeping module fields from the mock store', async () => {
    signInServer('admin', 'stf-ramesh')
    const renamed = apiStudent({ firstName: 'Rahul K' })
    const { client } = stubClient({ 'GET /v1/students': () => page([renamed]) })
    expect(getStudent('stu-rahul')?.firstName).toBe('Rahul') // before loading: the mock

    await loadStudents(createPeopleApi(client))

    const rahul = getStudent('stu-rahul')!
    expect(rahul.firstName).toBe('Rahul K')
    expect(rahul.sectionId).toBe('sec-10a')
    expect(rahul.rollNo).toBe(12)
    // Attendance and fees are still the mock's.
    const mock = useDataStore.getState().students.find((s) => s.id === 'stu-rahul')!
    expect(rahul.attendancePct).toBe(mock.attendancePct)
    expect(rahul.feeStatus).toBe(mock.feeStatus)
    expect(rahul.routeId).toBe('rt-3')
    expect(getAllStudents().map((s) => s.id)).toEqual(['stu-rahul'])
    // The whole list is loaded: a student it doesn't have isn't there.
    expect(getStudent('stu-10a-01')).toBeUndefined()
    expect(getGuardiansOf('stu-rahul').map((g) => [g.id, g.phone])).toEqual([
      ['gdn-suresh', '+91 98450 22187'],
      ['gdn-kavita', '+91 98450 22188'],
    ])
    expect(sectionLabel('sec-10a')).toBe('10-A')
  })

  it('never shows the mock phone when a field rule hid it', async () => {
    signInServer('teacher', 'stf-priya')
    const hidden = apiStudent({ guardians: apiStudent().guardians.map(({ phone: _phone, email: _email, ...g }) => g) })
    const { client } = stubClient({ 'GET /v1/sections': () => [SEC_10A], 'GET /v1/students': () => page([hidden]) })
    await loadRoster(createPeopleApi(client))
    expect(getGuardian('gdn-suresh')?.phone).toBe('')
    expect(getGuardian('gdn-suresh')?.email).toBeUndefined()
  })

  it("lists a teacher's loaded sections from the cache and leaves other sections to the mock", async () => {
    signInServer('teacher', 'stf-priya')
    const { client } = stubClient({ 'GET /v1/sections': () => [SEC_10A], 'GET /v1/students': () => page([apiStudent()]) })
    await loadRoster(createPeopleApi(client))
    expect(getStudentsBySection('sec-10a').map((s) => s.id)).toEqual(['stu-rahul'])
    // 9-B isn't hers on the API: screens still on the mock (attendance marking) keep the mock's roster.
    expect(getStudentsBySection('sec-9b').length).toBe(40)
    expect(usePeopleCache.getState().scopedSectionIds).toEqual(['sec-10a'])
  })

  it("gives a parent their own children from the API's list", async () => {
    signInServer('parent', 'gdn-suresh')
    const { client } = stubClient({ 'GET /v1/students': () => page([apiStudent(), ANANYA]) })
    await loadChildren(createPeopleApi(client))
    expect(getChildrenOf('gdn-suresh').map((s) => s.id)).toEqual(['stu-rahul', 'stu-ananya'])
  })

  it('uses API ids for a school that is not the demo', async () => {
    signInServer('admin', U(999), 'test-school-b')
    const { client } = stubClient({ 'GET /v1/students': () => page([apiStudent()]) })
    await loadStudents(createPeopleApi(client))
    expect(getStudent(U(100))?.firstName).toBe('Rahul')
    expect(getStudent('stu-rahul')).toBeUndefined()
    expect(sectionLabel(U(1))).toBe('10-A')
    // Not a mock student: module fields start empty.
    expect(getStudent(U(100))?.attendancePct).toBe(0)
    // Never the demo school's mock people, even for screens still on the mock.
    expect(getStudentsBySection('sec-9b')).toEqual([])
    expect(getGuardian('gdn-suresh')).toBeUndefined()
    expect(getStaff('stf-priya')).toBeUndefined()
  })

  it('merges staff: the API record, with subjects and leave from the mock', async () => {
    signInServer('admin', 'stf-ramesh')
    const { client } = stubClient({ 'GET /v1/staff': () => page([apiStaff({ name: 'Priya S' })]) })
    await loadStaff(createPeopleApi(client))
    const priya = getStaff('stf-priya')!
    expect(priya.name).toBe('Priya S')
    expect(priya.salary.basic).toBe(52_000)
    expect(priya.subjectIds.length).toBeGreaterThan(0)
    expect(getAllStaff().map((s) => s.id)).toEqual(['stf-priya'])
  })

  it('loads a student file (notes, health, documents) and treats a refusal as missing', async () => {
    signInServer('admin', 'stf-ramesh')
    const doc: ApiDocument = { id: U(300), ownerId: U(100), docType: 'Aadhaar', fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10, maskedValue: 'XXXX XXXX 1234', uploadedAt: '2026-09-09T20:00:00Z' }
    const { client } = stubClient({
      'GET /v1/students': () => page([apiStudent()]),
      [`GET /v1/students/${U(100)}`]: () => apiStudent(),
      [`GET /v1/students/${U(100)}/notes`]: () => [{ id: U(400), studentId: U(100), date: '2026-09-01', kind: 'incident', category: 'Safety', text: 'Fell', by: 'Ramesh Pai', createdAt: '' }],
      [`GET /v1/students/${U(100)}/health`]: () => ({ studentId: U(100), bloodGroup: 'B+', allergies: 'Dust', updatedAt: null }),
      [`GET /v1/students/${U(100)}/documents`]: () => [doc],
    })
    const api = createPeopleApi(client)
    await loadStudents(api)
    expect(await loadStudentFile('stu-rahul', api)).toBe(true)
    expect(getStudentTimeline('stu-rahul').some((e) => e.text === 'Fell')).toBe(true)
    // 20:00 UTC on 9 Sep is 10 Sep in India.
    expect(usePeopleCache.getState().documents['stu-rahul']?.[0]?.uploadedOn).toBe('2026-09-10')
    expect(usePeopleCache.getState().health['stu-rahul']?.bloodGroup).toBe('B+')
    expect(await loadStudentFile('stu-unknown', api)).toBe(false)
  })
})

describe('a student file with parts the role may not see', () => {
  it('loads refused notes and documents as empty, not the whole file as missing', async () => {
    signInServer('teacher', 'stf-priya')
    const refused = () => {
      throw new ApiError({ code: 'forbidden', status: 403, message: '' })
    }
    const { client } = stubClient({
      'GET /v1/sections': () => [SEC_10A],
      'GET /v1/students': () => page([apiStudent()]),
      [`GET /v1/students/${U(100)}`]: () => apiStudent(),
      [`GET /v1/students/${U(100)}/notes`]: refused,
      [`GET /v1/students/${U(100)}/health`]: () => ({ studentId: U(100), bloodGroup: 'B+', updatedAt: null }),
      [`GET /v1/students/${U(100)}/documents`]: refused,
    })
    const api = createPeopleApi(client)
    await loadRoster(api)
    expect(await loadStudentFile('stu-rahul', api)).toBe(true)
    expect(usePeopleCache.getState().notes['stu-rahul']).toEqual([])
    expect(usePeopleCache.getState().documents['stu-rahul']).toEqual([])
    expect(usePeopleCache.getState().health['stu-rahul']?.bloodGroup).toBe('B+')
  })
})

describe('selectors in a mock session', () => {
  it('ignore the cache', async () => {
    signInServer('admin', 'stf-ramesh')
    const { client } = stubClient({ 'GET /v1/students': () => page([apiStudent({ firstName: 'Changed' })]) })
    await loadStudents(createPeopleApi(client))
    useSession.setState({ source: 'mock' })
    expect(getStudent('stu-rahul')?.firstName).toBe('Rahul')
    expect(getAllStudents().length).toBe(160)
  })
})

// ── Actions ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('actions in an API session', () => {
  async function setup(routes: Record<string, (body?: unknown) => unknown> = {}) {
    signInServer('admin', 'stf-ramesh')
    const stub = stubClient({ 'GET /v1/students': () => page([apiStudent()]), 'GET /v1/sections': () => [SEC_10A, SEC_9B], ...routes })
    const api = createPeopleApi(stub.client)
    await loadStudents(api)
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    return { ...stub, actions: apiActions(api, client), invalidate }
  }

  it('addStudent posts to the API with API ids and one idempotency key, then marks the student new', async () => {
    const created = apiStudent({ id: U(500), admissionNo: 'APS-2026-0001', firstName: 'Aarav', lastName: 'Rao', enrolment: { id: U(501), sectionId: SEC_10A.id, section: SEC_10A, rollNo: 41, startsOn: '2026-10-03' }, guardians: [] })
    const { actions, calls, invalidate } = await setup({ 'POST /v1/students': () => created })
    const student = await actions.addStudent(
      { firstName: 'Aarav ', lastName: 'Rao', dob: '2012-01-01', gender: 'M', house: 'Ganga', sectionId: 'sec-10a', routeId: 'rt-1', stopName: 'Stop', guardians: [{ name: 'Mohan Rao', relation: 'father', phone: '+91 98450 00001', language: 'en', hasWhatsApp: true }], concessions: [] },
      { idempotencyKey: 'k-1' },
    )
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.body).toMatchObject({ firstName: 'Aarav', sectionId: SEC_10A.id, guardians: [{ phone: '+91 98450 00001', hasWhatsapp: true }] })
    expect(post.options).toMatchObject({ idempotencyKey: 'k-1' })
    expect(student.id).toBe(U(500))
    expect(student.routeId).toBe('rt-1') // transport kept in the cache's extras
    expect(isNewStudent(U(500))).toBe(true)
    expect(getStudent(U(500))?.rollNo).toBe(41)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: peopleKeys.students })
  })

  it("addStudent refuses a section the API doesn't have", async () => {
    const { actions } = await setup()
    await expect(actions.addStudent({ firstName: 'A', lastName: 'B', dob: '2012-01-01', gender: 'M', house: 'Ganga', sectionId: 'sec-3b', guardians: [], concessions: [] })).rejects.toThrow(/isn't on School OS/)
  })

  it('updateStudent sends core fields to the API and keeps transport on the mock store', async () => {
    const { actions, calls } = await setup({ [`PATCH /v1/students/${U(100)}`]: (body) => apiStudent({ firstName: (body as { firstName: string }).firstName }) })
    // The edit panel sends every field back; only what changed reaches the API (roll 12 and the house didn't).
    await actions.updateStudent('stu-rahul', { firstName: 'Rahul K', apaarId: '', house: 'Kaveri', rollNo: 12, routeId: 'rt-2', stopName: 'X' })
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ firstName: 'Rahul K', apaarId: null })
    expect(getStudent('stu-rahul')?.firstName).toBe('Rahul K')
    expect(useDataStore.getState().students.find((s) => s.id === 'stu-rahul')?.routeId).toBe('rt-2')
  })

  it('updateGuardian sends E.164 and refuses a bad number before calling the API', async () => {
    const { actions, calls } = await setup({ [`PATCH /v1/guardians/${U(200)}`]: () => ({}) })
    await actions.updateGuardian('gdn-suresh', { name: 'Suresh K Sharma', relation: 'father', phone: '+91 98450 22199', email: undefined })
    // The relation didn't change, so it isn't sent.
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ name: 'Suresh K Sharma', phone: '+919845022199', email: null })
    expect(getGuardian('gdn-suresh')?.name).toBe('Suresh K Sharma')
    await expect(actions.updateGuardian('gdn-suresh', { phone: '12' })).rejects.toThrow(/10-digit/)
  })

  it('addStudentDocument requests a ticket, PUTs the file, completes it and refreshes the list', async () => {
    const ticket: DocumentUploadTicket = {
      document: { id: U(600), ownerId: U(100), docType: 'Birth certificate', fileName: 'b.pdf', contentType: null, sizeBytes: null, maskedValue: null, uploadedAt: null },
      upload: { uploadId: U(601), method: 'PUT', url: '/api/dev/files/t', headers: { 'content-type': 'application/pdf' }, expiresAt: '' },
    }
    const done: ApiDocument = { ...ticket.document, contentType: 'application/pdf', sizeBytes: 3, uploadedAt: '2026-10-03T05:00:00Z' }
    const { actions, calls } = await setup({
      [`POST /v1/students/${U(100)}/documents`]: () => ticket,
      [`POST /v1/students/${U(100)}/documents/${U(600)}/complete`]: () => done,
      [`GET /v1/students/${U(100)}/documents`]: () => [done],
    })
    const put = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
    const file = new File(['pdf'], 'b.pdf', { type: '' })
    await actions.addStudentDocument({ studentId: 'stu-rahul', name: 'Birth certificate', fileName: 'b.pdf' }, file)
    expect(put).toHaveBeenCalledWith('/api/dev/files/t', expect.objectContaining({ method: 'PUT', body: file }))
    const complete = calls.find((c) => c.path.endsWith('/complete'))!
    expect(complete.body).toEqual({ docType: 'Birth certificate', fileName: 'b.pdf', contentType: 'application/pdf', sizeBytes: 3, uploadId: U(601) })
    expect(usePeopleCache.getState().documents['stu-rahul']?.[0]?.uploadedOn).toBe('2026-10-03')
    await expect(actions.addStudentDocument({ studentId: 'stu-rahul', name: 'X', fileName: 'x.exe' }, new File(['x'], 'x.exe'))).rejects.toThrow(/PDF, JPG or PNG/)
  })

  it("updateGuardian sends nothing the role can't see when only the name changed", async () => {
    const { actions, calls } = await setup({ [`PATCH /v1/guardians/${U(201)}`]: () => ({}) })
    usePeopleCache.getState().ingestStudents({ students: [], guardians: [{ ...usePeopleCache.getState().guardians['gdn-kavita']!, phone: '', email: undefined }], sections: [], ids: [] })
    await actions.updateGuardian('gdn-kavita', { name: 'Kavita S', relation: 'mother', phone: '', email: undefined, language: 'hi', hasWhatsApp: true })
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ name: 'Kavita S' })
  })

  it("updateStudentHealth leaves the emergency phone out when it didn't change", async () => {
    const { actions, calls } = await setup({ [`PUT /v1/students/${U(100)}/health`]: () => ({ studentId: U(100), bloodGroup: 'B+', updatedAt: null }) })
    usePeopleCache.getState().setHealth('stu-rahul', { studentId: 'stu-rahul', bloodGroup: 'B+', allergies: 'None', measurements: [], emergencyContact: { name: 'A', relation: 'Uncle', phone: '' } })
    await actions.updateStudentHealth('stu-rahul', { emergencyContact: { name: 'B', relation: 'Uncle', phone: '' } })
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ emergencyContact: { name: 'B', relation: 'Uncle' } })
  })

  it('updateStudentHealth clears the emergency phone with null when it was emptied', async () => {
    const { actions, calls } = await setup({ [`PUT /v1/students/${U(100)}/health`]: () => ({ studentId: U(100), updatedAt: null }) })
    usePeopleCache.getState().setHealth('stu-rahul', { studentId: 'stu-rahul', bloodGroup: 'B+', allergies: 'None', measurements: [], emergencyContact: { name: 'A', relation: 'Uncle', phone: '+91 98450 11111' } })
    await actions.updateStudentHealth('stu-rahul', { emergencyContact: { name: 'A', relation: 'Uncle', phone: '' } })
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ emergencyContact: { name: 'A', relation: 'Uncle', phone: null } })
  })

  it("doesn't write a mutation's answer into the next session's cache", async () => {
    clearCachesOnSessionChange()
    let answer: (value: ApiStudent) => void = () => undefined
    const { actions } = await setup({ 'POST /v1/students': () => new Promise<ApiStudent>((resolve) => (answer = resolve)) })
    const adding = actions.addStudent({ firstName: 'Late', lastName: 'Write', dob: '2012-01-01', gender: 'M', house: 'Ganga', sectionId: 'sec-10a', guardians: [], concessions: [] })
    await Promise.resolve()
    signInServer('teacher', 'stf-priya')
    answer(apiStudent({ id: U(800), admissionNo: 'APS-2026-0099' }))
    await expect(adding).rejects.toThrow(/session changed/)
    expect(usePeopleCache.getState().students[U(800)]).toBeUndefined()
  })

  it('addStaff sends basic pay only for a role with the salaries field rule', async () => {
    const { actions, calls } = await setup({ 'POST /v1/staff': () => apiStaff({ id: U(701), employeeId: 'APS-T-027', classTeacherOf: [] }) })
    useSession.setState({ permissions: { scope: 'school', modules: {}, fields: { salaries: false }, fixed: [] } as unknown as MeResponse['permissions'] })
    await actions.addStaff({ name: 'No Pay', gender: 'F', phone: '+91 98450 00003', joiningDate: '2026-10-05', employmentType: 'Permanent', type: 'teaching', department: 'Mathematics', designation: 'TGT', subjectIds: [], sectionIds: [], salary: { basic: 40_000, allowances: [], deductions: [] } })
    expect(calls.find((c) => c.path === '/v1/staff')!.body).not.toHaveProperty('basicPayPaise')
  })

  it('addStaff creates the record and keeps subjects and the salary structure as extras', async () => {
    const { actions, calls } = await setup({ 'POST /v1/staff': () => apiStaff({ id: U(700), employeeId: 'APS-T-026', name: 'New Teacher', classTeacherOf: [] }) })
    useSession.setState({ permissions: { scope: 'school', modules: {}, fields: { salaries: true }, fixed: [] } as unknown as MeResponse['permissions'] })
    const salary = { basic: 40_000, allowances: [{ name: 'HRA', amount: 8_000 }], deductions: [] }
    const member = await actions.addStaff({ name: 'New Teacher', gender: 'F', phone: '+91 98450 00002', joiningDate: '2026-10-05', employmentType: 'Probation', type: 'teaching', department: 'Mathematics', designation: 'TGT', subjectIds: ['sub-mat'], sectionIds: ['sec-10a'], salary })
    expect(calls.find((c) => c.path === '/v1/staff')!.body).toMatchObject({ staffType: 'teaching', employmentType: 'probation', basicPayPaise: 4_000_000 })
    expect(member.employeeId).toBe('APS-T-026')
    expect(member.salary.allowances).toEqual(salary.allowances)
    expect(member.subjectIds).toEqual(['sub-mat'])
  })
})

describe('actions in a mock session', () => {
  it('run the store actions', async () => {
    useSession.setState({ source: 'mock' })
    const { peopleActions } = await import('@/data/people/actions')
    await peopleActions('mock').updateStudent('stu-rahul', { firstName: 'Rahul M' })
    expect(useDataStore.getState().students.find((s) => s.id === 'stu-rahul')?.firstName).toBe('Rahul M')
  })
})

// ── Plumbing ─────────────────────────────────────────────────────────────────────────────────────────────────────

describe('loaders and caches', () => {
  it('combine loaders: an error wins, then pending', () => {
    const retry = vi.fn()
    const pending = { status: 'pending' as const, error: null, retry }
    const failed = { status: 'error' as const, error: new Error('x'), retry }
    expect(combineLoaders(READY, pending).status).toBe('pending')
    const combined = combineLoaders(pending, failed, READY)
    expect(combined.status).toBe('error')
    combined.retry()
    expect(retry).toHaveBeenCalledTimes(1)
    expect(fromQuery({ isPending: false, isError: true, error: new Error('x'), data: 3, refetch: vi.fn() }).status).toBe('success')
    expect(fromQuery({ isPending: false, isError: true, error: new Error('x'), data: undefined, refetch: vi.fn() }).status).toBe('error')
  })

  it("don't retry refusals", () => {
    expect(shouldRetry(0, new ApiError({ code: 'forbidden', status: 403, message: '' }))).toBe(false)
    expect(shouldRetry(0, new ApiError({ code: 'network_error', status: 0, message: '' }))).toBe(true)
    expect(shouldRetry(1, new Error('x'))).toBe(false)
  })

  it('clear when the person changes', async () => {
    clearCachesOnSessionChange()
    signInServer('admin', 'stf-ramesh')
    const { client } = stubClient({ 'GET /v1/students': () => page([apiStudent()]) })
    await loadStudents(createPeopleApi(client))
    expect(usePeopleCache.getState().loaded.students).toBe(true)
    signInServer('teacher', 'stf-priya')
    expect(usePeopleCache.getState().loaded.students).toBe(false)
  })

  it("drop a load that answers after the person changed", async () => {
    clearCachesOnSessionChange()
    signInServer('admin', 'stf-ramesh')
    let answer: (value: Page<ApiStudent>) => void = () => undefined
    const { client } = stubClient({ 'GET /v1/students': () => new Promise<Page<ApiStudent>>((resolve) => (answer = resolve)) })
    const load = loadStudents(createPeopleApi(client))
    await Promise.resolve()
    signInServer('teacher', 'stf-priya')
    answer(page([apiStudent()]))
    await expect(load).rejects.toThrow(/session changed/)
    expect(usePeopleCache.getState().loaded.students).toBe(false)
    expect(usePeopleCache.getState().students).toEqual({})
  })

  it('page through a whole list', async () => {
    const load = vi.fn(async (p: number, limit: number) => ({ items: Array.from({ length: p < 3 ? limit : 1 }, (_, i) => p * 10 + i), total: 2 * limit + 1, page: p, limit }))
    expect(await fetchAllPages(load, 2)).toHaveLength(5)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('accept only the document types the API takes', () => {
    expect(contentTypeOf({ name: 'scan.JPG', type: '' })).toBe('image/jpeg')
    expect(contentTypeOf({ name: 'x', type: 'application/pdf' })).toBe('application/pdf')
    expect(contentTypeOf({ name: 'x.docx', type: '' })).toBeNull()
  })
})
