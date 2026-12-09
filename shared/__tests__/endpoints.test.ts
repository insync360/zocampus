// The typed endpoint factories in shared/api/endpoints, used by the web (src/data/*/api.ts) and the native app
// (apps/mobile/src/data/client.ts). A fake core records each call, so every factory is checked against the path the
// server serves, without a network.
import { describe, expect, it } from 'vitest'
import type { RequestOptions } from '../api/client'
import type { EndpointClient } from '../api/endpoints/client'
import { createAdmissionsApi } from '../api/endpoints/admissions'
import { createAttendanceApi } from '../api/endpoints/attendance'
import { createCommsApi } from '../api/endpoints/comms'
import { createDashboardsApi } from '../api/endpoints/dashboards'
import { createHrApi } from '../api/endpoints/hr'
import { createPayrollApi } from '../api/endpoints/payroll'
import { createExamsApi } from '../api/endpoints/exams'
import { createFeesApi } from '../api/endpoints/fees'
import { createLearningApi } from '../api/endpoints/learning'
import { createNotificationsApi } from '../api/endpoints/notifications'
import { createOfficeApi } from '../api/endpoints/office'
import { createPeopleApi, fetchAllPages } from '../api/endpoints/people'
import { createPrivacyApi } from '../api/endpoints/privacy'
import { createThreadsApi } from '../api/endpoints/threads'
import { createTimetableApi } from '../api/endpoints/timetable'
import { putUpload, UploadError } from '../api/upload'

interface Call {
  method: string
  path: string
  body?: unknown
  options?: RequestOptions & { body?: unknown }
}

/** A core that records each call and answers with what `answer` gives (an empty page by default). */
function fakeCore(
  answer: (call: Call) => unknown = () => ({
    items: [],
    total: 0,
    homework: [],
    refs: { sections: [], subjects: [], teachers: [] },
    nextCursor: null,
  }),
) {
  const calls: Call[] = []
  const record = (call: Call) => {
    calls.push(call)
    return Promise.resolve(answer(call))
  }
  const core = {
    get: (path: string, options?: RequestOptions) => record({ method: 'GET', path, options }),
    post: (path: string, body?: unknown, options?: RequestOptions) => record({ method: 'POST', path, body, options }),
    put: (path: string, body?: unknown, options?: RequestOptions) => record({ method: 'PUT', path, body, options }),
    patch: (path: string, body?: unknown, options?: RequestOptions) => record({ method: 'PATCH', path, body, options }),
    delete: (path: string, options?: RequestOptions & { body?: unknown }) =>
      record({ method: 'DELETE', path, options }),
  } as EndpointClient
  return { core, calls }
}

describe('endpoint factories', () => {
  it('each endpoint factory calls the documented path', async () => {
    const { core, calls } = fakeCore()
    const last = () => calls[calls.length - 1]!

    await createOfficeApi(core).studentDays('s1', '2026-04-01', '2026-12-05')
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/attendance/students/s1/days',
      options: { query: { from: '2026-04-01', to: '2026-12-05' } },
    })

    await createOfficeApi(core).applyLeave(
      { studentId: 's1', from: '2026-12-07', to: '2026-12-07', reason: 'sick' } as never,
      'k1',
    )
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/attendance/leave', options: { idempotencyKey: 'k1' } })

    await createFeesApi(core).account('s1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/fees/accounts/s1' })

    await createFeesApi(core).createOrder({ studentId: 's1', amountPaise: 10_000 } as never, 'k2')
    expect(last()).toMatchObject({
      method: 'POST',
      path: '/v1/fees/online/orders',
      body: { studentId: 's1', amountPaise: 10_000 },
      options: { idempotencyKey: 'k2' },
    })

    await createFeesApi(core).order('o1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/fees/online/orders/o1' })

    await createCommsApi(core).inbox()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/circulars/inbox' })

    await createLearningApi(core).childHomework('s1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/homework/child/s1' })

    await createThreadsApi(core).threads()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/threads' })

    await createExamsApi(core).studentResults('s1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/students/s1/results' })

    await createTimetableApi(core).section('sec', { from: '2026-12-07', to: '2026-12-12' })
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/timetable/sections/sec',
      options: { query: { from: '2026-12-07', to: '2026-12-12' } },
    })

    await createPrivacyApi(core).me()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/privacy/me' })

    await createNotificationsApi(core).unreadCount()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/notifications/unread-count' })

    await createPeopleApi(core).students({ limit: 50 })
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/students', options: { query: { limit: 50 } } })
  })

  it('fetchAllPages reads every page until the total is reached', async () => {
    const pages = [
      { items: [1, 2], total: 3, page: 1, limit: 2 },
      { items: [3], total: 3, page: 2, limit: 2 },
    ]
    const seen: number[] = []
    const items = await fetchAllPages(async (page) => {
      seen.push(page)
      return pages[page - 1]!
    }, 2)
    expect(items).toEqual([1, 2, 3])
    expect(seen).toEqual([1, 2])
  })

  it('the office lists read all pages through the shared helper', async () => {
    const { core, calls } = fakeCore()
    await createOfficeApi(core).leave({ status: 'pending' } as never)
    expect(calls[0]).toMatchObject({
      method: 'GET',
      path: '/v1/attendance/leave',
      options: { query: { status: 'pending', page: 1 } },
    })
  })

  it('the attendance register, HR, payroll and dashboard factories call the documented paths', async () => {
    const { core, calls } = fakeCore()
    const last = () => calls[calls.length - 1]!

    const attendance = createAttendanceApi(core)
    await attendance.open({ sectionId: 'sec', date: '2026-12-07', period: 3 } as never)
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/attendance/registers/open',
      options: { query: { sectionId: 'sec', date: '2026-12-07', period: 3 } },
    })
    await attendance.register('r1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/attendance/registers/r1' })
    await attendance.registers({ from: '2026-12-01', to: '2026-12-07' } as never)
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/attendance/registers',
      options: { query: { from: '2026-12-01', page: 1 } },
    })
    await attendance.submit({ sectionId: 'sec', date: '2026-12-07', period: null, marks: [] }, 'k-sub', {
      currentYear: true,
    })
    expect(last()).toMatchObject({
      method: 'POST',
      path: '/v1/attendance/registers',
      options: { idempotencyKey: 'k-sub', currentYear: true },
    })
    await attendance.submit({ sectionId: 'sec', date: '2026-12-07', period: null, marks: [] }, 'k-sub2')
    expect(last().options).toEqual({ idempotencyKey: 'k-sub2' })
    await attendance.correct('r1', { reason: 'wrong', changes: [] } as never, 'k-cor')
    expect(last()).toMatchObject({
      method: 'POST',
      path: '/v1/attendance/registers/r1/corrections',
      options: { idempotencyKey: 'k-cor' },
    })

    const hr = createHrApi(core)
    await hr.myLeave()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/hr/leave/me' })
    await hr.applyLeave({ type: 'CL' } as never, 'k-l')
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/hr/leave/requests', options: { idempotencyKey: 'k-l' } })
    await hr.decideLeave('lv 1', { decision: 'approve' } as never, 'k-d')
    expect(last()).toMatchObject({
      method: 'POST',
      path: '/v1/hr/leave/requests/lv%201/decision',
      options: { idempotencyKey: 'k-d' },
    })
    await hr.cancelLeave('lv1', {} as never)
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/hr/leave/requests/lv1/cancel' })
    await hr.requestReceiptUpload({ fileName: 'a.pdf' } as never, 'k-r')
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/hr/claims/receipt-uploads' })
    await hr.submitClaim({ amountPaise: 100 } as never, 'k-c')
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/hr/claims', options: { idempotencyKey: 'k-c' } })
    await hr.myClaims()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/hr/claims/me' })
    await hr.leaveRequests({ status: 'pending' } as never)
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/hr/leave/requests',
      options: { query: { status: 'pending', page: 1 } },
    })
    await hr.removeHoliday('h1', 'k-h')
    expect(last()).toMatchObject({ method: 'DELETE', path: '/v1/hr/holidays/h1', options: { idempotencyKey: 'k-h' } })

    const payroll = createPayrollApi(core)
    await payroll.myPayslips()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/payroll/payslips/me' })
    await payroll.payslip('p1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/payroll/payslips/p1' })
    await payroll.preview('2026-12')
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/payroll/preview',
      options: { query: { month: '2026-12' } },
    })
    await payroll.lock('run1', {} as never, 'k-lock')
    expect(last()).toMatchObject({
      method: 'POST',
      path: '/v1/payroll/runs/run1/lock',
      options: { idempotencyKey: 'k-lock' },
    })

    const dashboards = createDashboardsApi(core)
    await dashboards.school()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/dashboard/school' })
    await dashboards.belowThreshold(75, 'sec')
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/reports/below-threshold',
      options: { query: { threshold: '75', sectionId: 'sec' } },
    })
    await dashboards.compliance()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/compliance' })
  })

  it('putUpload PUTs the body to the ticket with its headers, and refuses a failed upload', async () => {
    const sent: { url: string; init: { method: string; headers: Record<string, string>; body: unknown } }[] = []
    const ok = async (url: string, init: { method: string; headers: Record<string, string>; body: unknown }) => {
      sent.push({ url, init })
      return { status: 200 }
    }
    const body = { platformFile: true }
    await putUpload(ok, { url: 'https://s3/x', headers: { 'content-type': 'application/pdf' } }, body)
    expect(sent).toEqual([
      { url: 'https://s3/x', init: { method: 'PUT', headers: { 'content-type': 'application/pdf' }, body } },
    ])

    const refused = putUpload(async () => ({ status: 403 }), { url: 'https://s3/x', headers: {} }, body)
    await expect(refused).rejects.toBeInstanceOf(UploadError)
    await expect(refused).rejects.toMatchObject({ status: 403 })
  })

  it('the admissions factory (Phase 4) calls every /v1/admissions route', async () => {
    const { core, calls } = fakeCore()
    const last = () => calls[calls.length - 1]!
    const api = createAdmissionsApi(core)

    await api.leads({ mine: true, stage: 'new', unassigned: false, q: 'sharma', cursor: 'c1' })
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/admissions/leads',
      options: { query: { mine: 1, stage: 'new', q: 'sharma', cursor: 'c1' } },
    })
    expect(last().options?.query).not.toHaveProperty('unassigned')
    await api.lead('l 1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/admissions/leads/l%201' })
    await api.createLead({ childName: 'A', classApplying: '1', parentName: 'B', phone: '9876543210' }, 'k1')
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/admissions/leads', options: { idempotencyKey: 'k1' } })
    await api.updateLead('l1', { stage: 'contacted' }, 'k2')
    expect(last()).toMatchObject({ method: 'PATCH', path: '/v1/admissions/leads/l1', body: { stage: 'contacted' } })
    await api.addNote('l1', { text: 'Called' })
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/admissions/leads/l1/notes', body: { text: 'Called' } })
    await api.assign({ leadIds: ['l1'], ownerId: null })
    expect(last()).toMatchObject({
      method: 'POST',
      path: '/v1/admissions/leads/assign',
      body: { leadIds: ['l1'], ownerId: null },
    })
    await api.assignees()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/admissions/assignees' })
    await api.requestPhotoUpload({ contentType: 'image/jpeg', sizeBytes: 1000 })
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/admissions/visits/upload' })
    await api.recordVisit({} as never, 'outbox-1')
    expect(last()).toMatchObject({
      method: 'POST',
      path: '/v1/admissions/visits',
      options: { idempotencyKey: 'outbox-1' },
    })
    await api.leadVisits('l1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/admissions/leads/l1/visits' })
    await api.visits({ personId: 's1', date: '2026-12-08' })
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/admissions/visits',
      options: { query: { personId: 's1', date: '2026-12-08' } },
    })
    await api.visitPhoto('v1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/admissions/visits/v1/photo' })
    await api.scoreboard({ from: '2026-12-01', to: '2026-12-08' })
    expect(last()).toMatchObject({
      method: 'GET',
      path: '/v1/admissions/scoreboard',
      options: { query: { from: '2026-12-01', to: '2026-12-08' } },
    })
    await api.setStaffField('s1', { on: false }, 'k3')
    expect(last()).toMatchObject({
      method: 'PUT',
      path: '/v1/admissions/staff/s1/field',
      body: { on: false },
      options: { idempotencyKey: 'k3' },
    })
  })
})
