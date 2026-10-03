// The timetable data layer (Prompt 12): the '@/mock' timetable selectors read the timetable cache in an API session
// and the mock store in a dev-switcher session; a real school sees only what the API returned (never the demo's
// week); loaders fill the cache through the demo bridge; the day's substitutes change getTodayPeriods; actions call
// the API with API ids, update the cache and invalidate the timetable queries. The API client is a stub.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import { DEFAULT_TIMETABLE_SETTINGS, type ApiSubstitution, type ApiTimetableSlot, type SchoolTimetable, type TeacherTimetable, type TimetableSubject, type TimetableTeacher } from '@shared/timetable'
import { ApiError, type ApiClient } from '@/lib/api'
import {
  getFreeTeachers,
  getSectionTimetable,
  getStaff,
  getSubstitutions,
  getTeacherTimetable,
  getTimetableSections,
  getTimetableTeachers,
  getTodayPeriods,
  sectionLabel,
  subjectShort,
  TODAY,
} from '@/mock'
import { staff as fixtureStaff } from '@/mock/data/staff'
import { timetableSlots } from '@/mock/data/timetable'
import { useDataStore } from '@/store/data'
import { usePeopleCache } from '@/store/peopleCache'
import { userFromMe, useSession } from '@/store/session'
import { useTimetableCache } from '@/store/timetableCache'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createTimetableApi } from '@/data/timetable/api'
import { loadFreeTeachers, loadMyTimetable, loadSchoolTimetable, thisMonday, timetableKeys } from '@/data/timetable/loaders'
import { timetableTodayIso } from '@/data/timetable/read'
import { apiActions } from '@/data/timetable/actions'

const U = (n: number) => `0199b000-0000-7000-8000-${String(n).padStart(12, '0')}`
const empId = (id: string) => fixtureStaff.find((s) => s.id === id)!.employeeId

// The demo school's records under API ids.
const SEC_10A = { id: U(1), className: '10', sectionName: 'A', room: 'Room 204', classTeacherId: U(30) }
const SEC_9B = { id: U(2), className: '9', sectionName: 'B', room: 'Room 112', classTeacherId: null }
const MAT: TimetableSubject = { id: U(10), name: 'Mathematics', code: 'MAT', shortName: 'Maths' }
const SCI: TimetableSubject = { id: U(11), name: 'Science', code: 'SCI', shortName: null }
const teacher = (n: number, mockId: string, name: string, subjectIds: string[]): TimetableTeacher => ({ id: U(n), employeeId: empId(mockId), name, designation: 'Teacher', subjectIds })
const PRIYA = teacher(30, 'stf-priya', 'Priya Sharma', [MAT.id])
const RAVI = teacher(31, 'stf-ravi', 'Ravi Kumar', [SCI.id])

const slot = (n: number, section: typeof SEC_10A | typeof SEC_9B, day: number, period: number, subject: TimetableSubject, t: TimetableTeacher): ApiTimetableSlot => ({
  id: U(n),
  sectionId: section.id,
  day: day as ApiTimetableSlot['day'],
  period,
  subjectId: subject.id,
  teacherId: t.id,
  room: section.room,
  startTime: period === 6 ? '13:00' : '08:30',
  endTime: period === 6 ? '13:50' : '09:15',
})

// Thursday 10 Sep (day 4): Priya teaches 10-A Maths in P6; Ravi teaches 9-B Science in P5 and is away today.
const WEEK = [slot(100, SEC_10A, 4, 6, MAT, PRIYA), slot(101, SEC_9B, 4, 5, SCI, RAVI), slot(102, SEC_10A, 1, 1, MAT, PRIYA)]
const COVER: ApiSubstitution = {
  id: U(200),
  date: '2026-09-10',
  sectionId: SEC_9B.id,
  period: 5,
  subjectId: SCI.id,
  absentTeacherId: RAVI.id,
  substituteId: PRIYA.id,
  assignedAt: '13:10',
  notified: false,
}

const school = (over: Partial<SchoolTimetable> = {}): SchoolTimetable => ({
  settings: DEFAULT_TIMETABLE_SETTINGS,
  settingsSaved: false,
  bells: DEFAULT_TIMETABLE_SETTINGS.bells,
  sections: [SEC_10A, SEC_9B],
  subjects: [MAT, SCI],
  teachers: [PRIYA, RAVI],
  slots: WEEK,
  subjectTeachers: [{ sectionId: SEC_10A.id, subjectId: MAT.id, teacherId: PRIYA.id }],
  substitutions: [COVER],
  ...over,
})

const priyaWeek = (): TeacherTimetable => ({
  teacherId: PRIYA.id,
  bells: DEFAULT_TIMETABLE_SETTINGS.bells,
  sections: [SEC_10A, SEC_9B],
  subjects: [MAT, SCI],
  teachers: [PRIYA, RAVI],
  slots: WEEK.filter((s) => s.teacherId === PRIYA.id),
  coverSlots: WEEK.filter((s) => s.id === U(101)),
  substitutions: [COVER],
})

/** A stub ApiClient: answers by method and path, records every call. */
function stubClient(routes: Record<string, (body?: unknown) => unknown>) {
  const calls: { method: string; path: string; body?: unknown }[] = []
  const handle = (method: string) => async (path: string, bodyOrOptions?: unknown) => {
    const body = method === 'GET' || method === 'DELETE' ? undefined : bodyOrOptions
    calls.push({ method, path, body })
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
    school: { name: subdomain === 'aarambh' ? 'Aarambh Public School' : 'Real School', subdomain },
    currentRole: role === 'parent' ? 'parent' : role === 'teacher' ? 'teacher' : 'admin',
    currentUser: { id: userId, name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
}

beforeEach(() => {
  usePeopleCache.getState().reset()
  useTimetableCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
})

describe('the timetable selectors', () => {
  it('read the mock store in a dev-switcher session, whatever the cache holds', async () => {
    signInServer('admin', 'stf-ramesh')
    await loadSchoolTimetable(createTimetableApi(stubClient({ 'GET /v1/timetable': () => school() }).client))
    useSession.setState({ source: 'mock' })
    expect(getSectionTimetable('sec-10a')).toHaveLength(timetableSlots.filter((t) => t.sectionId === 'sec-10a').length)
  })

  it('read the API’s week in an API session, with the demo’s mock ids (10-A, Priya, Maths)', async () => {
    signInServer('admin', 'stf-ramesh')
    await loadSchoolTimetable(createTimetableApi(stubClient({ 'GET /v1/timetable': () => school() }).client))
    expect(getSectionTimetable('sec-10a').map((t) => [t.id, t.day, t.period, t.subjectId, t.teacherId])).toEqual([
      ['tt-sec-10a-4-6', 4, 6, 'sub-mat', 'stf-priya'],
      ['tt-sec-10a-1-1', 1, 1, 'sub-mat', 'stf-priya'],
    ])
    expect(getTeacherTimetable('stf-priya')).toHaveLength(2)
    expect(getSubstitutions('2026-09-10').map((s) => [s.sectionId, s.substituteId, s.absentTeacherId])).toEqual([['sec-9b', 'stf-priya', 'stf-ravi']])
    expect(getTimetableSections().map((s) => s.id)).toEqual(['sec-10a', 'sec-9b'])
    expect(getTimetableTeachers().map((t) => t.id)).toEqual(['stf-priya', 'stf-ravi'])
  })

  it('the demo school reads the mock until a load answers; a real school reads nothing (never the demo’s week)', () => {
    signInServer('teacher', 'stf-priya')
    expect(getTodayPeriods('stf-priya', TODAY).length).toBeGreaterThan(0)
    signInServer('admin', U(99), 'real-school')
    expect(getSectionTimetable('sec-10a')).toEqual([])
    expect(getTeacherTimetable('stf-priya')).toEqual([])
    expect(getTodayPeriods('stf-priya', TODAY)).toEqual([])
    expect(getTimetableSections()).toEqual([])
    expect(getTimetableTeachers()).toEqual([])
  })

  it('a real school uses the API’s ids and names, with no mock fallback', async () => {
    signInServer('admin', U(99), 'real-school')
    await loadSchoolTimetable(createTimetableApi(stubClient({ 'GET /v1/timetable': () => school() }).client))
    expect(getSectionTimetable(SEC_10A.id).map((t) => [t.subjectId, t.teacherId])).toContainEqual([MAT.id, PRIYA.id])
    expect(sectionLabel(SEC_9B.id)).toBe('9-B')
    expect(subjectShort(MAT.id)).toBe('Maths')
    expect(getStaff(PRIYA.id)?.name).toBe('Priya Sharma')
    expect(getStaff('stf-priya')).toBeUndefined()
  })
})

describe('substitutions on Teacher Today (getTodayPeriods)', () => {
  it('the substitute gets the covered period, tagged as cover; the teacher away loses it', async () => {
    signInServer('teacher', 'stf-priya')
    const { client, calls } = stubClient({ 'GET /v1/timetable/me': () => priyaWeek() })
    await loadMyTimetable(createTimetableApi(client))
    expect(calls[0]!.path).toBe('/v1/timetable/me')
    const today = getTodayPeriods('stf-priya', TODAY)
    expect(today.map((p) => [p.period, p.sectionId, p.subjectId])).toEqual([
      [5, 'sec-9b', 'sub-sci'],
      [6, 'sec-10a', 'sub-mat'],
    ])
    expect(today[0]!.id).toBe(`sub-${COVER.id}`)
    expect(today[1]!.id).toBe('tt-sec-10a-4-6')
    // Ravi, away, no longer has his 9-B period that day; on another Thursday it is his again.
    expect(getTodayPeriods('stf-ravi', TODAY)).toEqual([])
    expect(getTodayPeriods('stf-ravi', new Date(2026, 8, 17)).map((p) => p.period)).toEqual([5])
    // "Sub for …" names the teacher away from the timetable's names.
    expect(getStaff(getSubstitutions('2026-09-10')[0]!.absentTeacherId)?.name).toBe('Ravi Kumar')
  })

  it('removing the substitution gives the period back', async () => {
    signInServer('teacher', 'stf-priya')
    await loadMyTimetable(createTimetableApi(stubClient({ 'GET /v1/timetable/me': () => ({ ...priyaWeek(), substitutions: [], coverSlots: [] }) }).client))
    expect(getTodayPeriods('stf-priya', TODAY).map((p) => p.period)).toEqual([6])
  })
})

describe('free teachers', () => {
  it('come in the API’s order (same subject first, then lowest load), leaving out anyone away in the session', async () => {
    signInServer('admin', 'stf-ramesh')
    const { client, calls } = stubClient({
      'GET /v1/timetable': () => school({ substitutions: [] }),
      'GET /v1/timetable/free-teachers': () => [
        { teacherId: RAVI.id, load: 3, sameSubject: true },
        { teacherId: PRIYA.id, load: 1, sameSubject: false },
      ],
    })
    const api = createTimetableApi(client)
    await loadSchoolTimetable(api)
    expect(getFreeTeachers('2026-09-14', 2, 'sub-sci')).toEqual([])
    await loadFreeTeachers('2026-09-14', 2, 'sub-sci', api)
    expect(calls.at(-1)).toMatchObject({ method: 'GET', path: '/v1/timetable/free-teachers' })
    expect(getFreeTeachers('2026-09-14', 2, 'sub-sci').map((f) => [f.teacher.id, f.sameSubject, f.load])).toEqual([
      ['stf-ravi', true, 3],
      ['stf-priya', false, 1],
    ])
    // Ravi marked absent today (session-only until staff attendance moves): left out today.
    await loadFreeTeachers('2026-09-10', 2, 'sub-sci', api)
    useDataStore.getState().recordStaffAttendance({ staffId: 'stf-ravi', date: '2026-09-10', status: 'absent', reason: 'Sick', by: 'Office' })
    expect(getFreeTeachers('2026-09-10', 2, 'sub-sci').map((f) => f.teacher.id)).toEqual(['stf-priya'])
  })
})

describe('timetable actions', () => {
  it('save cells with API ids, put the answer in the cache and refresh the timetable queries', async () => {
    signInServer('admin', 'stf-ramesh')
    const saved = { ...slot(103, SEC_9B, 4, 6, SCI, RAVI) }
    const { client, calls } = stubClient({
      'GET /v1/timetable': () => school(),
      'PUT /v1/timetable/cells': () => ({ sectionIds: [SEC_9B.id], slots: [WEEK[1], saved] }),
    })
    const api = createTimetableApi(client)
    await loadSchoolTimetable(api)
    const qc = new QueryClient()
    let invalidated: unknown
    qc.invalidateQueries = (async (filters?: { queryKey?: unknown }) => {
      invalidated = filters?.queryKey
    }) as QueryClient['invalidateQueries']
    const actions = apiActions(api, qc)
    await actions.updateTimetable(
      [{ id: 'tt-sec-9b-4-6', sectionId: 'sec-9b', day: 4, period: 6, startTime: '', endTime: '', subjectId: 'sub-sci', teacherId: 'stf-ravi', room: 'Room 112' }],
      [{ sectionId: 'sec-10a', day: 1, period: 1 }],
    )
    expect(calls.at(-1)).toEqual({
      method: 'PUT',
      path: '/v1/timetable/cells',
      body: {
        cells: [{ sectionId: SEC_9B.id, day: 4, period: 6, subjectId: SCI.id, teacherId: RAVI.id, room: 'Room 112' }],
        clear: [{ sectionId: SEC_10A.id, day: 1, period: 1 }],
      },
    })
    expect(getSectionTimetable('sec-9b').map((t) => t.period).sort()).toEqual([5, 6])
    expect(invalidated).toEqual(timetableKeys.all)
  })

  it('a clash refused by the API reaches the screen as an error, and the cache is unchanged', async () => {
    signInServer('admin', 'stf-ramesh')
    const { client } = stubClient({
      'GET /v1/timetable': () => school(),
      'PUT /v1/timetable/cells': () => {
        throw new ApiError({ code: 'timetable_clash', status: 409, message: 'A teacher would be in two classes at the same time.' })
      },
    })
    const api = createTimetableApi(client)
    await loadSchoolTimetable(api)
    const before = getSectionTimetable('sec-9b')
    await expect(
      apiActions(api, new QueryClient()).updateTimetable([
        { id: 'x', sectionId: 'sec-9b', day: 4, period: 6, startTime: '', endTime: '', subjectId: 'sub-mat', teacherId: 'stf-priya', room: '' },
      ]),
    ).rejects.toMatchObject({ code: 'timetable_clash', status: 409 })
    expect(getSectionTimetable('sec-9b')).toEqual(before)
  })

  it('assign, remove and notify substitutes through the API', async () => {
    signInServer('admin', 'stf-ramesh')
    const fresh = { ...COVER, id: U(201), date: '2026-09-14', notified: false }
    const { client, calls } = stubClient({
      'GET /v1/timetable': () => school({ substitutions: [] }),
      'POST /v1/timetable/substitutions': () => fresh,
      'POST /v1/timetable/substitutions/notify': () => ({ periods: 1, substitutes: 1 }),
      [`DELETE /v1/timetable/substitutions/${U(201)}`]: () => ({ id: U(201) }),
    })
    const api = createTimetableApi(client)
    await loadSchoolTimetable(api)
    const actions = apiActions(api, new QueryClient())
    await actions.assignSubstitute({ date: '2026-09-14', sectionId: 'sec-9b', period: 5, subjectId: 'sub-sci', absentTeacherId: 'stf-ravi', substituteId: 'stf-priya' })
    expect(calls.at(-1)!.body).toEqual({ date: '2026-09-14', sectionId: SEC_9B.id, period: 5, substituteId: PRIYA.id })
    expect(getSubstitutions('2026-09-14').map((s) => [s.substituteId, s.notified])).toEqual([['stf-priya', false]])
    expect(await actions.notifySubstitutes('2026-09-14')).toEqual({ periods: 1, substitutes: 1 })
    expect(getSubstitutions('2026-09-14').map((s) => s.notified)).toEqual([true])
    await actions.removeSubstitute(U(201))
    expect(getSubstitutions('2026-09-14')).toEqual([])
  })

  it('refuses to send a record the cache doesn’t know (no mock id ever reaches the API)', async () => {
    signInServer('admin', U(99), 'real-school')
    const { client, calls } = stubClient({})
    await expect(apiActions(createTimetableApi(client), new QueryClient()).setSubjectTeacher('sec-10a', 'sub-mat', 'stf-priya')).rejects.toThrow(/isn't on School OS/)
    expect(calls).toEqual([])
  })
})

describe('sessions', () => {
  it('the timetable cache is cleared when the person or school changes', async () => {
    clearCachesOnSessionChange()
    signInServer('admin', 'stf-ramesh')
    await loadSchoolTimetable(createTimetableApi(stubClient({ 'GET /v1/timetable': () => school() }).client))
    expect(useTimetableCache.getState().loaded.school).toBe(true)
    signInServer('admin', U(99), 'real-school')
    expect(useTimetableCache.getState().loaded.school).toBe(false)
    expect(Object.keys(useTimetableCache.getState().slots)).toEqual([])
  })

  it('"today" is the demo’s fixed day for the demo school and the real date in India for a real school', () => {
    signInServer('admin', 'stf-ramesh')
    expect(timetableTodayIso(new Date('2026-10-03T20:00:00Z'))).toBe('2026-09-10')
    signInServer('admin', U(99), 'real-school')
    expect(timetableTodayIso(new Date('2026-10-03T20:00:00Z'))).toBe('2026-10-04') // 1:30 am IST on the 4th
    expect(thisMonday('2026-10-04')).toBe('2026-09-28')
  })

  it('a real school’s staff are known by their staff id, never matched to the demo’s people', () => {
    const me = (subdomain: string): MeResponse => ({
      user: { id: U(500), name: 'Asha Rao', phone: null, email: 'asha@real.example' },
      school: { name: 'X', subdomain },
      roles: [{ role: 'teacher', scope: 'own_sections' }],
      activeRole: 'teacher',
      staff: { id: U(501), employeeId: empId('stf-priya'), name: 'Asha Rao', designation: 'Teacher' },
      children: [],
      permissions: { scope: 'own_sections', modules: {}, fields: {}, actions: [] },
      session: { method: 'password', expiresAt: '', idleExpiresAt: '' },
    })
    expect(userFromMe(me('aarambh')).user.id).toBe('stf-priya')
    expect(userFromMe(me('real-school')).user).toMatchObject({ id: U(501), name: 'Asha Rao' })
  })
})
