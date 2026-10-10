// Dashboards and reports in the app's data layer (Prompt 27): in an API session the school's tiles, the "Needs
// attention" alerts, the per-person figures and the below-75% list are the server's. A figure the role may not see is
// 'hidden' (never a number), one that hasn't answered is 'loading', and a real school never sees the demo's numbers,
// loaded or not. The demo school falls back to the mock only until its dashboard loads.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { ApiSchoolDashboard, ApiStaffFigures, ApiStudentFigures } from '@shared/dashboards'
import { ApiError, type ApiClient, type RequestOptions } from '@/lib/api'
import {
  getAllLeaveRequests,
  getAllStudents,
  getAttentionAlerts,
  getBellSchedule,
  getCurrentPeriod,
  getLunchBreak,
  getPendingApprovals,
  getPrincipalQueue,
  getSchoolFigures,
  getStudent,
  getStudentsBelow75,
  getUpcomingEvents,
  searchAll,
} from '@/mock'
import { attendanceKnown, attendanceText, feeStatusKnown } from '@/lib/figures'
import { useDashboardsCache } from '@/store/dashboardsCache'
import { useDataStore } from '@/store/data'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { useTimetableCache } from '@/store/timetableCache'
import { createDashboardsApi } from '@/data/dashboards/api'
import { loadBelowThreshold, loadCompliance, loadSchoolDashboard, loadStaffFigures, loadStudentFigures } from '@/data/dashboards/loaders'
import { cachedBelowThreshold, cachedCompliance } from '@/data/dashboards/read'
import { attendanceToday, schoolNowTime } from '@/data/attendance/today'
import { reportAvailability } from '@/pages/admin/reports/catalog'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`

function stubClient(routes: Record<string, (body?: unknown, options?: RequestOptions) => unknown>) {
  const calls: { method: string; path: string; options?: RequestOptions }[] = []
  const handle = (method: string) => async (path: string, a?: unknown, b?: unknown) => {
    const options = (method === 'GET' ? a : b) as RequestOptions | undefined
    calls.push({ method, path, options })
    const route = routes[`${method} ${path}`]
    if (!route) throw new ApiError({ code: 'not_found', status: 404, message: `no stub for ${method} ${path}` })
    return route(method === 'GET' ? undefined : a, options)
  }
  const client = { get: handle('GET'), post: handle('POST'), put: handle('PUT'), patch: handle('PATCH'), delete: handle('DELETE') } as unknown as ApiClient
  return { client, calls }
}

const refuse = () => {
  throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
}

function signInServer(role: MeResponse['activeRole'], subdomain = 'aarambh') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: subdomain === 'aarambh' ? 'Aarambh Public School' : 'Real School', subdomain },
    currentRole: role === 'accountant' ? 'accountant' : 'admin',
    currentUser: { id: U(9), name: 'Someone', title: '', kind: 'staff' },
    permissions: null,
    serverSkewMs: 0,
  })
}

const dashboard = (over: Partial<ApiSchoolDashboard> = {}): ApiSchoolDashboard => ({
  today: '2026-10-12',
  time: '11:00',
  computedAt: '2026-10-12T05:30:00.000Z',
  hidden: [],
  students: { count: 812, sections: 24 },
  attendance: { present: 700, total: 760, rate: 700 / 760, sections: 24, sectionsMarked: 22, absentToday: 60, threshold: 75, belowThreshold: 7, studentsCounted: 800 },
  staff: { present: 40, total: 44, teaching: 36, onLeave: 2, recorded: 43, rate: 40 / 44 },
  syllabus: { plans: 30, actualPct: 58, expectedPct: 64, behind: 4, staleTeachers: 3 },
  fees: { today: '2026-10-12', collectedTodayPaise: 5_000_000, collectedThisMonthPaise: 40_000_000, outstandingPaise: 23_300_000, outstandingStudents: 12 },
  alerts: [
    { kind: 'syllabus-behind', status: 'bad', count: 2, items: [{ classLabel: '7-B', subject: 'Maths', gap: 18 }, { classLabel: '9-A', subject: 'Science', gap: 12 }] },
    { kind: 'low-attendance', status: 'warn', count: 7, threshold: 75 },
    { kind: 'stale-progress', status: 'warn', count: 1, teachers: ['Latha Rao'] },
    { kind: 'fees-pending', status: 'warn', count: 12, outstandingPaise: 23_300_000, feeDue: { title: 'Term 3 fees due', date: '2026-10-15' } },
    { kind: 'unmarked-registers', status: 'neutral', count: 2, unmarked: [{ label: '3-B', classTeacher: 'Meena K' }, { label: '9-C', classTeacher: null }], late: [{ label: '6-B', markedAt: '10:42' }] },
  ],
  ...over,
})

beforeEach(() => {
  useSession.setState({ source: 'mock', school: null, serverRole: null })
  usePeopleCache.getState().reset()
  useDashboardsCache.getState().reset()
  useTimetableCache.getState().reset()
})
afterEach(() => {
  useSession.setState({ source: 'mock', school: null, serverRole: null })
})

describe('the school figures', () => {
  it('a dev-switcher session reads the mock school', () => {
    const f = getSchoolFigures()
    expect(f.students).toEqual({ state: 'ready', value: { count: 1250, sections: 32 } })
    expect(f.attendance.state === 'ready' && f.attendance.value.rate).toBe(0.945)
    expect(f.staff).toMatchObject({ state: 'ready', value: { present: 72, total: 75 } })
    expect(f.syllabus).toMatchObject({ state: 'ready', value: { actualPct: 72, expectedPct: 76 } })
  })

  it('a real school: loading until the server answers, then the server’s figures; never the demo’s', async () => {
    signInServer('admin', 'real-school')
    expect(getSchoolFigures()).toEqual({ students: { state: 'loading' }, attendance: { state: 'loading' }, staff: { state: 'loading' }, syllabus: { state: 'loading' } })
    expect(getAttentionAlerts()).toEqual([])
    const { client } = stubClient({ 'GET /v1/dashboard/school': () => dashboard() })
    await loadSchoolDashboard(createDashboardsApi(client))
    const f = getSchoolFigures()
    expect(f.today).toBe('2026-10-12')
    expect(f.students).toEqual({ state: 'ready', value: { count: 812, sections: 24 } })
    expect(f.attendance).toMatchObject({ state: 'ready', value: { present: 700, total: 760, sectionsMarked: 22, belowThreshold: 7, studentsCounted: 800 } })
    expect(f.staff).toMatchObject({ state: 'ready', value: { present: 40, total: 44, teaching: 36 } })
    expect(f.syllabus).toEqual({ state: 'ready', value: { plans: 30, actualPct: 58, expectedPct: 64, behind: 4, staleTeachers: 3 } })
  })

  it('a block the role may not see is hidden, never a number (the accountant)', async () => {
    signInServer('accountant', 'real-school')
    const { client } = stubClient({
      'GET /v1/dashboard/school': () => {
        const { attendance: _a, staff: _s, syllabus: _y, ...rest } = dashboard({ hidden: ['attendance', 'staff', 'syllabus'], alerts: [] })
        return rest
      },
    })
    await loadSchoolDashboard(createDashboardsApi(client))
    const f = getSchoolFigures()
    expect(f.students.state).toBe('ready')
    expect([f.attendance, f.staff, f.syllabus]).toEqual([{ state: 'hidden' }, { state: 'hidden' }, { state: 'hidden' }])
  })

  it('a role refused the whole dashboard sees every figure hidden and no alerts', async () => {
    signInServer('admin', 'real-school')
    const { client } = stubClient({ 'GET /v1/dashboard/school': refuse })
    expect(await loadSchoolDashboard(createDashboardsApi(client))).toBe(false)
    const f = getSchoolFigures()
    expect([f.students, f.attendance, f.staff, f.syllabus].map((x) => x.state)).toEqual(['hidden', 'hidden', 'hidden', 'hidden'])
    expect(getAttentionAlerts()).toEqual([])
  })

  it('the demo school shows the mock until its dashboard loads, then the server’s', async () => {
    signInServer('admin')
    expect(getSchoolFigures().students).toEqual({ state: 'ready', value: { count: 1250, sections: 32 } })
    const { client } = stubClient({ 'GET /v1/dashboard/school': () => dashboard({ students: { count: 160, sections: 32 } }) })
    await loadSchoolDashboard(createDashboardsApi(client))
    expect(getSchoolFigures().students).toEqual({ state: 'ready', value: { count: 160, sections: 32 } })
  })
})

describe('needs attention', () => {
  it('is the server’s list, worded from the server’s own numbers', async () => {
    signInServer('admin', 'real-school')
    const { client } = stubClient({ 'GET /v1/dashboard/school': () => dashboard() })
    await loadSchoolDashboard(createDashboardsApi(client))
    const alerts = getAttentionAlerts()
    expect(alerts.map((a) => [a.kind, a.status, a.count, a.title, a.meta])).toEqual([
      ['syllabus-behind', 'bad', 2, '2 classes more than 10% behind syllabus', '7-B Maths (18% behind), 9-A Science (12% behind)'],
      ['low-attendance', 'warn', 7, '7 students below 75% attendance', 'This year, across the school'],
      ['stale-progress', 'warn', 1, "1 teacher hasn't updated progress this week", 'Latha Rao'],
      ['fees-pending', 'warn', 12, '12 students with pending fees · ₹2.33L', 'Term 3 fees due · Thu, 15 Oct'],
      ['unmarked-registers', 'neutral', 2, '2 classes not marked by 10:30', '3-B (Meena K), 9-C · marked late: 6-B at 10:42 AM'],
    ])
    // The translated screens word it from the same alert.
    expect(alerts.every((a) => a.api?.kind === a.kind)).toBe(true)
  })
})

describe('per-person figures', () => {
  const students = (): ApiStudentFigures => ({
    today: '2026-10-12',
    from: '2026-04-01',
    threshold: 75,
    shows: { attendance: true, feeStatus: true },
    students: [
      { studentId: U(1), admissionNo: 'R-001', attendancePct: 62, attendanceDays: 110, feeStatus: 'overdue' },
      { studentId: U(2), admissionNo: 'R-002', attendancePct: 96, attendanceDays: 110, feeStatus: 'paid' },
      // No register yet, and no fee account.
      { studentId: U(3), admissionNo: 'R-003', attendancePct: null, attendanceDays: 0, feeStatus: null },
    ],
  })
  const core = (n: number, rollNo: number) => ({
    id: U(n),
    admissionNo: `R-00${n}`,
    firstName: `Student${n}`,
    lastName: 'Rao',
    sectionId: U(40),
    rollNo,
    dob: '2014-05-01',
    gender: 'F' as const,
    house: '',
    guardianIds: [],
    apaarId: '',
  })
  const putStudents = () =>
    usePeopleCache.setState({
      students: { [U(1)]: core(1, 1), [U(2)]: core(2, 2), [U(3)]: core(3, 3) } as never,
      studentOrder: [U(1), U(2), U(3)],
      loaded: { ...usePeopleCache.getState().loaded, students: true },
    })

  it('a real school’s student has no figure until the server gives one: "—", never 0% or "Due"', async () => {
    signInServer('admin', 'real-school')
    putStudents()
    const before = getStudent(U(1))!
    expect([attendanceKnown(before), attendanceText(before), feeStatusKnown(before)]).toEqual([false, '—', false])
    expect(getStudentsBelow75()).toEqual([])

    const { client } = stubClient({ 'GET /v1/dashboard/students': () => students() })
    expect(await loadStudentFigures(createDashboardsApi(client))).toBe(3)
    const [a, b, c] = getAllStudents()
    expect([a!.attendancePct, a!.attendanceDays, a!.feeStatus, attendanceText(a!), feeStatusKnown(a!)]).toEqual([62, 110, 'overdue', '62%', true])
    expect([attendanceText(b!), b!.feeStatus]).toEqual(['96%', 'paid'])
    // No register day and no account: still no figure.
    expect([attendanceKnown(c!), attendanceText(c!), feeStatusKnown(c!)]).toEqual([false, '—', false])
    // The below-75% list is made of the same figures, and never includes a student without one.
    expect(getStudentsBelow75().map((s) => s.id)).toEqual([U(1)])
  })

  it('a figure the role may not see stays unknown for everyone (attendance for the accountant)', async () => {
    signInServer('accountant', 'real-school')
    putStudents()
    const { client } = stubClient({
      'GET /v1/dashboard/students': () => ({
        ...students(),
        shows: { attendance: false, feeStatus: true },
        students: students().students.map(({ attendancePct: _p, attendanceDays: _d, ...s }) => s),
      }),
    })
    await loadStudentFigures(createDashboardsApi(client))
    expect(getAllStudents().map(attendanceText)).toEqual(['—', '—', '—'])
    expect(getAllStudents().map((s) => s.feeStatus)).toEqual(['overdue', 'paid', 'due'])
    expect(getStudentsBelow75()).toEqual([])
  })

  it('the demo school’s figures replace the mock’s for its students, and hide them when the role may not see them', async () => {
    signInServer('admin')
    usePeopleCache.setState({
      students: { 'stu-rahul': { ...core(1, 12), id: 'stu-rahul', admissionNo: 'APS-2017-0412' } } as never,
      studentOrder: ['stu-rahul'],
      apiId: { 'stu-rahul': U(1) },
      appId: { [U(1)]: 'stu-rahul' },
      loaded: { ...usePeopleCache.getState().loaded, students: true },
    })
    // Before the figures: the mock's (the demo's database is the mock).
    expect(getStudent('stu-rahul')!.attendancePct).toBe(useDataStore.getState().students.find((s) => s.id === 'stu-rahul')!.attendancePct)
    const { client } = stubClient({
      'GET /v1/dashboard/students': () => ({ ...students(), students: [{ studentId: U(1), admissionNo: 'APS-2017-0412', attendancePct: 91, attendanceDays: 61, feeStatus: 'overdue' }] }),
    })
    await loadStudentFigures(createDashboardsApi(client))
    expect(getStudent('stu-rahul')).toMatchObject({ attendancePct: 91, attendanceDays: 61, feeStatus: 'overdue', feeKnown: true })
    // Refused altogether: nothing is written, and nothing breaks.
    const refused = stubClient({ 'GET /v1/dashboard/students': refuse })
    expect(await loadStudentFigures(createDashboardsApi(refused.client))).toBe(0)
  })

  it('staff attendance this year comes from the server; none recorded prints "—"', async () => {
    signInServer('admin', 'real-school')
    usePeopleCache.setState({
      staff: {
        [U(71)]: { id: U(71), employeeId: 'E-1', name: 'Latha Rao', type: 'teaching', department: 'Maths', designation: 'TGT', joiningDate: '2020-06-01', classTeacherOf: [] },
        [U(72)]: { id: U(72), employeeId: 'E-2', name: 'New Person', type: 'teaching', department: 'Maths', designation: 'TGT', joiningDate: '2026-10-01', classTeacherOf: [] },
      } as never,
      staffOrder: [U(71), U(72)],
      loaded: { ...usePeopleCache.getState().loaded, staff: true },
    })
    const figures: ApiStaffFigures = {
      today: '2026-10-12',
      from: '2026-04-01',
      staff: [
        { staffId: U(71), employeeId: 'E-1', attendancePct: 97, days: 120 },
        { staffId: U(72), employeeId: 'E-2', attendancePct: null, days: 0 },
      ],
    }
    const { client } = stubClient({ 'GET /v1/dashboard/staff': () => figures })
    await loadStaffFigures(createDashboardsApi(client))
    const { getAllStaff } = await import('@/mock')
    const [a, b] = getAllStaff()
    expect([attendanceText(a!), attendanceText(b!)]).toEqual(['97%', '—'])
    // Staff leave isn't on School OS yet: a real school's people have no balance to show.
    expect([a!.leaveKnown, b!.leaveKnown]).toEqual([false, false])
  })

  it('a load that answers after the session changed is dropped', async () => {
    signInServer('admin', 'real-school')
    putStudents()
    const { client } = stubClient({
      'GET /v1/dashboard/students': () => {
        // The person signs out while the request is in flight.
        usePeopleCache.getState().reset()
        useDashboardsCache.getState().reset()
        return students()
      },
    })
    await expect(loadStudentFigures(createDashboardsApi(client))).rejects.toThrow('session changed')
    expect(usePeopleCache.getState().studentExtras).toEqual({})
  })
})

describe('what a real school never sees from the mock', () => {
  it('no approvals queue, staff leave, demo search results or demo clock', () => {
    // The dev switcher: the mock's.
    expect(getPrincipalQueue().length).toBeGreaterThan(0)
    expect(getAllLeaveRequests().length).toBeGreaterThan(0)
    expect(searchAll('sharma').students.length).toBeGreaterThan(0)
    expect(schoolNowTime()).toBe('13:10')
    expect(attendanceToday()).toBe('2026-09-10')

    signInServer('admin', 'real-school')
    expect(getPrincipalQueue()).toEqual([])
    expect(getPendingApprovals()).toEqual([])
    expect(getAllLeaveRequests()).toEqual([])
    expect(searchAll('sharma')).toEqual({ students: [], staff: [], receipts: [] })
    // The real clock, in India.
    const at = new Date('2026-10-12T04:05:00.000Z')
    expect(schoolNowTime(at)).toBe('09:35')
    expect(attendanceToday(at)).toBe('2026-10-12')
    // "This week" starts on the school's day, not on 10 September.
    expect(getUpcomingEvents(7)).toEqual([])
  })

  it('the bell schedule is the school’s own, with lunch as its longest break', () => {
    expect(getBellSchedule()).toHaveLength(8)
    expect(getLunchBreak()).toEqual({ afterPeriod: 4, startTime: '11:30', endTime: '12:10' })
    signInServer('admin', 'real-school')
    // Nothing loaded: no periods at all (never the demo's eight).
    expect(getBellSchedule()).toEqual([])
    expect(getLunchBreak()).toBeUndefined()
    expect(getCurrentPeriod('09:00')).toBeUndefined()
    useTimetableCache.setState({
      bells: [
        { period: 1, startTime: '09:00', endTime: '09:40' },
        { period: 2, startTime: '09:45', endTime: '10:25' },
        { period: 3, startTime: '11:00', endTime: '11:40' },
      ],
    })
    expect(getBellSchedule().map((b) => b.period)).toEqual([1, 2, 3])
    expect(getLunchBreak()).toEqual({ afterPeriod: 2, startTime: '10:25', endTime: '11:00' })
    expect([getCurrentPeriod('09:10'), getCurrentPeriod('10:30'), getCurrentPeriod('12:00')]).toEqual([1, 'lunch', undefined])
  })
})

describe('reports and compliance from the server', () => {
  it('keeps a report per level and section; a refusal reads as null (not shown), not as an empty list', async () => {
    signInServer('admin', 'real-school')
    const { client, calls } = stubClient({
      'GET /v1/reports/below-threshold': (_b, options) =>
        options?.query?.sectionId ? refuse() : { today: '2026-10-12', from: '2026-04-01', threshold: Number(options?.query?.threshold), rows: [], studentsCounted: 800, lowestPct: 77, truncated: false },
      'GET /v1/compliance': refuse,
    })
    const api = createDashboardsApi(client)
    await loadBelowThreshold(90, undefined, api)
    expect(calls[0]!.options?.query).toEqual({ threshold: '90' })
    expect(cachedBelowThreshold(90)).toMatchObject({ threshold: 90, lowestPct: 77 })
    expect(cachedBelowThreshold(75)).toBeUndefined()
    await loadBelowThreshold(75, U(40), api)
    expect(cachedBelowThreshold(75, U(40))).toBeNull()
    await loadCompliance(api)
    expect(cachedCompliance()).toBeNull()
  })

  it('says where each report stands for a real school', () => {
    expect(reportAvailability('attendance-register')).toEqual({ state: 'live' })
    expect(reportAvailability('library-overdue')).toEqual({ state: 'v1.1' })
    expect(reportAvailability('payroll-register').state).toBe('pending')
    expect(reportAvailability('exam-analysis')).toEqual({ state: 'live' })
  })
})
