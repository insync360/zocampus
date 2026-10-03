// The attendance data layer (Prompt 13): the '@/mock' register selectors read the attendance cache in an API session
// (falling back to the mock only for the demo school's days not loaded), loaders fill the cache through the demo
// bridge, a submission that can't reach the API waits in the phone's queue and is resent with the same key, and the
// queue only ever sends a person's own submissions. The API client is a stub that keeps registers like the server
// (one per slot, a resend with the same key gets the first answer), so no server is needed.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiOpenRegister, ApiRegister, ApiRegisterSummary, MarkStatus, SubmitRegisterBody } from '@shared/attendance'
import { registerCounts } from '@shared/attendance'
import type { MeResponse } from '@shared/auth'
import { ApiError, type ApiClient } from '@/lib/api'
import { getApprovedLeave, getCorrections, getPendingSubmission, getPeriodRegister, getRegisterRecords, getRegisterSummaries, TODAY_ISO } from '@/mock'
import { students as fixtureStudents } from '@/mock/data/students'
import { useDataStore } from '@/store/data'
import { useAttendanceCache } from '@/store/attendanceCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createAttendanceApi } from '@/data/attendance/api'
import { loadOpenRegister, loadRegisterRange, loadRegistersOn } from '@/data/attendance/loaders'
import { apiActions, attendanceActions, flushSavedSubmissions } from '@/data/attendance/actions'
import { createSubmissionQueue, isRetryable, MemoryQueueStore, type QueuedSubmission } from '@/data/attendance/queue'

const U = (n: number) => `0199b000-0000-7000-8000-${String(n).padStart(12, '0')}`
const SECTION_10A = { id: U(1), className: '10', sectionName: 'A', label: '10-A' }
const PRIYA = { staffId: U(30), employeeId: 'APS-T-001', name: 'Priya Sharma' }
const tenA = fixtureStudents.filter((s) => s.sectionId === 'sec-10a').sort((a, b) => a.rollNo - b.rollNo)
/** API ids for the mock's 10-A students (the demo bridge maps them back by admission number). */
const apiIdOf = new Map(tenA.map((s, i) => [s.id, U(1000 + i)]))
const roster = tenA.map((s) => ({ id: apiIdOf.get(s.id)!, admissionNo: s.admissionNo, firstName: s.firstName, lastName: s.lastName, rollNo: s.rollNo }))

function summary(over: Partial<ApiRegisterSummary> = {}): ApiRegisterSummary {
  return {
    id: U(500),
    section: SECTION_10A,
    date: TODAY_ISO,
    period: null,
    submittedAt: '2026-09-10T03:25:00.000Z',
    markedAt: '08:55',
    markedBy: PRIYA,
    counts: { total: 40, present: 37, late: 1, halfday: 0, absent: 2, leave: 1 },
    corrections: 0,
    ...over,
  }
}

function signInServer(subdomain = 'aarambh', userId = 'stf-priya') {
  const me = { activeRole: 'teacher' } as Pick<MeResponse, 'activeRole'>
  useSession.setState({
    source: 'server',
    serverRole: me.activeRole,
    school: { name: 'School', subdomain },
    currentRole: 'teacher',
    currentUser: { id: userId, name: 'Priya Sharma', title: '', kind: 'staff' },
    permissions: null,
  })
}

/** A stub API that behaves like the server for submissions: one register per slot, keys replay. */
function fakeServer() {
  const bySlot = new Map<string, ApiRegister>()
  const byKey = new Map<string, ApiRegister>()
  const calls: { method: string; path: string; body?: unknown; key?: string }[] = []
  let failNext = 0
  const toRegister = (body: SubmitRegisterBody, id: string): ApiRegister => ({
    ...summary({ id, date: body.date, period: body.period, markedAt: '13:10', counts: registerCounts(body.marks.map((m) => m.status)) }),
    marks: body.marks,
    correctionList: [],
  })
  const client = {
    get: async (path: string, options?: { query?: Record<string, unknown> }) => {
      calls.push({ method: 'GET', path })
      if (path.endsWith('/open')) {
        const q = options?.query ?? {}
        const open: ApiOpenRegister = {
          section: SECTION_10A,
          date: String(q.date),
          period: q.period ? Number(q.period) : null,
          roster,
          register: null,
          morning: q.period ? { id: U(500), marks: [{ studentId: roster[0]!.id, status: 'absent' }] } : null,
          leave: [{ studentId: roster[21]!.id, reason: 'Family function', note: 'Family wedding in Hubballi' }],
          prefill: [],
        }
        return open
      }
      return { items: [...bySlot.values()], total: bySlot.size, page: 1, limit: 500 }
    },
    post: async (path: string, body: SubmitRegisterBody, options?: { idempotencyKey?: string }) => {
      const key = options?.idempotencyKey ?? 'none'
      calls.push({ method: 'POST', path, body, key })
      const replay = byKey.get(key)
      if (replay) {
        if (failNext > 0) {
          failNext -= 1
          throw new ApiError({ code: 'network_error', status: 0, message: 'offline', idempotencyKey: key })
        }
        return replay
      }
      const slot = `${body.sectionId}|${body.date}|${body.period ?? 0}`
      if (bySlot.has(slot)) {
        throw new ApiError({ code: 'conflict', status: 409, message: 'This register was already submitted.', details: { reason: 'already_submitted', markedBy: 'Ravi Kumar', markedAt: '13:05' } })
      }
      const register = toRegister(body, U(600 + bySlot.size))
      bySlot.set(slot, register)
      byKey.set(key, register)
      // The register is made, but the answer is lost on the way back.
      if (failNext > 0) {
        failNext -= 1
        throw new ApiError({ code: 'network_error', status: 0, message: 'offline', idempotencyKey: key })
      }
      return register
    },
  } as unknown as ApiClient
  return {
    api: createAttendanceApi(client),
    calls,
    registers: () => [...bySlot.values()],
    failNext: (n: number) => {
      failNext = n
    },
  }
}

/** The server sees the same person behind the cookie. */
const sameOnServer = async () => true

const statusesFor = (absent: string[] = []) => Object.fromEntries(tenA.map((s) => [s.id, (absent.includes(s.id) ? 'absent' : 'present') as MarkStatus]))
const submitInput = (key: string, period = 6) => ({
  sectionId: 'sec-10a',
  date: TODAY_ISO,
  period,
  statuses: statusesFor(['stu-10a-05']),
  key,
  markedAt: '13:10',
  markedBy: 'stf-priya',
  label: '10-A · Period 6',
})

beforeEach(() => {
  useAttendanceCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

describe('register selectors', () => {
  it('a dev-switcher session reads the mock store, whatever the cache holds', () => {
    useAttendanceCache.getState().ingestRegisters([], { days: [TODAY_ISO] })
    expect(getPeriodRegister('sec-10a')).toMatchObject({ markedAt: '08:55', total: 40 })
    expect(getPeriodRegister('sec-9b', 2)).toMatchObject({ markedAt: '09:20' })
    expect(getApprovedLeave('stu-10a-22')).toMatchObject({ reason: 'Family function' })
  })

  it('an API session reads the registers loaded for the day, through the demo bridge', async () => {
    signInServer()
    const { api } = fakeServer()
    vi.spyOn(api, 'registers').mockResolvedValue([summary(), summary({ id: U(501), period: 6, markedAt: '13:10', counts: { total: 40, present: 38, late: 0, halfday: 0, absent: 2, leave: 0 } })])
    await loadRegistersOn(TODAY_ISO, api)
    expect(getPeriodRegister('sec-10a')).toMatchObject({ present: 37, total: 40, markedAt: '08:55', markedBy: 'stf-priya', markedByName: 'Priya Sharma' })
    expect(getPeriodRegister('sec-10a', 6)).toMatchObject({ present: 38 })
    // The day is loaded: a register the API didn't list was not submitted (not the mock's P2 9-B).
    expect(getPeriodRegister('sec-9b', 2)).toBeUndefined()
  })

  it('the demo school falls back to the mock for a day not loaded; any other school never does', () => {
    signInServer('aarambh')
    expect(getPeriodRegister('sec-9b', 2)).toMatchObject({ markedAt: '09:20' })
    expect(getRegisterRecords('sec-10a', TODAY_ISO).size).toBe(40)
    signInServer('pilot-one')
    expect(getPeriodRegister('sec-9b', 2)).toBeUndefined()
    expect(getRegisterRecords('sec-10a', TODAY_ISO).size).toBe(0)
    expect(getRegisterSummaries(['sec-10a'], '2026-08-01')).toEqual([])
    expect(getApprovedLeave('stu-10a-22')).toBeUndefined()
    expect(getCorrections('sec-10a', TODAY_ISO)).toEqual([])
  })

  it('history: the loaded range answers, with absent and leave counted as absent', async () => {
    signInServer()
    const { api } = fakeServer()
    vi.spyOn(api, 'registers').mockResolvedValue([summary({ date: '2026-09-09' }), summary({ id: U(502), date: '2026-09-08', counts: { total: 40, present: 40, late: 0, halfday: 0, absent: 0, leave: 0 } })])
    await loadRegisterRange('2026-08-01', TODAY_ISO, api)
    const rows = getRegisterSummaries(['sec-10a', 'sec-9b'], '2026-08-01')
    expect(rows.map((r) => [r.date, r.absent, r.present])).toEqual([
      ['2026-09-09', 3, 37],
      ['2026-09-08', 0, 40],
    ])
  })
})

describe('opening a register', () => {
  it("maps the roster by admission number, keeps the morning's marks and the API's leave", async () => {
    signInServer()
    useAttendanceCache.getState().mapIds({ section: { 'sec-10a': SECTION_10A.id } })
    const { api } = fakeServer()
    expect(await loadOpenRegister('sec-10a', TODAY_ISO, 6, api)).toBe(true)
    expect(getRegisterRecords('sec-10a', TODAY_ISO, 6).size).toBe(0)
    // The morning register's marks, for the carry-over.
    expect(getRegisterRecords('sec-10a', TODAY_ISO).get(tenA[0]!.id)?.status).toBe('absent')
    expect(getApprovedLeave(tenA[21]!.id)).toEqual({ reason: 'Family function', note: 'Family wedding in Hubballi' })
    expect(useAttendanceCache.getState().ids.student[tenA[0]!.id]).toBe(roster[0]!.id)
  })

  it('a section the app cannot place, or the API refuses, loads as missing', async () => {
    signInServer()
    const { api } = fakeServer()
    expect(await loadOpenRegister('sec-9b', TODAY_ISO, 7, api)).toBe(false)
    expect(useAttendanceCache.getState().opened['sec-9b|2026-09-10|7']).toBe('missing')
    useAttendanceCache.getState().mapIds({ section: { 'sec-8a': U(9) } })
    vi.spyOn(api, 'open').mockRejectedValue(new ApiError({ code: 'forbidden', status: 403, message: 'no' }))
    expect(await loadOpenRegister('sec-8a', TODAY_ISO, 8, api)).toBe(false)
    expect(useAttendanceCache.getState().opened['sec-8a|2026-09-10|8']).toBe('missing')
  })
})

describe('submitting through a bad network (ATT-1)', () => {
  async function opened() {
    signInServer()
    useAttendanceCache.getState().mapIds({ section: { 'sec-10a': SECTION_10A.id } })
    const server = fakeServer()
    await loadOpenRegister('sec-10a', TODAY_ISO, 6, server.api)
    const queue = createSubmissionQueue({ store: new MemoryQueueStore(), send: (body, key) => server.api.submit(body, key) })
    return { server, queue }
  }

  it('online: sends once with API ids and the key, and the register shows at once', async () => {
    const { server, queue } = await opened()
    const actions = apiActions(server.api, new QueryClient(), queue, () => true)
    expect(await actions.submitAttendance(submitInput('k-online'))).toBe('sent')
    const post = server.calls.find((c) => c.method === 'POST')!
    expect(post.key).toBe('k-online')
    expect((post.body as SubmitRegisterBody).sectionId).toBe(SECTION_10A.id)
    expect((post.body as SubmitRegisterBody).marks).toHaveLength(40)
    expect((post.body as SubmitRegisterBody).marks.every((m) => m.studentId.startsWith('0199b000'))).toBe(true)
    expect(getPeriodRegister('sec-10a', 6)).toMatchObject({ present: 39, total: 40 })
    expect(getRegisterRecords('sec-10a', TODAY_ISO, 6).get('stu-10a-05')?.status).toBe('absent')
  })

  it('an offline submission replayed three times creates exactly one register', async () => {
    const { server, queue } = await opened()
    let online = false
    const actions = apiActions(server.api, new QueryClient(), queue, () => online)
    expect(await actions.submitAttendance(submitInput('k-offline'))).toBe('queued')
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    // Saved on this phone: the screens show it as waiting.
    expect(getPendingSubmission('sec-10a', TODAY_ISO, 6)).toMatchObject({ key: 'k-offline' })
    expect(getPeriodRegister('sec-10a', 6)).toMatchObject({ pending: true, present: 39, total: 40 })

    // Back online, but the first send's answer is lost on the way back: the phone sends it again, and once more on
    // the next open. Every attempt carries the same key.
    online = true
    server.failNext(1)
    const flushes = [await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)]
    expect(flushes[0]!.map((o) => o.kind)).toEqual(['kept'])
    flushes.push(await flushSavedSubmissions(queue, new QueryClient(), sameOnServer))
    expect(flushes[1]!.map((o) => o.kind)).toEqual(['sent'])
    // A third send (another tab, or a stale copy of the queue) replays the same key.
    await queue.save({ ...(flushes[1]![0]!.item as QueuedSubmission), attempts: 0 })
    flushes.push(await flushSavedSubmissions(queue, new QueryClient(), sameOnServer))
    expect(flushes[2]!.map((o) => o.kind)).toEqual(['sent'])

    const posts = server.calls.filter((c) => c.method === 'POST')
    expect(posts.map((c) => c.key)).toEqual(['k-offline', 'k-offline', 'k-offline'])
    expect(server.registers()).toHaveLength(1)
    expect(getPendingSubmission('sec-10a', TODAY_ISO, 6)).toBeUndefined()
    expect(getPeriodRegister('sec-10a', 6)).toMatchObject({ present: 39, total: 40 })
    expect(getPeriodRegister('sec-10a', 6)?.pending).toBeUndefined()
  })

  it('a send that gets no answer is kept on the phone (not lost, not doubled)', async () => {
    const { server, queue } = await opened()
    server.failNext(1)
    const actions = apiActions(server.api, new QueryClient(), queue, () => true)
    expect(await actions.submitAttendance(submitInput('k-flaky'))).toBe('queued')
    expect(await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)).toMatchObject([{ kind: 'sent' }])
    expect(server.registers()).toHaveLength(1)
  })

  it('someone else submitted first: the queued one is dropped and reported, theirs stands', async () => {
    const { server, queue } = await opened()
    const actions = apiActions(server.api, new QueryClient(), queue, () => false)
    await actions.submitAttendance(submitInput('k-mine'))
    await server.api.submit({ sectionId: SECTION_10A.id, date: TODAY_ISO, period: 6, marks: [] }, 'k-theirs')
    const outcomes = await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)
    expect(outcomes).toMatchObject([{ kind: 'taken' }])
    expect(await queue.pending({ userId: 'stf-priya', school: 'aarambh' })).toEqual([])
    expect(server.registers()).toHaveLength(1)
  })

  it("a refusal (no longer valid) drops it; only the signed-in person's submissions are sent", async () => {
    const { server, queue } = await opened()
    const actions = apiActions(server.api, new QueryClient(), queue, () => false)
    await actions.submitAttendance(submitInput('k-a', 6))
    // Someone else's, saved on this phone earlier.
    await queue.save({ ...(await (async () => ({ key: 'k-other', userId: 'stf-ravi', school: 'aarambh', createdAt: '2026-09-10T00:00:00Z', attempts: 0, label: '9-B', body: { sectionId: U(3), date: TODAY_ISO, period: 1, marks: [] }, view: { key: 'k-other', sectionId: 'sec-9b', date: TODAY_ISO, period: 1, statuses: {}, markedAt: '09:00', markedBy: 'stf-ravi' } }))()) })
    vi.spyOn(server.api, 'submit').mockRejectedValueOnce(new ApiError({ code: 'bad_request', status: 400, message: 'A register marks every student in the section once.' }))
    const outcomes = await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)
    expect(outcomes.map((o) => [o.kind, o.item.key])).toEqual([['refused', 'k-a']])
    expect((await queue.pending({ userId: 'stf-ravi', school: 'aarambh' })).map((p) => p.key)).toEqual(['k-other'])
  })

  it('stops sending when the signed-in person changes mid-flush', async () => {
    const { server, queue } = await opened()
    const actions = apiActions(server.api, new QueryClient(), queue, () => false)
    await actions.submitAttendance(submitInput('k-1', 6))
    await actions.submitAttendance({ ...submitInput('k-2', 7) })
    const send = vi.spyOn(server.api, 'submit').mockImplementation(async (body) => {
      signInServer('aarambh', 'stf-ravi')
      return { ...summary(), marks: body.marks, correctionList: [] }
    })
    await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)
    expect(send).toHaveBeenCalledTimes(1)
    expect((await queue.pending({ userId: 'stf-priya', school: 'aarambh' })).map((p) => p.key)).toEqual(['k-2'])
  })

  it("never sends when the server sees someone else behind the cookie (another tab signed in); keeps it", async () => {
    const { server, queue } = await opened()
    const actions = apiActions(server.api, new QueryClient(), queue, () => false)
    await actions.submitAttendance(submitInput('k-tab'))
    const outcomes = await flushSavedSubmissions(queue, new QueryClient(), async () => false)
    expect(outcomes).toEqual([])
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    expect((await queue.pending({ userId: 'stf-priya', school: 'aarambh' })).map((p) => p.key)).toEqual(['k-tab'])
    // Can't tell (offline): kept too.
    const offline = await flushSavedSubmissions(queue, new QueryClient(), async () => {
      throw new ApiError({ code: 'network_error', status: 0, message: 'offline' })
    })
    expect(offline.map((o) => o.kind)).toEqual(['kept'])
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('a submission saved more than a week ago is dropped unsent', async () => {
    signInServer()
    const server = fakeServer()
    const store = new MemoryQueueStore()
    const queue = createSubmissionQueue({ store, send: (b, k) => server.api.submit(b, k), now: () => Date.parse('2026-09-20T00:00:00Z') })
    await queue.save({ key: 'k-old', userId: 'stf-priya', school: 'aarambh', createdAt: '2026-09-10T08:00:00Z', attempts: 3, label: '10-A', body: { sectionId: SECTION_10A.id, date: TODAY_ISO, period: null, marks: [] }, view: { key: 'k-old', sectionId: 'sec-10a', date: TODAY_ISO, statuses: {}, markedAt: '13:10', markedBy: 'stf-priya' } })
    const outcomes = await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)
    expect(outcomes.map((o) => o.kind)).toEqual(['expired'])
    expect(store.items.size).toBe(0)
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('a submission waits for the role it was marked in, and a reused key means it already went through', async () => {
    const { server, queue } = await opened()
    const actions = apiActions(server.api, new QueryClient(), queue, () => false)
    await actions.submitAttendance(submitInput('k-role'))
    expect((await queue.pending({ userId: 'stf-priya', school: 'aarambh' }))).toHaveLength(1)
    // The same person, switched to another role in this tab: nothing is sent.
    useSession.setState({ serverRole: 'admin' })
    expect(await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)).toEqual([])
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    // Back as teacher: the server says the key was used for another form of the request (its first send went through).
    useSession.setState({ serverRole: 'teacher' })
    vi.spyOn(server.api, 'submit').mockRejectedValueOnce(new ApiError({ code: 'idempotency_key_reused', status: 422, message: 'used' }))
    const outcomes = await flushSavedSubmissions(queue, new QueryClient(), sameOnServer)
    expect(outcomes.map((o) => o.kind)).toEqual(['resolved'])
    expect(await queue.pending({ userId: 'stf-priya', school: 'aarambh' })).toEqual([])
  })

  it('what counts as worth resending', () => {
    expect(isRetryable(new TypeError('Failed to fetch'))).toBe(true)
    expect(isRetryable(new ApiError({ code: 'network_error', status: 0, message: '' }))).toBe(true)
    expect(isRetryable(new ApiError({ code: 'internal_error', status: 500, message: '' }))).toBe(true)
    expect(isRetryable(new ApiError({ code: 'idempotency_in_progress', status: 409, message: '' }))).toBe(true)
    expect(isRetryable(new ApiError({ code: 'unauthorized', status: 401, message: '' }))).toBe(true)
    expect(isRetryable(new ApiError({ code: 'csrf_failed', status: 403, message: '' }))).toBe(true)
    expect(isRetryable(new ApiError({ code: 'school_suspended', status: 423, message: '' }))).toBe(true)
    expect(isRetryable(new ApiError({ code: 'conflict', status: 409, message: '' }))).toBe(false)
    expect(isRetryable(new ApiError({ code: 'forbidden', status: 403, message: '' }))).toBe(false)
    expect(isRetryable(new ApiError({ code: 'validation_failed', status: 400, message: '' }))).toBe(false)
  })
})

describe('corrections and the mock session', () => {
  it('a correction sends the reason and the changed marks, and shows the API’s correction', async () => {
    signInServer()
    const server = fakeServer()
    useAttendanceCache.getState().mapIds({ section: { 'sec-10a': SECTION_10A.id } })
    await loadOpenRegister('sec-10a', TODAY_ISO, 6, server.api)
    const queue = createSubmissionQueue({ store: new MemoryQueueStore(), send: (b, k) => server.api.submit(b, k) })
    const actions = apiActions(server.api, new QueryClient(), queue, () => true)
    await actions.submitAttendance(submitInput('k-c'))
    const register = server.registers()[0]!
    const correct = vi.spyOn(server.api, 'correct').mockResolvedValue({
      ...register,
      corrections: 1,
      correctionList: [{ id: U(700), registerId: register.id, at: '2026-09-10T07:40:00Z', atTime: '13:10', by: PRIYA, reason: 'Student arrived late', changes: [{ studentId: roster[4]!.id, from: 'absent', to: 'late' }] }],
    })
    await actions.correctAttendance({ sectionId: 'sec-10a', date: TODAY_ISO, period: 6, reason: 'Student arrived late', changed: { 'stu-10a-05': 'late' }, by: 'stf-priya' })
    expect(correct).toHaveBeenCalledWith(register.id, { reason: 'Student arrived late', marks: [{ studentId: roster[4]!.id, status: 'late' }] }, undefined)
    expect(getCorrections('sec-10a', TODAY_ISO, 6)).toEqual([
      expect.objectContaining({ by: 'stf-priya', byName: 'Priya Sharma', at: '13:10', reason: 'Student arrived late', changes: 1 }),
    ])
  })

  it('a dev-switcher session marks and corrects on the mock store, as before', async () => {
    const actions = attendanceActions('mock')
    expect(await actions.submitAttendance(submitInput('k-mock', 7))).toBe('sent')
    expect(getPeriodRegister('sec-10a', 7)).toMatchObject({ present: 39, total: 40, markedBy: 'stf-priya' })
    await actions.correctAttendance({ sectionId: 'sec-10a', date: TODAY_ISO, period: 7, reason: 'Marked wrongly', changed: { 'stu-10a-05': 'present' }, by: 'stf-priya' })
    expect(getPeriodRegister('sec-10a', 7)).toMatchObject({ present: 40 })
    expect(getCorrections('sec-10a', TODAY_ISO, 7)).toEqual([expect.objectContaining({ reason: 'Marked wrongly', changes: 1 })])
  })

  it("a session change clears the cache, so nobody sees the previous person's registers", async () => {
    clearCachesOnSessionChange()
    signInServer()
    const { api } = fakeServer()
    vi.spyOn(api, 'registers').mockResolvedValue([summary()])
    await loadRegistersOn(TODAY_ISO, api)
    expect(Object.keys(useAttendanceCache.getState().registers)).toHaveLength(1)
    signInServer('aarambh', 'stf-ravi')
    expect(Object.keys(useAttendanceCache.getState().registers)).toHaveLength(0)
  })
})

describe("a real school's today", () => {
  it("follows the server's clock from /me (a phone a day behind, or minutes off near midnight); the demo keeps 10 Sep", async () => {
    const { clockSkewFrom } = await import('@/store/session')
    const { attendanceToday } = await import('@/data/attendance/today')
    expect(clockSkewFrom('2026-10-03T10:00:00Z', Date.parse('2026-10-02T10:00:00Z'))).toBe(86_400_000)
    expect(clockSkewFrom(undefined)).toBe(0)
    signInServer('pilot-one')
    // The phone is a day behind.
    useSession.setState({ serverSkewMs: 86_400_000 })
    expect(attendanceToday(new Date('2026-10-02T10:00:00Z'))).toBe('2026-10-03')
    // The phone is 10 minutes fast and reads 23:55 IST: still the server's day, and the next morning the next day.
    useSession.setState({ serverSkewMs: -10 * 60_000 })
    expect(attendanceToday(new Date('2026-10-02T18:25:00Z'))).toBe('2026-10-02')
    expect(attendanceToday(new Date('2026-10-03T06:00:00Z'))).toBe('2026-10-03')
    signInServer('aarambh')
    expect(attendanceToday(new Date('2026-10-02T10:00:00Z'))).toBe(TODAY_ISO)
    useSession.setState({ serverSkewMs: 0 })
  })
})
