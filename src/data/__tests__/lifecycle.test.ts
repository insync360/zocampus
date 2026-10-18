// Prompt 34's student lifecycle data layer: the history and certificate loaders (a refusal loads as nothing), the
// writes (the body sent, one idempotency key, the people cache following, the queries marked stale), the people
// cache's students who have left (found by id, never listed), how the profile words a history, and a mock session,
// which fetches and writes nothing. The API client is a stub.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiSection, ApiStudent, Page } from '@shared/people'
import type { ApiCertificate, ApiStudentLifecycle, TransferCertificateData } from '@shared/student-lifecycle'
import { ApiError, type ApiClient } from '@/lib/api'
import { getAllStudents, getStudent } from '@/mock'
import { useDataStore } from '@/store/data'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { queryClient } from '@/data/queryClient'
import { attendanceKeys } from '@/data/attendance/loaders'
import { dashboardKeys } from '@/data/dashboards/loaders'
import { feesKeys } from '@/data/fees/loaders'
import { createPeopleApi } from '@/data/people/api'
import { loadFormerStudents, loadSections, loadStudentFile, loadStudents, peopleKeys } from '@/data/people/loaders'
import { createLifecycleApi } from '@/data/lifecycle/api'
import { apiActions, duesRefusal, isStatusMoved, lifecycleActions } from '@/data/lifecycle/actions'
import { lifecycleKeys, loadCertificate, loadLifecycle } from '@/data/lifecycle/loaders'
import { attendanceLine, certificateForLeaving, currentEnrolment, duesLine, eventBy, eventTitle, lastDayOf, moneyOfPaise, STATUS_LABEL } from '@/data/lifecycle/read'

const U = (n: number) => `0199e000-0000-7000-8000-${String(n).padStart(12, '0')}`
const SEC_10A: ApiSection = { id: U(1), className: '10', sectionName: 'A', label: '10-A', academicYearId: U(2), room: null, classTeacherId: null, classSortOrder: 10 }
const SEC_9B: ApiSection = { id: U(3), className: '9', sectionName: 'B', label: '9-B', academicYearId: U(2), room: null, classTeacherId: null, classSortOrder: 9 }
const RAHUL = U(100)
const MEERA = U(110)

function apiStudent(over: Partial<ApiStudent> = {}): ApiStudent {
  return {
    id: RAHUL,
    admissionNo: 'APS-2017-0412',
    firstName: 'Rahul',
    lastName: 'Sharma',
    dob: '2010-09-04',
    gender: 'M',
    house: 'Kaveri',
    apaarId: null,
    status: 'active',
    enrolment: { id: U(101), sectionId: SEC_10A.id, section: SEC_10A, rollNo: 12, startsOn: '2026-04-01' },
    guardians: [],
    lastNoteOn: null,
    createdAt: '2026-10-01T00:00:00Z',
    ...over,
  }
}
const withdrawn = (over: Partial<ApiStudent> = {}) => apiStudent({ status: 'withdrawn', enrolment: null, ...over })

const DATA: TransferCertificateData = {
  school: { name: 'Aarambh Public School', address: '12 Lake Road', city: 'Bengaluru', state: 'Karnataka', board: 'CBSE' },
  student: { name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', dob: '2010-09-04', gender: 'M', apaarId: null, fatherName: 'Suresh Sharma', motherName: 'Kavita Sharma', guardianName: null },
  admittedOn: '2017-06-05',
  admittedClass: '1',
  lastClass: '10-A',
  lastYear: '2026-27',
  leftOn: '2026-10-09',
  reason: 'Transfer to another school',
  result: null,
  attendance: { present: 91, marked: 98 },
  duesPaise: 0,
  conduct: 'Good',
  remarks: null,
}
const CERT: ApiCertificate = { id: U(700), kind: 'transfer', certificateNo: 'TC/2026-27/001', studentId: RAHUL, issuedOn: '2026-10-11', issuedByName: 'Ramesh Pai', data: DATA }

const history = (over: Partial<ApiStudentLifecycle> = {}): ApiStudentLifecycle => ({
  studentId: RAHUL,
  status: 'active',
  events: [],
  enrolments: [{ id: U(101), yearLabel: '2026-27', className: '10', sectionName: 'A', label: '10-A', rollNo: 12, status: 'active', startsOn: '2026-04-01', endsOn: null }],
  certificates: [],
  ...over,
})

const page = <T>(items: T[]): Page<T> => ({ items, total: items.length, page: 1, limit: 500 })
const queryOf = (options: unknown) => (options as { query?: Record<string, unknown> } | undefined)?.query ?? {}

type Call = { method: string; path: string; body?: unknown; options?: unknown }

/** A stub ApiClient: answers by method and path (the handler also gets the call's options), records every call. */
function stubClient(routes: Record<string, (body: unknown, options: unknown) => unknown>) {
  const calls: Call[] = []
  const handle = (method: string) => async (path: string, bodyOrOptions?: unknown, maybeOptions?: unknown) => {
    const read = method === 'GET' || method === 'DELETE'
    const body = read ? undefined : bodyOrOptions
    const options = read ? bodyOrOptions : maybeOptions
    calls.push({ method, path, body, options })
    const route = routes[`${method} ${path}`]
    if (!route) throw new ApiError({ code: 'not_found', status: 404, message: `no stub for ${method} ${path}` })
    return route(body, options)
  }
  const client = { get: handle('GET'), post: handle('POST'), put: handle('PUT'), patch: handle('PATCH'), delete: handle('DELETE') } as unknown as ApiClient
  return { client, calls }
}

/** A real school (the API's ids are the app's ids), signed in as the admin. */
function signIn(subdomain = 'greenfield') {
  useSession.setState({
    source: 'server',
    serverRole: 'admin',
    school: { name: 'Greenfield School', subdomain },
    currentRole: 'admin',
    currentUser: { id: U(900), name: 'Office Admin', title: '', kind: 'staff' },
    permissions: null,
    viewYear: null,
  })
}

/** The students list with or without the former students, as GET /students answers by `status`. */
const studentsRoute = (active: ApiStudent[], former: ApiStudent[] = []) => (_body: unknown, options: unknown) => {
  const status = queryOf(options).status
  if (status === 'withdrawn') return page(former.filter((s) => s.status === 'withdrawn'))
  if (status === 'graduated') return page(former.filter((s) => s.status === 'graduated'))
  return page(active)
}

beforeEach(() => {
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null, viewYear: null })
  vi.restoreAllMocks()
})

// ── Loaders ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('lifecycle loaders', () => {
  it("asks for the student's history by the API's id, and loads a refusal as nothing", async () => {
    signIn()
    const stub = stubClient({
      'GET /v1/students': studentsRoute([apiStudent()]),
      [`GET /v1/students/${RAHUL}/lifecycle`]: () => history(),
    })
    await loadStudents(createPeopleApi(stub.client))
    const api = createLifecycleApi(stub.client)
    expect((await loadLifecycle(RAHUL, api))?.status).toBe('active')
    // A student the API doesn't have (404), and an id that can't be named to the API at all.
    expect(await loadLifecycle(U(555), api)).toBeNull()
    const before = stub.calls.length
    expect(await loadLifecycle('stu-unknown', api)).toBeNull()
    expect(stub.calls.length).toBe(before)
  })

  it('maps a bridged demo id to the API id, and rethrows a failure that is not a refusal', async () => {
    signIn('aarambh')
    const stub = stubClient({
      'GET /v1/students': studentsRoute([apiStudent()]),
      [`GET /v1/students/${RAHUL}/lifecycle`]: () => {
        throw new ApiError({ code: 'internal_error', status: 500, message: 'boom' })
      },
    })
    await loadStudents(createPeopleApi(stub.client))
    await expect(loadLifecycle('stu-rahul', createLifecycleApi(stub.client))).rejects.toMatchObject({ status: 500 })
    expect(stub.calls.at(-1)?.path).toBe(`/v1/students/${RAHUL}/lifecycle`)
  })

  it('loads a certificate as issued, and nothing for one the role may not read', async () => {
    const stub = stubClient({
      [`GET /v1/certificates/${CERT.id}`]: () => CERT,
      [`GET /v1/certificates/${U(701)}`]: () => {
        throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
      },
    })
    const api = createLifecycleApi(stub.client)
    expect((await loadCertificate(CERT.id, api))?.data.student.name).toBe('Rahul Sharma')
    expect(await loadCertificate(U(701), api)).toBeNull()
    expect(await loadCertificate(U(702), api)).toBeNull()
  })
})

// ── Actions ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('lifecycle actions', () => {
  async function setup(routes: Record<string, (body: unknown, options: unknown) => unknown> = {}, active = [apiStudent(), apiStudent({ id: MEERA, admissionNo: 'APS-2018-0007', firstName: 'Meera' })]) {
    signIn()
    const stub = stubClient({ 'GET /v1/students': studentsRoute(active), 'GET /v1/sections': () => [SEC_10A, SEC_9B], ...routes })
    const people = createPeopleApi(stub.client)
    await loadStudents(people)
    await loadSections(people)
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const invalidated = () => invalidate.mock.calls.map(([filters]) => (filters as { queryKey: readonly unknown[] }).queryKey)
    return { ...stub, people, client, invalidated, actions: apiActions(createLifecycleApi(stub.client), client) }
  }

  it('withdraws a student: the body, one key, the cache and the stale queries', async () => {
    const { actions, calls, client, invalidated, people } = await setup({
      [`POST /v1/students/${RAHUL}/withdraw`]: () => ({ student: withdrawn(), certificate: CERT }),
    })
    const result = await actions.withdrawStudent(
      RAHUL,
      { effectiveOn: '2026-10-09', reasonCode: 'transfer', note: '  Moving to Pune  ', certificate: { conduct: ' Good ', remarks: '', allowDues: false } },
      { idempotencyKey: 'k-withdraw' },
    )
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.body).toEqual({ effectiveOn: '2026-10-09', reasonCode: 'transfer', note: 'Moving to Pune', certificate: { kind: 'transfer', conduct: 'Good' } })
    expect(post.options).toEqual({ idempotencyKey: 'k-withdraw' })
    expect(result.certificate?.certificateNo).toBe('TC/2026-27/001')

    // The profile follows at once: the student is found, has left, and has no class.
    expect(getStudent(RAHUL)).toMatchObject({ status: 'withdrawn', sectionId: '', rollNo: 0 })
    // The certificate opens on the print page without another request.
    expect(client.getQueryData(lifecycleKeys.certificate(CERT.id))).toEqual(CERT)
    expect(invalidated()).toEqual(
      expect.arrayContaining([peopleKeys.students, peopleKeys.student(RAHUL), lifecycleKeys.student(RAHUL), feesKeys.all, dashboardKeys.all, attendanceKeys.all]),
    )

    // The list reloads without the student, who is still found by id.
    await loadStudents(createPeopleApi(stubClient({ 'GET /v1/students': studentsRoute([apiStudent({ id: MEERA, admissionNo: 'APS-2018-0007', firstName: 'Meera' })]) }).client))
    expect(getAllStudents().map((s) => s.id)).toEqual([MEERA])
    expect(getStudent(RAHUL)?.status).toBe('withdrawn')
    void people
  })

  it('sends only what was filled in, and no certificate unless one was asked for', async () => {
    const { actions, calls } = await setup({ [`POST /v1/students/${RAHUL}/withdraw`]: () => ({ student: withdrawn(), certificate: null }) })
    const result = await actions.withdrawStudent(RAHUL, { reasonCode: 'relocation', note: '   ' })
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ reasonCode: 'relocation' })
    expect(result.certificate).toBeNull()
  })

  it('reports fees still due as an amount, and leaves the cache alone (nothing was written)', async () => {
    const { actions, invalidated } = await setup({
      [`POST /v1/students/${RAHUL}/withdraw`]: () => {
        throw new ApiError({ code: 'conflict', status: 409, message: 'Fees are still due.', details: { reason: 'dues', duesPaise: 2_000_000 } })
      },
    })
    const error = await actions.withdrawStudent(RAHUL, { reasonCode: 'transfer', certificate: {} }).catch((e: unknown) => e)
    expect(duesRefusal(error)).toBe(2_000_000)
    expect(isStatusMoved(error)).toBe(false)
    expect(getStudent(RAHUL)?.status).toBe('active')
    expect(getAllStudents()).toHaveLength(2)
    expect(invalidated()).toEqual([])
    // Any other failure is not a dues refusal.
    expect(duesRefusal(new ApiError({ code: 'conflict', status: 409, message: 'x', details: { reason: 'still_active' } }))).toBeNull()
    expect(duesRefusal(new Error('offline'))).toBeNull()
  })

  it('issues anyway once the office has seen the dues', async () => {
    const { actions, calls } = await setup({ [`POST /v1/students/${RAHUL}/certificates`]: () => CERT })
    await actions.issueTransferCertificate(RAHUL, { conduct: 'Very good', remarks: 'Left mid-term', allowDues: true }, { idempotencyKey: 'k-cert' })
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.body).toEqual({ kind: 'transfer', conduct: 'Very good', remarks: 'Left mid-term', allowDues: true })
    expect(post.options).toEqual({ idempotencyKey: 'k-cert' })
  })

  it('issues the transfer certificate: cached for the print page, the history marked stale', async () => {
    const { actions, client, invalidated } = await setup({ [`POST /v1/students/${RAHUL}/certificates`]: () => CERT })
    const issued = await actions.issueTransferCertificate(RAHUL, { conduct: 'Good' })
    expect(issued.certificateNo).toBe('TC/2026-27/001')
    expect(client.getQueryData(lifecycleKeys.certificate(CERT.id))).toEqual(CERT)
    expect(invalidated()).toEqual([lifecycleKeys.student(RAHUL)])
  })

  it("reinstates into a section of the year in view, by the section's API id", async () => {
    const back = apiStudent({ status: 'active', enrolment: { id: U(102), sectionId: SEC_9B.id, section: SEC_9B, rollNo: 31, startsOn: '2026-10-11' } })
    const { actions, calls, invalidated, people } = await setup({
      'GET /v1/students': studentsRoute([apiStudent({ id: MEERA, admissionNo: 'APS-2018-0007', firstName: 'Meera' })], [withdrawn()]),
      [`POST /v1/students/${RAHUL}/reinstate`]: () => ({ student: back }),
    })
    await loadFormerStudents(people)
    expect(getStudent(RAHUL)?.status).toBe('withdrawn')
    expect(getAllStudents().map((s) => s.id)).toEqual([MEERA])

    await actions.reinstateStudent(RAHUL, { sectionId: SEC_9B.id, rollNo: 31, note: ' Family moved back ' }, { idempotencyKey: 'k-back' })
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.body).toEqual({ sectionId: SEC_9B.id, rollNo: 31, note: 'Family moved back' })
    expect(post.options).toEqual({ idempotencyKey: 'k-back' })
    expect(getStudent(RAHUL)).toMatchObject({ status: 'active', sectionId: SEC_9B.id, rollNo: 31 })
    // Back in the list at once.
    expect(getAllStudents().map((s) => s.id)).toContain(RAHUL)
    expect(invalidated()).toEqual(expect.arrayContaining([peopleKeys.students, lifecycleKeys.student(RAHUL)]))
  })

  it('leaves the roll number out when none was typed', async () => {
    const back = apiStudent({ enrolment: { id: U(102), sectionId: SEC_9B.id, section: SEC_9B, rollNo: 32, startsOn: '2026-10-11' } })
    const { actions, calls } = await setup({ [`POST /v1/students/${RAHUL}/reinstate`]: () => ({ student: back }) })
    await actions.reinstateStudent(RAHUL, { sectionId: SEC_9B.id, note: 'Back' })
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ sectionId: SEC_9B.id, note: 'Back' })
  })

  it('refreshes what is on screen when the status had already moved, and still reports the refusal', async () => {
    const { actions, invalidated } = await setup({
      [`POST /v1/students/${RAHUL}/withdraw`]: () => {
        throw new ApiError({ code: 'transition_refused', status: 409, message: 'This student has already left.' })
      },
    })
    const error = await actions.withdrawStudent(RAHUL, { reasonCode: 'other' }).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'transition_refused', message: 'This student has already left.' })
    expect(isStatusMoved(error)).toBe(true)
    expect(invalidated()).toEqual(expect.arrayContaining([peopleKeys.students, peopleKeys.student(RAHUL), lifecycleKeys.student(RAHUL)]))
  })

  it("surfaces an archived year's refusal with the server's own words", async () => {
    const { actions } = await setup({
      [`POST /v1/students/${RAHUL}/withdraw`]: () => {
        throw new ApiError({ code: 'year_archived', status: 409, message: '2026-27 is archived: its records can be read, not changed. Switch to the current year to make changes.' })
      },
    })
    await expect(actions.withdrawStudent(RAHUL, { reasonCode: 'other' })).rejects.toThrow('2026-27 is archived')
  })

  it('refuses an id the API was never given', async () => {
    const { actions, calls } = await setup()
    const before = calls.length
    await expect(actions.withdrawStudent('stu-not-loaded', { reasonCode: 'other' })).rejects.toThrow(/isn't on School OS/)
    await expect(actions.reinstateStudent(RAHUL, { sectionId: 'sec-unknown', note: 'Back' })).rejects.toThrow(/isn't on School OS/)
    expect(calls.length).toBe(before)
  })

  it('does nothing in a mock session', async () => {
    const actions = lifecycleActions('mock')
    await expect(actions.withdrawStudent('stu-rahul', { reasonCode: 'transfer' })).rejects.toThrow(/signed-in school/)
    await expect(actions.reinstateStudent('stu-rahul', { sectionId: 'sec-10a', note: 'Back' })).rejects.toThrow(/signed-in school/)
    await expect(actions.issueTransferCertificate('stu-rahul', {})).rejects.toThrow(/signed-in school/)
    // The mock student is untouched.
    expect(getStudent('stu-rahul')?.status).toBeUndefined()
  })
})

// ── Students who have left, in the people cache ──────────────────────────────────────────────────────────────────

describe('former students in the people cache', () => {
  const GRAD = apiStudent({ id: U(120), admissionNo: 'APS-2014-0033', firstName: 'Arjun', lastName: 'Rao', status: 'graduated', enrolment: null })

  it('loads them beside the list: found by id, never listed, sorted by name', async () => {
    signIn()
    const stub = stubClient({ 'GET /v1/students': studentsRoute([apiStudent({ id: MEERA, admissionNo: 'APS-2018-0007', firstName: 'Meera' })], [withdrawn(), GRAD]) })
    const api = createPeopleApi(stub.client)
    await loadStudents(api)
    const former = await loadFormerStudents(api)
    expect(former).toEqual([
      { id: GRAD.id, name: 'Arjun Rao', admissionNo: 'APS-2014-0033', status: 'graduated' },
      { id: RAHUL, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', status: 'withdrawn' },
    ])
    expect(stub.calls.filter((c) => queryOf(c.options).status).map((c) => queryOf(c.options).status)).toEqual(expect.arrayContaining(['withdrawn', 'graduated']))
    expect(getAllStudents().map((s) => s.id)).toEqual([MEERA])
    expect(getStudent(GRAD.id)?.status).toBe('graduated')
    expect(usePeopleCache.getState().loaded.rosters).not.toContain('')

    // A whole-list reload keeps them out of the list and still found; the profile's own load neither lists them.
    await loadStudents(api)
    expect(getAllStudents().map((s) => s.id)).toEqual([MEERA])
    expect(getStudent(RAHUL)?.status).toBe('withdrawn')
    const file = stubClient({
      [`GET /v1/students/${RAHUL}`]: () => withdrawn(),
      [`GET /v1/students/${RAHUL}/notes`]: () => [],
      [`GET /v1/students/${RAHUL}/health`]: () => ({ bloodGroup: null, allergies: [], measurements: [], emergencyContact: null }),
      [`GET /v1/students/${RAHUL}/documents`]: () => [],
    })
    await loadStudentFile(RAHUL, createPeopleApi(file.client)).catch(() => undefined)
    expect(getAllStudents().map((s) => s.id)).toEqual([MEERA])
  })

  it('still drops an active student the list no longer names (out of scope, or removed elsewhere)', async () => {
    signIn()
    await loadStudents(createPeopleApi(stubClient({ 'GET /v1/students': studentsRoute([apiStudent(), apiStudent({ id: MEERA, admissionNo: 'APS-2018-0007', firstName: 'Meera' })]) }).client))
    await loadStudents(createPeopleApi(stubClient({ 'GET /v1/students': studentsRoute([apiStudent()]) }).client))
    expect(getStudent(MEERA)).toBeUndefined()
  })

  it("lists a student who left with the class they ended an archived year in (that year's own list)", async () => {
    signIn()
    const archived = withdrawn({ enrolment: { id: U(101), sectionId: SEC_10A.id, section: SEC_10A, rollNo: 12, startsOn: '2026-04-01' } })
    await loadStudents(createPeopleApi(stubClient({ 'GET /v1/students': studentsRoute([archived]) }).client))
    expect(getAllStudents().map((s) => [s.id, s.status, s.rollNo])).toEqual([[RAHUL, 'withdrawn', 12]])
  })
})

// ── Words ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('how a history reads', () => {
  it('says each kind of event in words', () => {
    const e = (over: Partial<Parameters<typeof eventTitle>[0]>) => eventTitle({ kind: 'admitted', fromSection: null, toSection: null, reasonCode: null, ...over })
    expect(e({ kind: 'admitted', toSection: '9-B' })).toBe('Admitted to 9-B')
    expect(e({ kind: 'section_changed', fromSection: '9-B', toSection: '9-A' })).toBe('Section changed 9-B → 9-A')
    expect(e({ kind: 'withdrawn', fromSection: '9-A', reasonCode: 'relocation' })).toBe('Withdrawn (Family is relocating)')
    expect(e({ kind: 'reinstated', toSection: '9-A' })).toBe('Reinstated in 9-A')
    expect(e({ kind: 'promoted', fromSection: '9-B', toSection: '10-B' })).toBe('Promoted 9-B → 10-B')
    expect(e({ kind: 'detained', fromSection: '9-B', toSection: '9-B' })).toBe('Detained in 9-B')
    expect(e({ kind: 'graduated', fromSection: '10-A' })).toBe('Graduated from 10-A')
    expect(eventBy({ byRollover: true, byName: 'Ramesh Pai' })).toBe('by the year rollover (Ramesh Pai)')
    expect(eventBy({ byRollover: false, byName: 'Ramesh Pai' })).toBe('by Ramesh Pai')
    expect(STATUS_LABEL.graduated).toBe('Graduated (alumni)')
  })

  it('finds the certificate of the present leaving, not an earlier one', () => {
    const event = (kind: 'withdrawn' | 'reinstated', at: string, id: number) => ({
      id: U(id),
      kind,
      effectiveOn: at.slice(0, 10),
      fromStatus: null,
      toStatus: 'withdrawn' as const,
      yearLabel: '2026-27',
      fromSection: null,
      toSection: null,
      reasonCode: null,
      note: null,
      byRollover: false,
      byName: 'Ramesh Pai',
      at,
    })
    const summary = (no: string, issuedOn: string, id: number, eventId: number) => ({ id: U(id), kind: 'transfer' as const, certificateNo: no, issuedOn, issuedByName: 'Ramesh Pai', eventId: U(eventId), leftOn: '2026-07-01' })
    const old = summary('TC/2026-27/001', '2026-07-02', 1, 10)
    const first = history({ status: 'withdrawn', events: [event('withdrawn', '2026-07-01T05:00:00Z', 10)], certificates: [old] })
    expect(certificateForLeaving(first)?.certificateNo).toBe('TC/2026-27/001')

    // Reinstated and withdrawn again (even on the same day): the first certificate isn't this leaving's.
    const again = history({
      status: 'withdrawn',
      events: [event('withdrawn', '2026-07-02T09:00:00Z', 12), event('reinstated', '2026-07-02T07:00:00Z', 11), event('withdrawn', '2026-07-01T05:00:00Z', 10)],
      certificates: [old],
    })
    expect(certificateForLeaving(again)).toBeNull()
    expect(certificateForLeaving({ ...again, certificates: [summary('TC/2026-27/004', '2026-07-02', 2, 12), old] })?.certificateNo).toBe('TC/2026-27/004')
    // An active student has none to print, whatever was issued before.
    expect(certificateForLeaving(history({ status: 'active', certificates: [old] }))).toBeNull()
    expect(certificateForLeaving(undefined)).toBeNull()
  })

  it("takes the place that has begun, not next year's, as the student's class today", () => {
    const place = (yearLabel: string, startsOn: string, id: number) => ({ id: U(id), yearLabel, className: '10', sectionName: 'A', label: '10-A', rollNo: 1, status: 'active' as const, startsOn, endsOn: null })
    // Newest year first: already placed in 2027-28, still in class in 2026-27.
    const placed = history({ enrolments: [place('2027-28', '2027-04-01', 301), place('2026-27', '2026-04-01', 302)] })
    expect(currentEnrolment(placed, '2026-10-11')?.yearLabel).toBe('2026-27')
    expect(currentEnrolment(placed, '2027-04-01')?.yearLabel).toBe('2027-28')
    // Only a place that hasn't begun: nothing to check a last day against.
    expect(currentEnrolment(history({ enrolments: [place('2027-28', '2027-04-01', 301)] }), '2026-10-11')).toBeNull()
  })

  it('takes the leaving recorded last as the present one, whatever its date', () => {
    const ev = (kind: 'withdrawn' | 'reinstated', effectiveOn: string, at: string, id: number, byRollover = false) => ({
      id: U(id),
      kind,
      effectiveOn,
      fromStatus: null,
      toStatus: 'withdrawn' as const,
      yearLabel: '2026-27',
      fromSection: null,
      toSection: null,
      reasonCode: null,
      note: null,
      byRollover,
      byName: 'Ramesh Pai',
      at,
    })
    const certA = { id: U(801), kind: 'transfer' as const, certificateNo: 'TC/2026-27/001', issuedOn: '2027-04-03', issuedByName: 'Ramesh Pai', eventId: U(401), leftOn: '2027-04-03' }
    // Withdrawn 3 Apr (certificate A), reinstated 6 Apr, then the rollover's "leave", recorded later but dated 31 Mar.
    const events = [ev('withdrawn', '2027-03-31', '2027-04-07T04:00:00Z', 403, true), ev('reinstated', '2027-04-06', '2027-04-06T05:00:00Z', 402), ev('withdrawn', '2027-04-03', '2027-04-03T05:00:00Z', 401)]
    const now = history({ status: 'withdrawn', events, certificates: [certA] })
    // By date the 3 April leaving would look latest; the list's order is what counts.
    expect([...events].sort((a, b) => b.effectiveOn.localeCompare(a.effectiveOn))[0]!.id).toBe(U(402))
    // Certificate A isn't the present leaving's, so "Issue transfer certificate" is offered.
    expect(certificateForLeaving(now)).toBeNull()
    const certB = { ...certA, id: U(802), certificateNo: 'TC/2026-27/002', eventId: U(403), leftOn: '2027-03-31' }
    expect(certificateForLeaving({ ...now, certificates: [certB, certA] })?.certificateNo).toBe('TC/2026-27/002')
  })

  it('words the money, the fees line and the attendance of a certificate', () => {
    expect(moneyOfPaise(2_000_000)).toBe('₹20,000')
    expect(moneyOfPaise(64_050)).toBe('₹640.50')
    expect(duesLine({ duesPaise: 0 })).toBe('All dues cleared')
    expect(duesLine({ duesPaise: 2_000_000 })).toBe('₹20,000 due')
    expect(attendanceLine(DATA)).toBe('91 of 98 days marked (92.9%)')
    expect(attendanceLine({ attendance: null })).toBeNull()
    expect(currentEnrolment(history(), '2026-10-11')?.startsOn).toBe('2026-04-01')
    expect(currentEnrolment(history({ enrolments: [] }), '2026-10-11')).toBeNull()
    // endsOn is the first day off the register: the last day is the day before.
    expect(lastDayOf('2026-10-10')).toBe('2026-10-09')
    expect(lastDayOf('2027-04-01')).toBe('2027-03-31')
    expect(lastDayOf('2028-03-01')).toBe('2028-02-29')
    expect(lastDayOf(null)).toBeNull()
  })
})
