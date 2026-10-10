// Prompt 28's data layer: the '@/mock' selectors read the HR cache in an API session (staff leave and balances, claims,
// HR's holiday list, who is away) and never the mock's, the demo school included; loaders fill it through the demo
// bridge; normalizers turn half days into days and paise into rupees; actions send the API's ids and bodies (a claim's
// bill goes ticket → PUT → post); the day-count preview uses the shared rule on the school's calendar; and the cache
// clears on a session change. The API client is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiClaim, ApiHoliday, ApiHrStaff, ApiLeaveBalances, ApiMyClaims, ApiMyLeave, ApiStaffLeaveRequest } from '@shared/hr'
import { DEFAULT_LEAVE_TYPES } from '@shared/hr'
import { ApiError, type ApiClient } from '@/lib/api'
import {
  findHoliday,
  getAllClaims,
  getAllLeaveRequests,
  getClaims,
  getHolidays,
  getLeaveBalance,
  leaveBalanceSummary,
  getLeavePolicies,
  getLeaveTypeOptions,
  getNotifications,
  getPendingStaffLeave,
  getPrincipalQueue,
  getStaffLeaveBalances,
  getStaffLeaveForCover,
  getStaffLeaveRequests,
  getStaffOnLeave,
  getUpcomingApprovedLeave,
  getWorkingDays,
  leaveDaysOf,
} from '@/mock'
import { useDataStore } from '@/store/data'
import { useHrCache } from '@/store/hrCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createHrApi } from '@/data/hr/api'
import { apiActions, claimFileProblem, hrActions } from '@/data/hr/actions'
import { hrKeys, loadAway, loadClaims, loadHolidays, loadLeaveBalances, loadLeaveRequests, loadMyClaims, loadMyLeave } from '@/data/hr/loaders'
import { claimFrom, holidayFrom, leaveRequestFrom, policyFrom } from '@/data/hr/normalize'
import { cachedHrYear, formatClaimAmount, hrBalancesKnown, previewLeaveDays } from '@/data/hr/read'
import { cachedStaff } from '@/data/people/read'
import { hrNoticeIds } from '@/data/notifications/hooks'
import { bridgeFor, identityBridge } from '@/data/people/bridge'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const PRIYA: ApiHrStaff = { id: U(30), employeeId: 'APS-T-001', name: 'Priya Sharma', designation: 'TGT Maths', department: 'Mathematics' }
const RAVI: ApiHrStaff = { id: U(31), employeeId: 'APS-T-005', name: 'Ravi Kumar', designation: 'TGT Science', department: 'Science' }
const YEAR = { label: '2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31' }
const GANESH: ApiHoliday = { id: U(900), date: '2026-09-14', endDate: null, name: 'Ganesh Chaturthi', kind: 'festival' }
const DUSSEHRA: ApiHoliday = { id: U(901), date: '2026-10-19', endDate: '2026-10-24', name: 'Dussehra holidays', kind: 'school' }
const CONTEXT = {
  year: YEAR,
  today: '2026-09-10',
  types: [...DEFAULT_LEAVE_TYPES],
  calendar: { workingDays: [1, 2, 3, 4, 5, 6], holidays: [GANESH, DUSSEHRA] },
}

function signInServer(subdomain = 'aarambh', role: 'teacher' | 'admin' | 'principal' = 'teacher') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role,
    currentUser: { id: 'stf-priya', name: 'Priya Sharma', title: '', kind: 'staff' },
    permissions: null,
  })
}

function request(over: Partial<ApiStaffLeaveRequest> = {}): ApiStaffLeaveRequest {
  return {
    id: U(700),
    staff: PRIYA,
    typeCode: 'CL',
    from: '2026-09-12',
    to: '2026-09-15',
    halfDay: false,
    halfDays: 4,
    paid: true,
    reason: 'Family function',
    status: 'pending',
    appliedAt: '2026-09-10T04:00:00.000Z',
    appliedOn: '2026-09-10',
    decidedAt: null,
    decidedOn: null,
    decidedBy: null,
    decisionNote: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    ...over,
  }
}

function claim(over: Partial<ApiClaim> = {}): ApiClaim {
  return {
    id: U(800),
    number: 'CLM-0037',
    staff: PRIYA,
    type: 'travel',
    amountPaise: 64_050,
    expenseDate: '2026-09-08',
    description: 'Auto fare to the olympiad',
    receipt: { fileName: 'auto.jpg', contentType: 'image/jpeg', sizeBytes: 2048 },
    status: 'submitted',
    submittedAt: '2026-09-09T05:00:00.000Z',
    submittedOn: '2026-09-09',
    decidedOn: null,
    decidedBy: null,
    note: null,
    payout: null,
    payrollMonth: null,
    paidOn: null,
    paidReference: null,
    ...over,
  }
}

const balance = (staffId: string, typeCode: string, entitled: number, available: number, pending = 0) => ({
  staffId,
  typeCode,
  entitledHalfDays: entitled,
  adjustedHalfDays: 0,
  usedHalfDays: entitled - available,
  availableHalfDays: available,
  pendingHalfDays: pending,
})

const myLeave = (over: Partial<ApiMyLeave> = {}): ApiMyLeave => ({
  ...CONTEXT,
  staff: PRIYA,
  balances: [balance(PRIYA.id, 'CL', 24, 16, 4), balance(PRIYA.id, 'SL', 20, 20), balance(PRIYA.id, 'EL', 30, 22)],
  requests: [request()],
  ...over,
})

/** A stub client: GETs and writes answer from `routes` by path suffix (a function gets the body); calls are recorded. */
function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string; query?: unknown }[] = []
  const answer = (path: string, body?: unknown) => {
    const hit = Object.entries(routes).find(([p]) => path.endsWith(p))
    if (!hit) throw new Error(`no stub for ${path}`)
    return typeof hit[1] === 'function' ? (hit[1] as (b: unknown) => unknown)(body) : hit[1]
  }
  const write = (method: string) => async (path: string, body?: unknown, options?: { idempotencyKey?: string }) => {
    calls.push({ method, path, body, key: options?.idempotencyKey })
    return answer(path, body)
  }
  const client = {
    get: async (path: string, options?: { query?: unknown }) => {
      calls.push({ method: 'GET', path, query: options?.query })
      return answer(path)
    },
    post: write('POST'),
    put: write('PUT'),
    delete: async (path: string, options?: { idempotencyKey?: string }) => {
      calls.push({ method: 'DELETE', path, key: options?.idempotencyKey })
      return answer(path)
    },
  } as unknown as ApiClient
  return { api: createHrApi(client), calls }
}

/** A query client that only records what was invalidated. */
function recordingClient() {
  const invalidated: unknown[] = []
  const client = { invalidateQueries: async ({ queryKey }: { queryKey: unknown }) => void invalidated.push(queryKey) } as unknown as QueryClient
  return { client, invalidated }
}

beforeEach(() => {
  useHrCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

describe('normalizers', () => {
  it('a leave request: half days become days, the status keeps its name, the staff id goes through the bridge', () => {
    const demo = leaveRequestFrom(request({ halfDay: true, halfDays: 1, to: '2026-09-12', status: 'cancelled', decisionNote: 'ok' }), bridgeFor('aarambh'))
    expect(demo).toMatchObject({ id: U(700), staffId: 'stf-priya', type: 'CL', days: 0.5, halfDay: true, status: 'cancelled', decisionNote: 'ok', paid: true })
    expect(leaveRequestFrom(request(), identityBridge)).toMatchObject({ staffId: PRIYA.id, days: 2 })
    expect(leaveRequestFrom(request(), identityBridge).halfDay).toBeUndefined()
  })

  it('a claim: paise become rupees, its number is its id, the receipt and payout come across', () => {
    const c = claimFrom(claim({ status: 'approved', payout: 'payroll', payrollMonth: '2026-09', note: null }), bridgeFor('aarambh'))
    expect(c).toMatchObject({ id: 'CLM-0037', apiId: U(800), staffId: 'stf-priya', type: 'Travel', amount: 640.5, amountPaise: 64_050, receiptName: 'auto.jpg', hasReceipt: true })
    expect(c).toMatchObject({ status: 'approved', payout: 'payroll', payrollMonth: '2026-09', date: '2026-09-08', submittedOn: '2026-09-09' })
    expect(claimFrom(claim({ receipt: null }), identityBridge)).toMatchObject({ hasReceipt: false })
    expect(claimFrom(claim({ receipt: null }), identityBridge).receiptName).toBeUndefined()
    // ₹ in the Indian format; paise only when there are any.
    expect(formatClaimAmount(640.5)).toBe('₹640.50')
    expect(formatClaimAmount(125_000)).toBe('₹1,25,000')
  })

  it('a holiday and a leave type in the console’s shapes', () => {
    expect(holidayFrom(GANESH)).toEqual({ id: U(900), date: '2026-09-14', name: 'Ganesh Chaturthi', kind: 'Festival' })
    expect(holidayFrom(DUSSEHRA)).toMatchObject({ endDate: '2026-10-24', kind: 'School' })
    expect(policyFrom(DEFAULT_LEAVE_TYPES[0]!)).toMatchObject({ code: 'CL', quota: 12, carryForward: 'Lapses on 31 March' })
    expect(policyFrom(DEFAULT_LEAVE_TYPES[1]!)).toMatchObject({ code: 'SL', quota: 10, carryForward: 'Up to 30 days' })
    expect(policyFrom(DEFAULT_LEAVE_TYPES[3]!)).toMatchObject({ code: 'LOP', quota: null, carryForward: '—' })
  })
})

describe('a staff member’s own leave and claims', () => {
  it('the load fills the cache: balances in days, requests newest first, the types and the holiday list', async () => {
    signInServer()
    const { api, calls } = stub({ '/leave/me': myLeave({ requests: [request(), request({ id: U(701), from: '2026-08-21', to: '2026-08-21', halfDays: 2, status: 'approved', appliedOn: '2026-08-17' })] }) })
    expect(await loadMyLeave(api)).toBe(true)
    expect(calls).toEqual([{ method: 'GET', path: '/v1/hr/leave/me', query: undefined }])
    expect(getLeaveBalance('stf-priya')).toEqual([
      { type: 'CL', name: 'Casual leave', left: 8, total: 12, known: true },
      { type: 'SL', name: 'Sick leave', left: 10, total: 10, known: true },
      { type: 'EL', name: 'Earned leave', left: 11, total: 15, known: true },
    ])
    // Leave without pay has no balance, but is offered when applying.
    expect(getLeaveTypeOptions('stf-priya').map((o) => [o.type, o.left])).toEqual([
      ['CL', 8],
      ['SL', 10],
      ['EL', 11],
      ['LOP', null],
    ])
    expect(getStaffLeaveRequests('stf-priya').map((r) => [r.id, r.status, r.days])).toEqual([
      [U(700), 'pending', 2],
      [U(701), 'approved', 1],
    ])
    expect(useHrCache.getState().myStaffId).toBe('stf-priya')
    expect(useHrCache.getState().ids.staff['stf-priya']).toBe(PRIYA.id)
    expect(findHoliday('2026-09-14')?.name).toBe('Ganesh Chaturthi')
    expect(getLeavePolicies().map((p) => p.code)).toEqual(['CL', 'SL', 'EL', 'LOP'])
  })

  it('someone without a staff record (403) loads as empty, not as an error', async () => {
    signInServer()
    const refuse = async () => {
      const { ApiError } = await import('@/lib/api')
      throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
    }
    const api = createHrApi({ get: refuse } as unknown as ApiClient)
    expect(await loadMyLeave(api)).toBe(false)
    expect(await loadMyClaims(api)).toBe(false)
    expect(await loadLeaveBalances(api)).toBe(false)
    expect(await loadLeaveRequests(api)).toBe(0)
    expect(await loadClaims(api)).toBe(0)
    expect(await loadAway('2026-09-07', '2026-09-20', api)).toBe(0)
    expect(getStaffLeaveRequests('stf-priya')).toEqual([])
  })

  it('claims load with their amounts and the upcoming approved leave is found for Teacher Today', async () => {
    signInServer()
    const mine: ApiMyClaims = { staff: PRIYA, today: '2026-09-10', items: [claim(), claim({ id: U(801), number: 'CLM-0031', status: 'paid', submittedOn: '2026-08-23', amountPaise: 64_000 })] }
    const { api } = stub({ '/claims/me': mine, '/leave/me': myLeave({ requests: [request({ status: 'approved', from: '2026-09-18', to: '2026-09-18', halfDays: 2 })] }) })
    await loadMyClaims(api)
    await loadMyLeave(api)
    expect(getClaims('stf-priya').map((c) => [c.id, c.status, c.amount])).toEqual([
      ['CLM-0037', 'submitted', 640.5],
      ['CLM-0031', 'paid', 640],
    ])
    expect(getUpcomingApprovedLeave('stf-priya').map((l) => l.from)).toEqual(['2026-09-18'])
  })
})

describe('an API session never reads the mock’s leave, claims or holiday list', () => {
  it('nothing loaded shows nothing, in the demo school too; a dev-switcher session reads the mock and ignores the cache', async () => {
    // The mock: Priya's seeded requests and claims, HR's twelve holidays, two requests waiting.
    expect(getStaffLeaveRequests('stf-priya').length).toBeGreaterThan(0)
    expect(getClaims('stf-priya').length).toBeGreaterThan(0)
    expect(getHolidays()).toHaveLength(12)
    expect(getPendingStaffLeave()).toHaveLength(2)
    expect(getLeavePolicies()).toHaveLength(6)
    expect(getNotifications('principal').some((n) => n.kind === 'approval')).toBe(true)

    for (const school of ['aarambh', 'pilot-one']) {
      signInServer(school, 'principal')
      expect(getStaffLeaveRequests('stf-priya'), school).toEqual([])
      expect(getClaims('stf-priya'), school).toEqual([])
      expect(getAllClaims(), school).toEqual([])
      expect(getAllLeaveRequests(), school).toEqual([])
      expect(getPendingStaffLeave(), school).toEqual([])
      expect(getHolidays(), school).toEqual([])
      expect(findHoliday('2026-09-14'), school).toBeUndefined()
      expect(getStaffLeaveForCover(), school).toEqual([])
      expect(getStaffOnLeave('2026-09-18'), school).toEqual([])
      expect(getLeavePolicies(), school).toEqual([])
      expect(getLeaveBalance('stf-priya').map((b) => [b.left, b.total]), school).toEqual([[0, 0], [0, 0], [0, 0]])
      expect(getPrincipalQueue().filter((i) => i.kind === 'leave' || i.kind === 'claim'), school).toEqual([])
      // The bell's leave approvals come from the server's own items, never the mock's.
      expect(getNotifications('principal').some((n) => n.kind === 'approval'), school).toBe(false)
    }

    // A dev-switcher session ignores what the cache holds.
    signInServer()
    await loadMyLeave(stub({ '/leave/me': myLeave() }).api)
    useSession.setState({ source: 'mock', serverRole: null, school: null })
    expect(getStaffLeaveRequests('stf-priya').some((r) => r.id === U(700))).toBe(false)
    expect(getStaffLeaveRequests('stf-priya').length).toBeGreaterThan(0)
  })
})

describe('HR’s lists (the console and the principal)', () => {
  const balances: ApiLeaveBalances = {
    ...CONTEXT,
    staff: [PRIYA, RAVI],
    balances: [balance(PRIYA.id, 'CL', 24, 16, 4), balance(PRIYA.id, 'SL', 20, 20), balance(PRIYA.id, 'EL', 30, 22), balance(RAVI.id, 'CL', 24, 21)],
  }

  it('balances, the queue, who is on leave and claims come from the cache', async () => {
    signInServer('aarambh', 'principal')
    const page = <T>(items: T[]) => ({ items, total: items.length, page: 1, limit: 500 })
    const { api, calls } = stub({
      '/leave/balances': balances,
      '/leave/requests': page([request(), request({ id: U(702), staff: RAVI, typeCode: 'SL', from: '2026-09-11', to: '2026-09-11', halfDays: 2, status: 'approved', decidedOn: '2026-09-10' })]),
      '/hr/claims': page([claim(), claim({ id: U(802), number: 'CLM-0030', staff: RAVI, status: 'paid', payout: 'separate', paidOn: '2026-09-01' })]),
    })
    await loadLeaveBalances(api)
    expect(await loadLeaveRequests(api)).toBe(2)
    expect(await loadClaims(api)).toBe(2)
    expect(calls.find((c) => c.path === '/v1/hr/leave/requests')?.query).toEqual({ page: 1, limit: 500 })

    const rows = getStaffLeaveBalances()
    expect(rows.map((r) => [r.staff.id, r.staff.name, r.pendingDays])).toEqual([
      ['stf-priya', 'Priya Sharma', 2],
      ['stf-ravi', 'Ravi Kumar', 0],
    ])
    // Ravi has only casual leave on the server: the other columns read zero, never undefined.
    expect(rows[1]!.balance.map((b) => [b.type, b.left, b.total])).toEqual([
      ['CL', 10.5, 12],
      ['SL', 0, 0],
      ['EL', 0, 0],
    ])
    expect(getPendingStaffLeave().map((l) => l.id)).toEqual([U(700)])
    expect(getStaffOnLeave('2026-09-11').map((l) => l.staffId)).toEqual(['stf-ravi'])
    expect(getStaffOnLeave('2026-09-15').map((l) => l.staffId)).toEqual(['stf-priya'])
    expect(getAllClaims().map((c) => c.id)).toEqual(['CLM-0037', 'CLM-0030'])
    const queue = getPrincipalQueue().filter((i) => i.kind === 'leave' || i.kind === 'claim')
    expect(queue.map((i) => i.id)).toEqual([`leave-${U(700)}`, 'claim-CLM-0037'])
    // A request's days are the server's count, wherever they are shown.
    expect(leaveDaysOf(getPendingStaffLeave()[0]!)).toBe(2)
    expect(leaveDaysOf(getPendingStaffLeave()[0]!)).toBe(2)
  })

  it('a real school lists its own staff by the API’s ids, with nothing from the demo', async () => {
    signInServer('pilot-one', 'admin')
    await loadLeaveBalances(stub({ '/leave/balances': balances }).api)
    expect(getStaffLeaveBalances().map((r) => [r.staff.id, r.staff.name, r.staff.designation])).toEqual([
      [PRIYA.id, 'Priya Sharma', 'TGT Maths'],
      [RAVI.id, 'Ravi Kumar', 'TGT Science'],
    ])
  })

  it('who is away feeds the Substitutions tab: whole days only, the type’s name as the note, never the reason', async () => {
    signInServer('aarambh', 'admin')
    const { api, calls } = stub({
      '/leave/balances': balances,
      '/leave/away': {
        items: [
          { staff: PRIYA, requestId: U(700), typeCode: 'CL', date: '2026-09-18', halfDays: 2 },
          { staff: RAVI, requestId: U(702), typeCode: 'SL', date: '2026-09-18', halfDays: 1 },
        ],
      },
    })
    await loadLeaveBalances(api)
    expect(await loadAway('2026-09-07', '2026-11-08', api)).toBe(2)
    expect(calls.at(-1)).toMatchObject({ path: '/v1/hr/leave/away', query: { from: '2026-09-07', to: '2026-11-08' } })
    expect(getStaffLeaveForCover()).toEqual([
      { id: `${U(700)}:2026-09-18`, staffId: 'stf-priya', type: 'CL', from: '2026-09-18', to: '2026-09-18', reason: 'Casual leave', status: 'approved', appliedOn: '2026-09-18' },
    ])
  })

  it('the holiday list and the month’s working days come from the API', async () => {
    signInServer('aarambh', 'admin')
    await loadHolidays(stub({ '/hr/holidays': { year: YEAR, workingDays: [1, 2, 3, 4, 5], holidays: [GANESH, DUSSEHRA] } }).api)
    expect(getHolidays().map((h) => [h.name, h.kind])).toEqual([
      ['Ganesh Chaturthi', 'Festival'],
      ['Dussehra holidays', 'School'],
    ])
    expect(findHoliday('2026-10-21')?.name).toBe('Dussehra holidays')
    // September 2026 on a five-day week: 22 weekdays less Ganesh Chaturthi (Monday the 14th).
    expect(getWorkingDays('2026-09')).toBe(21)
  })
})

describe('counting a request’s days', () => {
  it('the preview skips the Sunday and the holiday: Saturday to Tuesday across Ganesh Chaturthi is two days', async () => {
    signInServer()
    await loadMyLeave(stub({ '/leave/me': myLeave() }).api)
    expect(previewLeaveDays({ from: '2026-09-12', to: '2026-09-15' })).toBe(2)
    expect(leaveDaysOf({ from: '2026-09-12', to: '2026-09-15' })).toBe(2)
    expect(leaveDaysOf({ from: '2026-09-12', to: '2026-09-12', halfDay: true })).toBe(0.5)
    // A half day on the holiday, or a range of days off only, takes nothing.
    expect(leaveDaysOf({ from: '2026-09-14', to: '2026-09-14', halfDay: true })).toBe(0)
    expect(leaveDaysOf({ from: '2026-09-13', to: '2026-09-14' })).toBe(0)
  })

  it('a mock session counts the same way: Sundays and the mock’s holidays left out', () => {
    expect(leaveDaysOf({ from: '2026-09-12', to: '2026-09-15' })).toBe(2)
    expect(leaveDaysOf({ from: '2026-09-12', to: '2026-09-15' })).toBe(2)
    expect(leaveDaysOf({ from: '2026-09-12', to: '2026-09-12', halfDay: true })).toBe(0.5)
  })
})

describe('actions', () => {
  it('applying sends the type code, the dates and the key, and the request reaches the cache', async () => {
    signInServer()
    const { api, calls } = stub({ '/leave/requests': (body: unknown) => request({ ...(body as object), id: U(710) }) })
    const { client, invalidated } = recordingClient()
    const created = await apiActions(api, client).addLeaveRequest({ staffId: 'stf-priya', type: 'CL', from: '2026-09-12', to: '2026-09-15', reason: 'Family function', key: 'k-1' })
    expect(calls).toEqual([
      { method: 'POST', path: '/v1/hr/leave/requests', body: { typeCode: 'CL', from: '2026-09-12', to: '2026-09-15', reason: 'Family function' }, key: 'k-1' },
    ])
    expect(created).toMatchObject({ id: U(710), staffId: 'stf-priya', status: 'pending', days: 2 })
    expect(getStaffLeaveRequests('stf-priya').map((r) => r.id)).toEqual([U(710)])
    expect(invalidated).toEqual([hrKeys.all])
  })

  it('a half day is one day; deciding and cancelling call the request by its API id', async () => {
    signInServer('aarambh', 'principal')
    const { api, calls } = stub({
      '/leave/requests': request({ halfDay: true, halfDays: 1, to: '2026-09-12' }),
      '/decision': request({ status: 'approved', decidedOn: '2026-09-10', decidedBy: { staffId: null, name: 'Meera Nair' } }),
      '/cancel': request({ status: 'cancelled' }),
    })
    const actions = apiActions(api, recordingClient().client)
    await actions.addLeaveRequest({ staffId: 'stf-priya', type: 'CL', from: '2026-09-12', to: '2026-09-19', halfDay: true, reason: 'Bank work' })
    expect(calls[0]!.body).toEqual({ typeCode: 'CL', from: '2026-09-12', to: '2026-09-12', halfDay: true, reason: 'Bank work' })
    await actions.decideLeave(U(700), 'approved', ' Arrange a substitute ', 'stf-meera', 'k-2')
    expect(calls[1]).toEqual({ method: 'POST', path: `/v1/hr/leave/requests/${U(700)}/decision`, body: { decision: 'approved', note: 'Arrange a substitute' }, key: 'k-2' })
    expect(getStaffLeaveRequests('stf-priya')[0]).toMatchObject({ status: 'approved', decidedByName: 'Meera Nair' })
    await actions.setLeaveStatus(U(700), 'rejected')
    expect(calls[2]!.body).toEqual({ decision: 'rejected', note: null })
    await actions.cancelLeaveRequest(U(700), 'k-3')
    expect(calls[3]).toEqual({ method: 'POST', path: `/v1/hr/leave/requests/${U(700)}/cancel`, body: {}, key: 'k-3' })
    expect(getStaffLeaveRequests('stf-priya')[0]!.status).toBe('cancelled')
    // An id the cache doesn't know (a mock id) never reaches the API.
    await expect(actions.setLeaveStatus('lv-1', 'approved')).rejects.toThrow(/isn't on School OS/)
    expect(calls).toHaveLength(4)
  })

  it('a claim with a bill: the ticket, the PUT to its link, then the claim naming the upload, in paise', async () => {
    signInServer()
    const file = new File([new Uint8Array(2048)], 'auto fare.jpg', { type: 'image/jpeg' })
    const ticket = { uploadId: U(990), method: 'PUT' as const, url: 'https://files.example/put', headers: { 'content-type': 'image/jpeg' }, expiresAt: '2026-09-10T05:00:00.000Z' }
    const { api, calls } = stub({ '/claims/receipt-uploads': ticket, '/hr/claims': claim() })
    const puts: { url: string; file: Blob }[] = []
    const { client, invalidated } = recordingClient()
    const actions = apiActions(api, client, async (t, f) => void puts.push({ url: t.url, file: f }))
    const created = await actions.submitClaim({ staffId: 'stf-priya', type: 'Travel', amount: 640.5, date: '2026-09-08', description: 'Auto fare to the olympiad', receiptName: file.name, file, key: 'k-9' })
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /v1/hr/claims/receipt-uploads', 'POST /v1/hr/claims'])
    expect(calls[0]!.body).toEqual({ fileName: 'auto fare.jpg', contentType: 'image/jpeg', sizeBytes: 2048 })
    expect(puts).toEqual([{ url: ticket.url, file }])
    expect(calls[1]).toMatchObject({
      key: 'k-9',
      body: {
        type: 'travel',
        amountPaise: 64_050,
        expenseDate: '2026-09-08',
        description: 'Auto fare to the olympiad',
        receipt: { uploadId: U(990), fileName: 'auto fare.jpg', contentType: 'image/jpeg', sizeBytes: 2048 },
      },
    })
    expect(created).toMatchObject({ id: 'CLM-0037', amount: 640.5 })
    expect(getClaims('stf-priya').map((c) => c.id)).toEqual(['CLM-0037'])
    expect(invalidated).toEqual([hrKeys.all])
  })

  it('a bill that is the wrong type or too big never leaves the browser', async () => {
    signInServer()
    expect(claimFileProblem({ name: 'bill.pdf', type: '', size: 10 })).toBeNull()
    expect(claimFileProblem({ name: 'bill.docx', type: 'application/msword', size: 10 })).toBe('type')
    expect(claimFileProblem({ name: 'bill.png', type: 'image/png', size: 10 * 1024 * 1024 + 1 })).toBe('size')
    expect(claimFileProblem({ name: 'bill.png', type: 'image/png', size: 0 })).toBe('size')
    const { api, calls } = stub({})
    const file = new File(['x'], 'notes.txt', { type: 'text/plain' })
    await expect(apiActions(api, recordingClient().client).submitClaim({ staffId: 'stf-priya', type: 'Other', amount: 10, date: '2026-09-08', description: 'x', file })).rejects.toThrow(/PDF, JPEG or PNG/)
    expect(calls).toEqual([])
  })

  it('deciding and paying a claim, and its receipt link, use the claim’s API id', async () => {
    signInServer('aarambh', 'admin')
    const page = { items: [claim()], total: 1, page: 1, limit: 500 }
    const { api, calls } = stub({
      '/hr/claims': page,
      '/decision': claim({ status: 'approved' }),
      '/payout': (body: unknown) =>
        (body as { method: string }).method === 'payroll' ? claim({ status: 'approved', payout: 'payroll', payrollMonth: '2026-09' }) : claim({ status: 'paid', payout: 'separate', paidOn: '2026-09-10' }),
      '/receipt': { url: 'https://files.example/get', expiresAt: '2026-09-10T05:00:00.000Z' },
    })
    await loadClaims(api)
    const actions = apiActions(api, recordingClient().client)
    await actions.decideClaim('CLM-0037', 'approved', { key: 'k-4' })
    expect(calls.at(-1)).toEqual({ method: 'POST', path: `/v1/hr/claims/${U(800)}/decision`, body: { decision: 'approved', note: null }, key: 'k-4' })
    await actions.payClaimInPayroll('CLM-0037', '2026-09')
    expect(calls.at(-1)).toMatchObject({ path: `/v1/hr/claims/${U(800)}/payout`, body: { method: 'payroll', payrollMonth: '2026-09' } })
    expect(getAllClaims()[0]).toMatchObject({ status: 'approved', payout: 'payroll', payrollMonth: '2026-09' })
    await actions.payClaimSeparately('CLM-0037')
    expect(calls.at(-1)).toMatchObject({ body: { method: 'separate' } })
    expect(getAllClaims()[0]).toMatchObject({ status: 'paid', payout: 'separate', paidOn: '2026-09-10' })
    expect(await actions.claimReceiptLink('CLM-0037')).toBe('https://files.example/get')
    expect(calls.at(-1)).toMatchObject({ method: 'GET', path: `/v1/hr/claims/${U(800)}/receipt` })
  })

  it('holiday writes go to the API, update the list, and refresh the calendar everyone reads', async () => {
    signInServer('aarambh', 'admin')
    const added: ApiHoliday = { id: U(905), date: '2026-09-21', endDate: null, name: 'Rain holiday', kind: 'school' }
    const { api, calls } = stub({
      '/hr/holidays': { holiday: added, recounted: 2 },
      [`/hr/holidays/${U(905)}`]: { holiday: { ...added, name: 'Heavy rain' }, recounted: 0 },
    })
    await loadHolidays(stub({ '/hr/holidays': { year: YEAR, workingDays: [1, 2, 3, 4, 5, 6], holidays: [GANESH] } }).api)
    const { client, invalidated } = recordingClient()
    const actions = apiActions(api, client)
    const saved = await actions.saveHoliday({ date: '2026-09-21', name: 'Rain holiday', kind: 'School', key: 'k-5' })
    expect(calls[0]).toEqual({ method: 'POST', path: '/v1/hr/holidays', body: { date: '2026-09-21', endDate: null, name: 'Rain holiday', kind: 'school' }, key: 'k-5' })
    expect(saved).toMatchObject({ recounted: 2, holiday: { id: U(905), kind: 'School' } })
    expect(getHolidays().map((h) => h.name)).toEqual(['Ganesh Chaturthi', 'Rain holiday'])
    expect(invalidated).toEqual([hrKeys.all, ['comms', 'calendar']])
    await actions.saveHoliday({ id: U(905), date: '2026-09-21', name: 'Heavy rain', kind: 'School' })
    expect(calls[1]).toMatchObject({ method: 'PUT', path: `/v1/hr/holidays/${U(905)}` })
    expect(findHoliday('2026-09-21')?.name).toBe('Heavy rain')
    expect(await actions.removeHoliday(U(905))).toEqual({ recounted: 0, overdrawn: 0 })
    expect(calls[2]).toMatchObject({ method: 'DELETE', path: `/v1/hr/holidays/${U(905)}` })
    expect(getHolidays().map((h) => h.name)).toEqual(['Ganesh Chaturthi'])
  })

  it('a mock session runs the store actions, including the new cancel', async () => {
    const actions = hrActions('mock')
    const created = await actions.addLeaveRequest({ staffId: 'stf-priya', type: 'SL', from: '2026-09-16', to: '2026-09-16', reason: 'Fever' })
    expect(getStaffLeaveRequests('stf-priya')[0]).toMatchObject({ id: created.id, status: 'pending' })
    await actions.cancelLeaveRequest(created.id)
    expect(getStaffLeaveRequests('stf-priya').find((r) => r.id === created.id)?.status).toBe('cancelled')
    // A cancelled request no longer shows on the who's-away calendar.
    expect(getStaffOnLeave('2026-09-16').some((l) => l.id === created.id)).toBe(false)
    const claimed = await actions.submitClaim({ staffId: 'stf-priya', type: 'Travel', amount: 120, date: '2026-09-09', description: 'Auto' })
    await actions.decideClaim(claimed.id, 'rejected', { note: 'No receipt' })
    expect(getClaims('stf-priya').find((c) => c.id === claimed.id)).toMatchObject({ status: 'rejected', note: 'No receipt' })
    expect(await actions.claimReceiptLink(claimed.id)).toBeNull()
  })
})

describe('the session boundary', () => {
  it('the HR cache clears when the person changes, and a write that answers afterwards is dropped', async () => {
    clearCachesOnSessionChange()
    signInServer()
    await loadMyLeave(stub({ '/leave/me': myLeave() }).api)
    expect(Object.keys(useHrCache.getState().requests)).toHaveLength(1)

    let release: (r: ApiStaffLeaveRequest) => void = () => undefined
    const slow = createHrApi({ post: () => new Promise<ApiStaffLeaveRequest>((resolve) => (release = resolve)) } as unknown as ApiClient)
    const pending = apiActions(slow, recordingClient().client).addLeaveRequest({ staffId: 'stf-priya', type: 'CL', from: '2026-09-22', to: '2026-09-22', reason: 'x' })

    useSession.setState({ currentUser: { id: 'stf-ravi', name: 'Ravi Kumar', title: '', kind: 'staff' } })
    expect(useHrCache.getState().requests).toEqual({})
    expect(useHrCache.getState().holidays).toBeNull()
    release(request({ id: U(720) }))
    await pending
    expect(useHrCache.getState().requests).toEqual({})
  })
})

describe('what is not known is never shown as a number', () => {
  it('a balance is unknown until its load answers: no zero, no mock number, a dash in the lists', async () => {
    signInServer('aarambh', 'principal')
    // Nothing loaded: the demo's Priya has CL 8 in the mock, and none of it shows.
    expect(hrBalancesKnown('stf-priya')).toBe(false)
    expect(getLeaveBalance('stf-priya').map((b) => b.known)).toEqual([false, false, false])
    expect(leaveBalanceSummary('stf-priya')).toBe('—')
    // No balance to quote, so no type with a balance is offered either.
    expect(getLeaveTypeOptions('stf-priya')).toEqual([])
    // A refused load (a role that may not read HR) leaves it unknown.
    const denied = stub({ '/leave/balances': () => {
      throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
    } })
    expect(await loadLeaveBalances(denied.api)).toBe(false)
    expect(leaveBalanceSummary('stf-priya')).toBe('—')
    // The school's load answers: everyone it lists is known, someone it doesn't list still isn't.
    const all: ApiLeaveBalances = { ...CONTEXT, staff: [PRIYA, RAVI], balances: [balance(PRIYA.id, 'CL', 24, 16), balance(PRIYA.id, 'SL', 20, 20), balance(PRIYA.id, 'EL', 30, 22)] }
    expect(await loadLeaveBalances(stub({ '/leave/balances': all }).api)).toBe(true)
    expect(leaveBalanceSummary('stf-priya')).toBe('CL 8 · SL 10 · EL 11')
    // Listed with no balance rows: a real zero.
    expect(leaveBalanceSummary('stf-ravi')).toBe('CL 0 · SL 0 · EL 0')
    expect(leaveBalanceSummary('stf-meera')).toBe('—')
  })

  it('staff merged from the people API carry no leave balance of the mock’s (or of anyone’s)', () => {
    signInServer('aarambh', 'admin')
    usePeopleCache.getState().ingestStaff(
      {
        staff: [
          { id: 'stf-priya', employeeId: 'APS-T-001', name: 'Priya Sharma', type: 'teaching', department: 'Mathematics', designation: 'TGT Maths', joiningDate: '2019-06-03', classTeacherOf: [] },
          { id: U(77), employeeId: 'APS-T-099', name: 'New Teacher', type: 'teaching', department: 'Science', designation: 'TGT', joiningDate: '2026-09-01', classTeacherOf: [] },
        ] as never,
        profiles: [],
        ids: [],
      },
      { all: true },
    )
    // The mock's Priya has CL 8, SL 10, EL 11 and a new joiner had 7 / 6 / 0: neither reaches an API session.
    expect(cachedStaff('stf-priya')?.leaveBalance).toEqual({ CL: 0, SL: 0, EL: 0 })
    expect(cachedStaff(U(77))?.leaveBalance).toEqual({ CL: 0, SL: 0, EL: 0 })
    expect(leaveBalanceSummary('stf-priya')).toBe('—')
    expect(leaveBalanceSummary(U(77))).toBe('—')
  })

  it('a school without an academic year loads an empty holiday list, not an error', async () => {
    signInServer('newschool', 'admin')
    const { api } = stub({ '/hr/holidays': () => {
      throw new ApiError({ code: 'conflict', status: 409, message: 'Set up the academic year first.' })
    } })
    expect(await loadHolidays(api)).toBe(0)
    expect(getHolidays()).toEqual([])
    expect(cachedHrYear()).toBeNull()
    // Anything else still fails the load.
    const broken = stub({ '/hr/holidays': () => {
      throw new ApiError({ code: 'internal_error', status: 500, message: 'x' })
    } })
    await expect(loadHolidays(broken.api)).rejects.toThrow()
  })
})

describe('a refused write refreshes the queues', () => {
  it('a decision someone else already made: the HR queries are read again before the error is shown', async () => {
    signInServer('aarambh', 'principal')
    await loadLeaveRequests(stub({ '/leave/requests': { items: [request()], total: 1, page: 1, limit: 500 } }).api)
    await loadClaims(stub({ '/hr/claims': { items: [claim({ status: 'approved' })], total: 1, page: 1, limit: 500 } }).api)
    const refuse = () => {
      throw new ApiError({ code: 'conflict', status: 409, message: 'This request was already decided.', details: { reason: 'already_decided' } })
    }
    const { api } = stub({ '/decision': refuse, '/cancel': refuse, '/payout': refuse })
    const { client, invalidated } = recordingClient()
    const actions = apiActions(api, client)
    await expect(actions.setLeaveStatus(U(700), 'approved')).rejects.toThrow(/already decided/)
    expect(invalidated).toEqual([hrKeys.all])
    await expect(actions.cancelLeaveRequest(U(700))).rejects.toThrow()
    await expect(actions.setClaimStatus('CLM-0037', 'approved')).rejects.toThrow()
    await expect(actions.payClaimSeparately('CLM-0037')).rejects.toThrow()
    await expect(actions.payClaimInPayroll('CLM-0037', '2026-09')).rejects.toThrow()
    expect(invalidated).toEqual([hrKeys.all, hrKeys.all, hrKeys.all, hrKeys.all, hrKeys.all])
    // The cache keeps what it had: nothing is shown as decided.
    expect(getStaffLeaveRequests('stf-priya')[0]!.status).toBe('pending')
  })

  it('the bell’s leave and claim items are what refreshes the HR queues', () => {
    const entries = [
      { id: 'a', titleKey: 'notice.leave' },
      { id: 'b', titleKey: 'notice.circular' },
      { id: 'c', titleKey: 'notice.claimApproved' },
      { id: 'd', titleKey: 'notice.leaveCancelled' },
    ]
    expect(hrNoticeIds(entries)).toBe('a,c,d')
    expect(hrNoticeIds([{ id: 'b', titleKey: 'notice.circular' }])).toBe('')
  })
})
