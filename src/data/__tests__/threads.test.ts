// Prompt 23's data layer: the '@/mock' selectors read the threads cache in an API session (the parent's threads and
// messaging hours, the teacher's waiting messages, queries with the server's pills, PTM slots and bookings, the console
// grid), a real school never sees the demo's, loaders fill the cache through the demo bridge, actions send the API's ids
// with an idempotency key and refresh the cache, a taken slot comes back as false, and the cache clears on a session
// change. The API client is a stub.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApiFamilyPtm, ApiParentQuery, ApiPtm, ApiThread } from '@shared/threads'
import { ApiError, type ApiClient } from '@/lib/api'
import {
  canMessageNow,
  getPtmBooking,
  getPtmGrid,
  getPtmSetups,
  getPtmSlots,
  getQueriesFor,
  getQueryTickets,
  getThreadsForGuardian,
  getWaitingMessages,
} from '@/mock'
import { useDataStore } from '@/store/data'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { useThreadsCache } from '@/store/threadsCache'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createThreadsApi } from '@/data/threads/api'
import { apiActions } from '@/data/threads/actions'
import { loadPtms, loadQueries, loadThreads } from '@/data/threads/loaders'
import { createCommsApi } from '@/data/comms/api'
import { loadCalendar } from '@/data/comms/loaders'
import { getEventsOn, getPtmClassTeacher } from '@/mock'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const RAHUL = { id: U(1), admissionNo: 'APS-2017-0412', firstName: 'Rahul', lastName: 'Sharma', sectionLabel: '10-A' }
const PRIYA = { id: U(2), employeeId: 'APS-T-001', name: 'Priya Sharma' }
const SURESH = { id: U(3), name: 'Suresh Sharma' }

function signInServer(subdomain = 'aarambh', role: 'parent' | 'teacher' | 'admin' = 'parent') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role,
    currentUser: { id: role === 'parent' ? 'gdn-suresh' : 'stf-priya', name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
}

/** A stub client: answers by path suffix (or throws a given ApiError), records every call. */
function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string }[] = []
  const answer = (path: string) => {
    const hit = Object.entries(routes).find(([p]) => path.endsWith(p))
    if (!hit) throw new Error(`no stub for ${path}`)
    if (hit[1] instanceof ApiError) throw hit[1]
    return hit[1]
  }
  const write = (method: string) => async (path: string, body?: unknown, options?: { idempotencyKey?: string }) => {
    calls.push({ method, path, body, key: options?.idempotencyKey })
    return answer(path)
  }
  const client = {
    get: async (path: string) => {
      calls.push({ method: 'GET', path })
      return answer(path)
    },
    post: write('POST'),
    patch: write('PATCH'),
  } as unknown as ApiClient
  return { api: createThreadsApi(client), calls }
}

const thread = (over: Partial<ApiThread> = {}): ApiThread => ({
  id: U(10),
  student: RAHUL,
  staff: PRIYA,
  guardian: SURESH,
  messages: [{ id: U(11), from: 'parent', authorId: SURESH.id, authorName: 'Suresh Sharma', text: 'Hello', sentAt: '2026-09-10T07:40:00.000Z' }],
  unread: 0,
  lastMessageAt: '2026-09-10T07:40:00.000Z',
  waiting: true,
  ...over,
})

const query = (over: Partial<ApiParentQuery> = {}): ApiParentQuery => ({
  id: U(20),
  ref: 'Q-1025',
  number: 1025,
  student: RAHUL,
  guardian: SURESH,
  category: 'Fees',
  status: 'open',
  assignee: null,
  raisedAt: '2026-09-09T07:40:00.000Z',
  updatedAt: '2026-09-09T07:40:00.000Z',
  resolvedAt: null,
  ageHours: 30,
  pill: 'warn',
  messages: [{ id: U(21), from: 'parent', author: 'Suresh Sharma', text: 'No receipt yet.', sentAt: '2026-09-09T07:40:00.000Z' }],
  ...over,
})

const base = {
  eventId: U(30),
  title: 'Parent-teacher meeting',
  date: '2026-09-12',
  start: '09:00',
  end: '10:00',
  slotMinutes: 15,
  teachers: [{ ...PRIYA, designation: 'TGT Maths', classLabel: '10-A' }],
  sections: [{ id: U(31), className: '10', sectionName: 'A' }],
  invitedAt: null,
}
const familyPtm = (over: Partial<ApiFamilyPtm> = {}): ApiFamilyPtm => ({
  ...base,
  taken: { [PRIYA.id]: ['09:00', '09:15'] },
  bookings: [],
  ...over,
})
const consolePtm = (): ApiPtm => ({
  ...base,
  bookings: [
    { staffId: PRIYA.id, time: '09:15', student: { ...RAHUL, id: U(40), admissionNo: 'X-1', firstName: 'Aarav', lastName: 'Rao' }, guardianName: 'Kiran Rao', inApp: false, bookedAt: '2026-09-09T12:00:00.000Z' },
  ],
})

beforeEach(() => {
  useThreadsCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
})

describe('threads', () => {
  it('a mock session reads the mock; an API session the cache, bridged to the demo’s ids', async () => {
    expect(getThreadsForGuardian('gdn-suresh').map((t) => t.id)).toEqual(['th-rahul', 'th-ananya'])
    signInServer()
    const { api } = stub({ '/v1/threads': { threads: [thread()], canMessageNow: false } })
    await loadThreads(api)
    const list = getThreadsForGuardian('gdn-suresh')
    expect(list).toHaveLength(1)
    // The demo bridge: Rahul and Priya keep the mock's ids (admission number, employee id).
    expect(list[0]).toMatchObject({ id: U(10), studentId: 'stu-rahul', staffId: 'stf-priya', staffName: 'Priya Sharma' })
    expect(list[0]!.messages[0]).toMatchObject({ from: 'parent', authorName: 'Suresh Sharma', at: '2026-09-10T13:10' })
    // Messaging hours are the server's answer.
    expect(canMessageNow()).toBe(false)
  })

  it('a real school sees nothing until its threads load, never the demo’s', () => {
    signInServer('pilot-one')
    expect(getThreadsForGuardian('gdn-suresh')).toEqual([])
    expect(getWaitingMessages('stf-priya')).toEqual([])
    expect(canMessageNow()).toBe(false)
  })

  it('a teacher’s waiting messages are her threads the parent wrote last in', async () => {
    signInServer('aarambh', 'teacher')
    const { api } = stub({ '/v1/threads': { threads: [thread(), thread({ id: U(12), waiting: false })], canMessageNow: true } })
    await loadThreads(api)
    expect(getWaitingMessages('stf-priya').map((t) => t.id)).toEqual([U(10)])
  })

  it('a first message to an empty thread starts it with the API ids; a reply goes to the thread', async () => {
    signInServer()
    const empty = thread({ id: null, guardian: null, messages: [], waiting: false, lastMessageAt: null })
    const started = thread({ id: U(13) })
    const { api, calls } = stub({ '/v1/threads': { threads: [empty], canMessageNow: true }, '/v1/threads/messages': started, [`/v1/threads/${U(13)}/messages`]: started })
    await loadThreads(api)
    const [first] = getThreadsForGuardian('gdn-suresh')
    expect(first!.id).toBe(`new:stu-rahul:stf-priya`)
    const actions = apiActions(api, queryClient)
    await actions.sendMessage(first!.id, '  Hello  ', 'gdn-suresh')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/v1/threads/messages', body: { studentId: RAHUL.id, staffId: PRIYA.id, text: 'Hello' } })
    expect(calls.at(-1)!.key).toMatch(/^[0-9a-f-]{36}$/)
    // The empty thread is replaced by the real one, in its place.
    expect(getThreadsForGuardian('gdn-suresh').map((t) => t.id)).toEqual([U(13)])
    await actions.replyToThread(U(13), 'Thanks', 'stf-priya')
    expect(calls.at(-1)).toMatchObject({ path: `/v1/threads/${U(13)}/messages`, body: { text: 'Thanks' } })
    // A write's answer carries only its message: the conversation the cache had is kept.
    expect(getThreadsForGuardian('gdn-suresh')[0]!.messages.map((m) => m.id)).toEqual([U(11)])
  })

  it('a retried send reuses its idempotency key until it succeeds', async () => {
    signInServer()
    let fail = true
    const keys: (string | undefined)[] = []
    const client = {
      get: async () => ({ threads: [thread()], canMessageNow: true }),
      post: async (_path: string, _body: unknown, options?: { idempotencyKey?: string }) => {
        keys.push(options?.idempotencyKey)
        if (fail) throw new ApiError({ code: 'timeout', status: 0, message: 'timed out' })
        return thread({ messages: [{ id: U(14), from: 'parent', authorId: SURESH.id, authorName: 'Suresh Sharma', text: 'Again', sentAt: '2026-09-10T07:40:00.000Z' }] })
      },
    } as unknown as ApiClient
    const api = createThreadsApi(client)
    await loadThreads(api)
    const actions = apiActions(api, queryClient)
    await expect(actions.sendMessage(U(10), 'Again', 'gdn-suresh')).rejects.toBeInstanceOf(ApiError)
    fail = false
    await actions.sendMessage(U(10), 'Again', 'gdn-suresh')
    await actions.sendMessage(U(10), 'Again', 'gdn-suresh')
    expect(keys[0]).toBe(keys[1])
    expect(keys[2]).not.toBe(keys[1])
    // The conversation keeps the earlier message and adds the new one once.
    expect(getThreadsForGuardian('gdn-suresh')[0]!.messages.map((m) => m.id)).toEqual([U(11), U(14)])
  })

  it('opening a thread with unread messages reads it once', async () => {
    signInServer()
    const { api, calls } = stub({ '/v1/threads': { threads: [thread({ unread: 2 })], canMessageNow: true }, [`/v1/threads/${U(10)}/read`]: { id: U(10), unread: 0 } })
    await loadThreads(api)
    const actions = apiActions(api, queryClient)
    await actions.markThreadRead(U(10))
    await actions.markThreadRead(U(10))
    expect(calls.filter((c) => c.path.endsWith('/read'))).toHaveLength(1)
    expect(getThreadsForGuardian('gdn-suresh')[0]!.unread).toBe(0)
  })
})

describe('queries', () => {
  it('the parent’s list and the console’s tickets carry the server’s age and pill', async () => {
    signInServer('aarambh', 'admin')
    const { api } = stub({ '/v1/queries': [query({ guardianPhone: '+919845012187', assignee: { ...PRIYA } })] })
    await loadQueries(api)
    expect(getQueriesFor('gdn-suresh').map((q) => q.id)).toEqual(['Q-1025'])
    const [ticket] = getQueryTickets()
    expect(ticket).toMatchObject({
      studentName: 'Rahul Sharma',
      classLabel: '10-A',
      guardianName: 'Suresh Sharma',
      guardianPhone: '+919845012187',
      assigneeId: 'stf-priya',
      assigneeName: 'Priya Sharma',
      ageHours: 30,
      pill: 'warn',
    })
  })

  it('raise, reply, status and assignee call the API with its ids and refresh the cache', async () => {
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL.id, 'stf-priya': PRIYA.id } })
    const replied = query({ status: 'in_progress' })
    const { api, calls } = stub({
      '/v1/queries': query(),
      [`/v1/queries/${U(20)}/messages`]: replied,
      [`/v1/queries/${U(20)}/replies`]: replied,
      [`/v1/queries/${U(20)}`]: query({ status: 'resolved', assignee: PRIYA }),
    })
    const actions = apiActions(api, queryClient)
    const raised = await actions.raiseQuery({ studentId: 'stu-rahul', guardianId: 'gdn-suresh', category: 'Fees', text: ' No receipt yet. ', author: 'x' })
    expect(raised.id).toBe('Q-1025')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/v1/queries', body: { studentId: RAHUL.id, category: 'Fees', text: 'No receipt yet.' } })
    await actions.replyToQuery('Q-1025', 'Any news?', 'x')
    expect(calls.at(-1)).toMatchObject({ path: `/v1/queries/${U(20)}/messages`, body: { text: 'Any news?' } })
    await actions.replyToQueryAsSchool('Q-1025', 'Checking.', 'ignored')
    expect(calls.at(-1)).toMatchObject({ path: `/v1/queries/${U(20)}/replies`, body: { text: 'Checking.' } })
    await actions.setQueryStatus('Q-1025', 'resolved')
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', path: `/v1/queries/${U(20)}`, body: { status: 'resolved' } })
    await actions.assignQuery('Q-1025', 'stf-priya')
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { assigneeStaffId: PRIYA.id } })
    expect(useThreadsCache.getState().queries[0]).toMatchObject({ status: 'resolved', assigneeId: 'stf-priya' })
  })
})

describe('PTM', () => {
  it('slots are free, taken (never by whom) or mine; the demo’s PTM keeps its calendar id', async () => {
    signInServer()
    const { api } = stub({ '/v1/ptm/family': [familyPtm()] })
    await loadPtms('family', api)
    // The demo's seeded PTM is the mock's "ev-ptm" (same date, type and title), so the calendar's event finds it.
    expect(getPtmSetups().map((p) => p.eventId)).toEqual(['ev-ptm'])
    expect(getPtmSlots('stf-priya', 'stu-rahul', 'ev-ptm')).toEqual([
      { time: '09:00', status: 'taken' },
      { time: '09:15', status: 'taken' },
      { time: '09:30', status: 'free' },
      { time: '09:45', status: 'free' },
    ])
    expect(getPtmBooking('stu-rahul', 'ev-ptm')).toBeUndefined()
  })

  it('booking: the API’s ids and a key; the fresh PTM shows it as mine; a taken slot comes back false', async () => {
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL.id }, appId: { [RAHUL.id]: 'stu-rahul' } })
    const booked = familyPtm({ bookings: [{ staffId: PRIYA.id, studentId: RAHUL.id, time: '09:30', bookedAt: '2026-09-10T07:40:00.000Z' }] })
    const { api, calls } = stub({ '/v1/ptm/family': [familyPtm()], [`/v1/ptm/${U(30)}/bookings`]: booked })
    await loadPtms('family', api)
    const actions = apiActions(api, queryClient)
    expect(await actions.bookPtmSlot({ eventId: 'ev-ptm', studentId: 'stu-rahul', staffId: 'stf-priya', time: '09:30' })).toBe(true)
    expect(calls.at(-1)).toMatchObject({ path: `/v1/ptm/${U(30)}/bookings`, body: { studentId: RAHUL.id, staffId: PRIYA.id, time: '09:30' } })
    expect(calls.at(-1)!.key).toBeTruthy()
    expect(getPtmBooking('stu-rahul', 'ev-ptm')).toMatchObject({ time: '09:30' })
    expect(getPtmSlots('stf-priya', 'stu-rahul', 'ev-ptm').find((s) => s.time === '09:30')).toEqual({ time: '09:30', status: 'mine' })

    const taken = stub({
      '/v1/ptm/family': [familyPtm()],
      [`/v1/ptm/${U(30)}/bookings`]: new ApiError({ code: 'slot_taken', status: 409, message: 'That slot was just taken by another family. Pick another time.' }),
    })
    useThreadsCache.getState().reset()
    await loadPtms('family', taken.api)
    expect(await apiActions(taken.api, queryClient).bookPtmSlot({ eventId: 'ev-ptm', studentId: 'stu-rahul', staffId: 'stf-priya', time: '09:45' })).toBe(false)
  })

  it('the console’s grid names the families; a real school sees no PTM until its own load', async () => {
    signInServer('aarambh', 'admin')
    const { api } = stub({ '/v1/ptm': [consolePtm()] })
    await loadPtms('console', api)
    const grid = getPtmGrid('ev-ptm')!
    expect(grid.total).toBe(4)
    expect(grid.booked).toBe(1)
    expect(grid.rows[0]!.slots[1]).toMatchObject({ time: '09:15', booked: true, parent: 'Kiran Rao', student: 'Aarav Rao', inApp: false })
    useThreadsCache.getState().reset()
    signInServer('pilot-one', 'admin')
    expect(getPtmSetups()).toEqual([])
  })
})

describe('PTM booking on the parent calendar (the Chrome check: no "Book a slot" in an API session)', () => {
  /** What CalendarTab does: the child's PTM class teacher, the PTMs it may book, the 12 Sep event, its slots. */
  function bookable(child: { id: string; sectionId: string }) {
    const teacher = getPtmClassTeacher(child)
    const ptms = teacher ? getPtmSetups().filter((p) => p.sectionIds.includes(child.sectionId) && p.teacherIds.includes(teacher.id)) : []
    const event = getEventsOn('2026-09-12').find((e) => e.type === 'ptm')
    return { teacher, event, isBookable: Boolean(event && ptms.some((p) => p.eventId === event.id)), slots: teacher && event ? getPtmSlots(teacher.id, child.id, event.id) : [] }
  }

  const entry = { id: U(30), title: 'Parent-teacher meeting', date: '2026-09-12', endDate: null, type: 'ptm' as const, audience: 'Whole school', source: 'event' as const, addedHere: false, holidayKind: null }
  const sections = (id: string) => ({ [id]: { id, className: '10', sectionName: 'A', classTeacherId: '', room: '' } })

  it('the demo: the calendar’s 12 Sep PTM is bookable with Priya, and 10:30 is free', async () => {
    signInServer()
    // A parent's people cache: the child's section, but no class teacher on it (the children's API sends none).
    usePeopleCache.setState({ sections: sections('sec-10a'), loaded: { ...usePeopleCache.getState().loaded, children: true } })
    const comms = createCommsApi({ get: async () => [entry] } as unknown as ApiClient)
    await loadCalendar({ from: '2026-04-01', to: '2027-03-31' }, comms)
    const { api } = stub({ '/v1/ptm/family': [familyPtm({ start: '09:00', end: '12:30', taken: { [PRIYA.id]: ['09:00', '09:15', '09:45', '10:00', '11:15', '12:00'] } })] })
    await loadPtms('family', api)
    const r = bookable({ id: 'stu-rahul', sectionId: 'sec-10a' })
    expect(r.teacher).toEqual({ id: 'stf-priya', name: 'Priya Sharma' })
    expect(r.event?.id).toBe('ev-ptm')
    expect(r.isBookable).toBe(true)
    expect(r.slots).toHaveLength(14)
    expect(r.slots.find((x) => x.time === '10:30')).toEqual({ time: '10:30', status: 'free' })
    expect(r.slots.find((x) => x.time === '10:00')).toEqual({ time: '10:00', status: 'taken' })
  })

  it('a real school: the API’s ids all the way, bookable too', async () => {
    signInServer('pilot-one')
    const section = U(31)
    usePeopleCache.setState({ sections: sections(section), loaded: { ...usePeopleCache.getState().loaded, children: true } })
    const comms = createCommsApi({ get: async () => [entry] } as unknown as ApiClient)
    await loadCalendar({ from: '2026-04-01', to: '2027-03-31' }, comms)
    const { api } = stub({ '/v1/ptm/family': [familyPtm()] })
    await loadPtms('family', api)
    const r = bookable({ id: RAHUL.id, sectionId: section })
    expect(r.teacher).toEqual({ id: PRIYA.id, name: 'Priya Sharma' })
    expect(r.event?.id).toBe(U(30))
    expect(r.isBookable).toBe(true)
    expect(r.slots.map((x) => x.status)).toEqual(['taken', 'taken', 'free', 'free'])
  })
})

describe('session changes', () => {
  it('clear the threads cache', async () => {
    clearCachesOnSessionChange()
    signInServer()
    const { api } = stub({ '/v1/threads': { threads: [thread()], canMessageNow: true } })
    await loadThreads(api)
    expect(useThreadsCache.getState().threads).toHaveLength(1)
    signInServer('aarambh', 'teacher')
    expect(useThreadsCache.getState().threads).toEqual([])
    expect(useThreadsCache.getState().loaded.threads).toBe(false)
  })
})
