// Prompt 14's data layer: the '@/mock' selectors read the office cache in an API session (the daily view, leave,
// the console's Today and its "sections marked" count, staff check-ins), loaders fill it through the demo bridge,
// actions send the API's ids, student leave never falls back to the mock in an API session, and the cache clears on a
// session change. The API client is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiRegisterSummary } from '@shared/attendance'
import { sectionsMarked, type ApiAttendanceOverview, type ApiLeaveRequest, type ApiStaffDay } from '@shared/attendance-office'
import type { ApiClient } from '@/lib/api'
import {
  getAllAttendanceCorrections,
  getApprovedLeave,
  getDailyAttendance,
  getSchoolRegisters,
  getStaffToday,
  getSectionStrength,
  getStudent,
  getStudentLeaves,
  getTodayAbsentees,
  getTodayAttendance,
  TODAY_ISO,
} from '@/mock'
import { students as fixtureStudents } from '@/mock/data/students'
import { useDataStore } from '@/store/data'
import { useAttendanceCache } from '@/store/attendanceCache'
import { useAttendanceOfficeCache } from '@/store/attendanceOfficeCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createOfficeApi } from '@/data/attendance/office-api'
import { loadLeave, loadOverview, loadStaffDays, loadStudentDays } from '@/data/attendance/office-loaders'
import { apiActions } from '@/data/attendance/office-actions'

const U = (n: number) => `0199b000-0000-7000-8000-${String(n).padStart(12, '0')}`
const rahul = fixtureStudents.find((s) => s.id === 'stu-rahul')!
const kiara = fixtureStudents.find((s) => s.id === 'stu-10a-22')!
const RAHUL_API = U(2001)
const PRIYA = { staffId: U(30), employeeId: 'APS-T-001', name: 'Priya Sharma' }
const section = (id: number, className: string, sectionName: string) => ({ id: U(id), className, sectionName, label: `${className}-${sectionName}` })

function signInServer(subdomain = 'aarambh', role: 'parent' | 'admin' | 'teacher' = 'parent') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role,
    currentUser: { id: role === 'parent' ? 'gdn-suresh' : 'stf-ramesh', name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
}

const morning = (over: Partial<ApiRegisterSummary> = {}): ApiRegisterSummary => ({
  id: U(500),
  section: section(1, '10', 'A'),
  date: TODAY_ISO,
  period: null,
  submittedAt: '2026-09-10T03:25:00.000Z',
  markedAt: '08:55',
  markedBy: PRIYA,
  counts: { total: 40, present: 37, late: 1, halfday: 0, absent: 2, leave: 1 },
  corrections: 0,
  ...over,
})

function leave(over: Partial<ApiLeaveRequest> = {}): ApiLeaveRequest {
  return {
    id: U(700),
    student: { id: RAHUL_API, admissionNo: rahul.admissionNo, firstName: 'Rahul', lastName: 'Sharma', rollNo: 12, sectionId: U(1) },
    from: '2026-08-12',
    to: '2026-08-12',
    reason: 'Sick',
    note: null,
    status: 'pending',
    appliedAt: '2026-09-09T02:30:00.000Z',
    appliedOn: '2026-09-09',
    appliedBy: { guardianId: U(800), name: 'Kavita Sharma' },
    decidedAt: null,
    decidedBy: null,
    ...over,
  }
}

/** A stub client: GETs answer from `routes` by path, writes are recorded. */
function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string; query?: unknown }[] = []
  const answer = (path: string) => {
    const hit = Object.entries(routes).find(([p]) => path.endsWith(p))
    if (!hit) throw new Error(`no stub for ${path}`)
    return hit[1]
  }
  const write = (method: string) => async (path: string, body?: unknown, options?: { idempotencyKey?: string }) => {
    calls.push({ method, path, body, key: options?.idempotencyKey })
    return answer(path)
  }
  const client = {
    get: async (path: string, options?: { query?: unknown }) => {
      calls.push({ method: 'GET', path, query: options?.query })
      return answer(path)
    },
    post: write('POST'),
    put: write('PUT'),
  } as unknown as ApiClient
  return { api: createOfficeApi(client), calls }
}

beforeEach(() => {
  useAttendanceCache.getState().reset()
  useAttendanceOfficeCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

describe("the parent's days (the daily view from the API)", () => {
  it('a period absence the server reports as the day shows as absent today, and the term % follows the days', async () => {
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API } })
    const { api } = stub({
      '/days': {
        student: { id: RAHUL_API, admissionNo: rahul.admissionNo, firstName: 'Rahul', lastName: 'Sharma', rollNo: 12 },
        from: '2026-04-01',
        to: TODAY_ISO,
        days: [
          { date: '2026-09-09', period: null, status: 'present', markedAt: '08:55', markedBy: PRIYA },
          { date: TODAY_ISO, period: 6, status: 'absent', markedAt: '13:10', markedBy: PRIYA },
        ],
      },
    })
    await loadStudentDays('stu-rahul', '2026-04-01', TODAY_ISO, api)
    expect(getTodayAttendance('stu-rahul')).toMatchObject({ status: 'absent', period: 6, markedAt: '13:10', markedBy: 'stf-priya' })
    expect(getDailyAttendance('stu-rahul', '2026-09').map((r) => r.status)).toEqual(['present', 'absent'])
    expect(usePeopleCache.getState().studentExtras['stu-rahul']?.attendancePct).toBe(50)
  })

  it('a dev-switcher session reads the mock; a real school never sees the demo’s days', () => {
    expect(getTodayAttendance('stu-ananya')).toMatchObject({ status: 'absent' })
    signInServer('pilot-one')
    expect(getTodayAttendance('stu-ananya')).toBeUndefined()
    expect(getDailyAttendance('stu-rahul', '')).toEqual([])
  })
})

describe('student leave', () => {
  it("an API session never falls back to the mock's leave, even in the demo; once loaded it reads the API's", async () => {
    signInServer('aarambh')
    expect(getStudentLeaves('stu-rahul')).toEqual([])
    expect(getApprovedLeave(kiara.id, TODAY_ISO)).toBeUndefined()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API } })
    const { api } = stub({
      '/leave': {
        items: [leave(), leave({ id: U(701), from: '2026-08-27', to: '2026-08-27', status: 'approved', decidedBy: PRIYA, decidedAt: '2026-08-24T11:30:00Z' })],
        total: 2,
        page: 1,
        limit: 500,
      },
    })
    await loadLeave('stu-rahul', api)
    expect(getStudentLeaves('stu-rahul').map((l) => [l.from, l.status, l.appliedByName])).toEqual([
      ['2026-08-12', 'pending', 'Kavita Sharma'],
      ['2026-08-27', 'approved', 'Kavita Sharma'],
    ])
    expect(getApprovedLeave('stu-rahul', '2026-08-27')).toMatchObject({ reason: 'Sick' })
  })

  it('the parent applies with the API id and one key; the teacher declines as "declined"', async () => {
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API } })
    const { api, calls } = stub({ '/attendance/leave': leave(), '/decision': leave({ status: 'declined', decidedBy: PRIYA }) })
    const actions = apiActions(api, queryClient)
    await actions.applyStudentLeave({ studentId: 'stu-rahul', from: '2026-08-12', to: '2026-08-12', reason: 'Sick', appliedBy: 'gdn-suresh', key: 'k-1' })
    expect(calls.at(-1)).toMatchObject({ method: 'POST', key: 'k-1', body: { studentId: RAHUL_API, from: '2026-08-12', reason: 'Sick', note: null } })
    await actions.setStudentLeaveStatus(U(700), 'rejected', 'k-2')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: `/v1/attendance/leave/${U(700)}/decision`, body: { decision: 'declined' }, key: 'k-2' })
    expect(getStudentLeaves('stu-rahul')[0]?.status).toBe('rejected')
  })
})

describe("the console's Today", () => {
  const overview: ApiAttendanceOverview = {
    date: TODAY_ISO,
    sections: [
      { section: section(1, '10', 'A'), classTeacher: PRIYA, enrolled: 40, morning: morning(), headcount: null, lastHeadcountTotal: null },
      {
        section: section(2, '9', 'C'),
        classTeacher: null,
        enrolled: 0,
        morning: null,
        headcount: null,
        lastHeadcountTotal: 38,
      },
      {
        section: section(3, '1', 'A'),
        classTeacher: null,
        enrolled: 0,
        morning: null,
        headcount: { id: U(900), sectionId: U(3), date: TODAY_ISO, present: 35, total: 40, recordedAt: '2026-09-10T03:39:00Z', markedAt: '09:09', recordedBy: { staffId: null, employeeId: null, name: 'Sneha Pillai' } },
        lastHeadcountTotal: 40,
      },
    ],
    absentees: [{ student: { id: RAHUL_API, admissionNo: rahul.admissionNo, firstName: 'Rahul', lastName: 'Sharma', rollNo: 12 }, sectionId: U(1), period: 6 }],
  }

  it('"sections marked" on the dashboard and Today is exactly the registers and head counts the API reported', async () => {
    signInServer('aarambh', 'admin')
    const { api } = stub({ '/overview': overview })
    await loadOverview(TODAY_ISO, api)
    const rows = getSchoolRegisters()
    expect(rows.map((r) => [r.sectionId, r.present ?? null, r.onSchoolOs])).toEqual([
      ['sec-10a', 37, true],
      ['sec-9c', null, false],
      ['sec-1a', 35, false],
    ])
    expect(rows.filter((r) => r.present != null).length).toBe(sectionsMarked(overview.sections).marked)
    expect(getTodayAbsentees()).toEqual([{ student: getStudent('stu-rahul'), period: 6 }])
    // A screen without the student's days (the principal's People) still knows who is absent today.
    expect(getTodayAttendance('stu-rahul')).toMatchObject({ status: 'absent', period: 6 })
    // Anyone else in a marked section is present; a section not marked says nothing.
    expect(getTodayAttendance('stu-10a-22')).toMatchObject({ status: 'present' })
    expect(getTodayAttendance('stu-ananya')).toBeUndefined()
    // A paper section's class size comes from its last head count.
    expect(getSectionStrength('sec-9c')).toBe(38)
    // The register screens can open the sections by their API ids.
    expect(useAttendanceCache.getState().ids.section['sec-9c']).toBe(U(2))
  })

  it('a role refused the overview sees no registers, not the demo’s; a real school without a load sees none', async () => {
    signInServer('aarambh', 'teacher')
    const { ApiError } = await import('@/lib/api')
    const { api } = stub({})
    vi.spyOn(api, 'overview').mockRejectedValue(new ApiError({ code: 'forbidden', status: 403, message: 'no' }))
    await loadOverview(TODAY_ISO, api)
    expect(getSchoolRegisters()).toEqual([])
    signInServer('pilot-one', 'admin')
    expect(getSchoolRegisters()).toEqual([])
    expect(getAllAttendanceCorrections()).toEqual([])
  })

  it('the head count goes to the API with the section’s API id', async () => {
    signInServer('aarambh', 'admin')
    const { api, calls } = stub({ '/overview': overview, '/headcounts': {} })
    await loadOverview(TODAY_ISO, api)
    await apiActions(api, queryClient).recordSectionHeadcount({ sectionId: 'sec-9c', date: TODAY_ISO, present: 30, total: 38, markedBy: 'stf-ramesh', key: 'k-3' })
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { sectionId: U(2), date: TODAY_ISO, present: 30, total: 38 }, key: 'k-3' })
  })
})

describe('staff check-ins', () => {
  const day = (over: Partial<ApiStaffDay> = {}): ApiStaffDay => ({
    staffId: PRIYA.staffId,
    employeeId: PRIYA.employeeId,
    date: TODAY_ISO,
    status: 'present',
    checkIn: '08:21',
    checkOut: null,
    source: 'app',
    reason: null,
    recordedByName: null,
    recordedAtTime: '08:21',
    ...over,
  })

  it("the day loaded for the staff answers getStaffToday (bridged ids); a real school without a load sees nothing", async () => {
    signInServer('aarambh', 'admin')
    const { api } = stub({ '/staff-days': { items: [day()] } })
    await loadStaffDays(TODAY_ISO, TODAY_ISO, undefined, api)
    expect(getStaffToday('stf-priya')).toMatchObject({ checkIn: '08:21', source: 'app' })
    // Loaded for everyone today: someone not listed hasn't checked in (not the mock's record).
    expect(getStaffToday('stf-ravi')).toBeUndefined()
    signInServer('pilot-one', 'admin')
    expect(getStaffToday('stf-priya')).toBeUndefined()
  })

  it('check-in sends the day; the office’s manual entry goes to the person’s API id', async () => {
    signInServer('aarambh', 'teacher')
    const { api, calls } = stub({ '/check-in': day({ checkIn: '13:40', status: 'late' }), '/2026-09-09': day({ date: '2026-09-09', status: 'absent', checkIn: null, source: 'manual', reason: 'Not well', recordedByName: 'Ramesh Pai' }) })
    const actions = apiActions(api, queryClient)
    await actions.checkIn('stf-priya')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/v1/attendance/staff-days/me/check-in', body: { date: TODAY_ISO } })
    expect(getStaffToday('stf-priya')).toMatchObject({ checkIn: '13:40', status: 'late' })
    await actions.recordStaffAttendance({ staffId: 'stf-priya', date: '2026-09-09', status: 'absent', reason: 'Not well', by: 'Ramesh Pai', key: 'k-4' })
    expect(calls.at(-1)).toMatchObject({
      method: 'PUT',
      path: `/v1/attendance/staff-days/${PRIYA.staffId}/2026-09-09`,
      body: { status: 'absent', checkIn: null, checkOut: null, reason: 'Not well' },
      key: 'k-4',
    })
  })
})

describe('session change', () => {
  it("clears the office cache, so the next person never sees the previous one's days", async () => {
    clearCachesOnSessionChange()
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API } })
    const { api } = stub({ '/days': { student: {}, from: TODAY_ISO, to: TODAY_ISO, days: [{ date: TODAY_ISO, period: null, status: 'absent', markedAt: '08:55', markedBy: PRIYA }] } })
    await loadStudentDays('stu-rahul', TODAY_ISO, TODAY_ISO, api)
    expect(Object.keys(useAttendanceOfficeCache.getState().days)).toHaveLength(1)
    signInServer('aarambh', 'admin')
    expect(Object.keys(useAttendanceOfficeCache.getState().days)).toHaveLength(0)
  })
})
