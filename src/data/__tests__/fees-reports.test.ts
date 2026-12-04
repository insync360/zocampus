// Defaulters, the fee tiles and Fees → Reports in the app's data layer (Prompt 20): in an API session the fee selectors
// (getSchoolFeeStats, getFeeCollection, getCollectionSeries, getFeeDefaulters, getCollectionBy…, getOutstandingByClass,
// getCheques) read the fees cache: the server's figures, in rupees, under the app's student ids. The demo school falls
// back to the mock until each loads; any other school never sees the demo's. The reminder actions send the API's ids
// with an Idempotency-Key; a load the role may not make (403) reads as nothing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type {
  ApiChequeReport,
  ApiCollectionReport,
  ApiDefaultersPage,
  ApiFeeSummary,
  ApiOutstandingReport,
  ApiReminderRun,
} from '@shared/fee-reports'
import type { ApiReceipt } from '@shared/fee-counter'
import { ApiError, type ApiClient, type RequestOptions } from '@/lib/api'
import {
  getCheques,
  getCollectionByClass,
  getCollectionByHead,
  getCollectionByMode,
  getCollectionSeries,
  getFeeCollection,
  getFeeFiguresState,
  getFeeDefaulters,
  getOutstandingByClass,
  getSchoolFeeStats,
} from '@/mock'
import { useDataStore } from '@/store/data'
import { useFeesCache } from '@/store/feesCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { queryClient } from '@/data/queryClient'
import { createFeesApi } from '@/data/fees/api'
import { apiActions } from '@/data/fees/counter-actions'
import { feesKeys } from '@/data/fees/loaders'
import { loadCheques, loadCollections, loadDefaulters, loadFeeSummary, loadOutstanding, reminderActions, reportKeys } from '@/data/fees/reports'
import { chequesTruncated, defaultersDay, defaultersRefused, feeSummaryDay, outstandingRefused } from '@/data/fees/reports-read'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const RAHUL_API = U(500)
const ageing = { '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 }

function stubClient(routes: Record<string, (body?: unknown, options?: RequestOptions) => unknown>) {
  const calls: { method: string; path: string; body?: unknown; options?: RequestOptions }[] = []
  const handle = (method: string) => async (path: string, a?: unknown, b?: unknown) => {
    const body = method === 'GET' ? undefined : a
    const options = (method === 'GET' ? a : b) as RequestOptions | undefined
    calls.push({ method, path, body, options })
    const route = routes[`${method} ${path}`]
    if (!route) throw new ApiError({ code: 'not_found', status: 404, message: `no stub for ${method} ${path}` })
    return route(body, options)
  }
  const client = { get: handle('GET'), post: handle('POST'), put: handle('PUT'), patch: handle('PATCH'), delete: handle('DELETE') } as unknown as ApiClient
  return { client, calls }
}

function signInServer(role: MeResponse['activeRole'], subdomain = 'aarambh') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: subdomain === 'aarambh' ? 'Aarambh Public School' : 'Real School', subdomain },
    currentRole: 'accountant',
    currentUser: { id: U(9), name: 'Someone', title: '', kind: 'staff' },
    permissions: null,
  })
  usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API }, appId: { [RAHUL_API]: 'stu-rahul' } })
}

const summary = (): ApiFeeSummary => ({
  today: '2026-10-10',
  yearLabel: '2026-27',
  collectedTodayPaise: 2_000_000,
  receiptsToday: 1,
  collectedThisMonthPaise: 7_600_050,
  collectedThisYearPaise: 9_000_000,
  outstandingPaise: 4_500_000,
  outstandingStudents: 2,
  duePaise: 5_000_000,
  dueStudents: 3,
  collectionRate: 0.7,
  daily: Array.from({ length: 60 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 7, 12 + i)).toISOString().slice(0, 10),
    amountPaise: i === 59 ? 2_000_000 : i === 20 ? 1_000_000 : 0,
    count: i === 59 || i === 20 ? 1 : 0,
  })),
  monthly: [
    { month: '2026-09', amountPaise: 1_400_000, count: 2 },
    { month: '2026-10', amountPaise: 7_600_050, count: 5 },
  ],
})

const defaulters = (): ApiDefaultersPage => ({
  today: '2026-10-10',
  items: [
    {
      student: { id: RAHUL_API, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', sectionLabel: '10-A', rollNo: 12 },
      sectionId: U(40),
      guardianName: 'Suresh Sharma',
      guardianPhone: '+919845022187',
      duePaise: 2_000_000,
      overduePaise: 2_000_000,
      since: '2026-09-15',
      daysOverdue: 25,
      bucket: '1-30',
      ageing: { ...ageing, '1-30': 2_000_000 },
      lastReminder: { sentOn: '2026-10-10', channel: 'app' },
      reachable: true,
    },
  ],
  nextCursor: '1',
  totals: { students: 2, overduePaise: 4_500_000, duePaise: 4_500_000, ageing: { ...ageing, '1-30': 4_500_000 } },
})

const secondPage = (): ApiDefaultersPage => ({
  ...defaulters(),
  items: [
    {
      // A student this role's people list doesn't hold.
      student: { id: U(501), name: 'Dev Nair Rao', admissionNo: 'APS-2019-0007', sectionLabel: '2-A', rollNo: 4 },
      sectionId: U(41),
      guardianName: 'Father Nair',
      duePaise: 2_500_000,
      overduePaise: 2_500_000,
      since: '2026-06-10',
      daysOverdue: 122,
      bucket: '90+',
      ageing: { ...ageing, '90+': 2_500_000 },
      lastReminder: null,
      // Nobody in this family can be told: no app, no paid channel.
      reachable: false,
    },
  ],
  nextCursor: null,
})

const collections = (): ApiCollectionReport => ({
  from: '2026-04-01',
  to: '2026-10-10',
  count: 3,
  totalPaise: 7_600_000,
  days: [],
  byMode: [
    { key: 'cash', count: 2, amountPaise: 1_500_000 },
    { key: 'upi', count: 1, amountPaise: 6_100_000 },
  ],
  byClass: [{ key: '10', count: 3, amountPaise: 7_600_000 }],
  bySection: [{ key: '10-A', count: 3, amountPaise: 7_600_000 }],
  byHead: [
    { key: 'Tuition', count: 3, amountPaise: 6_000_000 },
    { key: 'Late fees', count: 1, amountPaise: 1_600_000 },
  ],
  cancelledCount: 0,
  cancelledPaise: 0,
  refundedPaise: 0,
})

const outstanding = (): ApiOutstandingReport => ({
  today: '2026-10-10',
  rows: [
    {
      sectionId: U(40),
      sectionLabel: '10-A',
      className: '10',
      students: 40,
      dueStudents: 3,
      overdueStudents: 2,
      duePaise: 5_000_000,
      overduePaise: 4_500_000,
      creditPaise: 100_000,
      ageing: { ...ageing, '1-30': 4_500_000 },
    },
  ],
  totals: { students: 40, dueStudents: 3, overdueStudents: 2, duePaise: 5_000_000, overduePaise: 4_500_000, creditPaise: 100_000, ageing },
  unreadable: 0,
})

const cheques = (): ApiChequeReport => ({
  from: '2026-04-01',
  to: '2026-10-10',
  rows: [
    {
      id: U(700),
      receiptNo: 'AY26-0002',
      kind: 'cheque',
      number: '000123',
      bank: 'SBI',
      student: { id: RAHUL_API, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', sectionLabel: '10-A', rollNo: 12 },
      amountPaise: 3_000_000,
      receivedOn: '2026-10-09',
      status: 'in_clearing',
      closedOn: '2026-10-09',
      note: null,
    },
    {
      id: U(701),
      receiptNo: 'AY26-0003',
      kind: 'dd',
      number: '000999',
      bank: 'HDFC',
      student: { id: U(501), name: 'Dev Nair', admissionNo: 'APS-2019-0007', sectionLabel: '2-A', rollNo: 4 },
      amountPaise: 200_000,
      receivedOn: '2026-10-10',
      status: 'bounced',
      closedOn: null,
      note: 'Cheque bounced',
    },
  ],
  truncated: false,
})

const everything = () => ({
  'GET /v1/fees/summary': () => summary(),
  'GET /v1/fees/defaulters': (_b: unknown, options?: RequestOptions) => (options?.query?.cursor ? secondPage() : defaulters()),
  'GET /v1/fees/reports/collections': () => collections(),
  'GET /v1/fees/reports/outstanding': () => outstanding(),
  'GET /v1/fees/reports/cheques': () => cheques(),
})

beforeEach(() => {
  useFeesCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  usePeopleCache.getState().reset()
})

describe('the fee tiles and the collection series', () => {
  it('are the server’s figures in an API session, in rupees, on the server’s day', async () => {
    signInServer('accountant')
    await loadFeeSummary(createFeesApi(stubClient(everything()).client))
    expect(getSchoolFeeStats()).toEqual({
      collectedToday: 20_000,
      collectedThisMonth: 76_000.5,
      outstanding: 45_000,
      outstandingStudents: 2,
      collectionRate: 0.7,
    })
    expect(feeSummaryDay()).toBe('2026-10-10')
    expect(getFeeFiguresState()).toBe('ready')
    const thirty = getFeeCollection(30)
    expect(thirty.current).toHaveLength(30)
    expect(thirty.current[29]).toEqual({ date: '2026-10-10', amount: 20_000 })
    expect(thirty.total).toBe(20_000)
    expect(thirty.previousTotal).toBe(10_000)
    expect(getCollectionSeries('day')).toHaveLength(30)
    expect(getCollectionSeries('month')).toEqual([
      { key: '2026-09', amount: 14_000, toDate: undefined },
      { key: '2026-10', amount: 76_000.5, toDate: true },
    ])
  })

  it('the demo falls back to the mock until they load; a real school sees nothing of the demo’s', () => {
    signInServer('accountant')
    expect(getSchoolFeeStats().outstandingStudents).toBe(127)
    expect(getFeeCollection(30).current).toHaveLength(30)
    // The demo shows the mock's figures until the API answers; a real school shows "—" until then.
    expect(getFeeFiguresState()).toBe('ready')
    signInServer('accountant', 'real-school')
    expect(getFeeFiguresState()).toBe('loading')
    expect(getSchoolFeeStats()).toEqual({ collectedToday: 0, collectedThisMonth: 0, outstanding: 0, outstandingStudents: 0, collectionRate: 1 })
    expect(getFeeCollection(30)).toMatchObject({ current: [], total: 0, changePct: null })
    expect(getCollectionSeries('day')).toEqual([])
    expect(getFeeDefaulters()).toEqual([])
    expect(getCollectionByHead()).toEqual([])
    expect(getCollectionByMode()).toEqual([])
    expect(getCollectionByClass()).toEqual([])
    expect(getOutstandingByClass()).toEqual([])
    expect(getCheques()).toEqual([])
  })

  it('a role that may not read the figures (403) gets none, and its screen still loads', async () => {
    signInServer('admin')
    const refused = () => {
      throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
    }
    const api = createFeesApi(
      stubClient({ 'GET /v1/fees/summary': refused, 'GET /v1/fees/defaulters': refused, 'GET /v1/fees/reports/outstanding': refused }).client,
    )
    await loadFeeSummary(api)
    await loadDefaulters(api)
    await loadOutstanding(api)
    // Not the demo's 127 students, and not "nothing is owed" either: the screens are told it is hidden.
    expect(getFeeFiguresState()).toBe('hidden')
    expect(defaultersRefused()).toBe(true)
    expect(outstandingRefused()).toBe(true)
    // Not the demo's 127 students: nothing.
    expect(getSchoolFeeStats()).toEqual({ collectedToday: 0, collectedThisMonth: 0, outstanding: 0, outstandingStudents: 0, collectionRate: 1 })
    expect(getFeeDefaulters()).toEqual([])
    expect(getOutstandingByClass()).toEqual([])
    expect(feeSummaryDay()).toBeUndefined()
    // Any other failure is a failure.
    const broken = createFeesApi(stubClient({}).client)
    await expect(loadFeeSummary(broken)).rejects.toThrow(/no stub/)
  })

  it('a role without the fee-dues rule gets the collections, and its dues read as not shown', async () => {
    signInServer('admin')
    const { outstandingPaise: _o, outstandingStudents: _s, duePaise: _d, dueStudents: _n, collectionRate: _r, ...collectionsOnly } = summary()
    await loadFeeSummary(createFeesApi(stubClient({ 'GET /v1/fees/summary': () => collectionsOnly }).client))
    expect(getFeeFiguresState()).toBe('no-dues')
    expect(getSchoolFeeStats().collectedToday).toBe(20_000)
  })

  it('a session on the mock never reads the cache', async () => {
    signInServer('accountant')
    await loadFeeSummary(createFeesApi(stubClient(everything()).client))
    useSession.setState({ source: 'mock' })
    expect(getSchoolFeeStats().outstandingStudents).toBe(127)
  })
})

describe('the defaulters list', () => {
  it('is every page of the server’s list, under the app’s student ids, with the server’s day', async () => {
    signInServer('accountant')
    const { client, calls } = stubClient(everything())
    expect(await loadDefaulters(createFeesApi(client))).toBe(2)
    expect(calls.map((c) => c.options?.query?.cursor)).toEqual([undefined, '1'])
    expect(defaultersDay()).toBe('2026-10-10')
    const list = getFeeDefaulters()
    expect(list.map((d) => [d.student.id, d.classLabel, d.overdue, d.due, d.since, d.daysOverdue, d.apiSectionId])).toEqual([
      ['stu-rahul', '10-A', 20_000, 20_000, '2026-09-15', 25, U(40)],
      [U(501), '2-A', 25_000, 25_000, '2026-06-10', 122, U(41)],
    ])
    expect(list[0]!.guardian).toMatchObject({ name: 'Suresh Sharma', phone: '+919845022187' })
    expect(list[0]!.lastReminder).toEqual({ studentId: 'stu-rahul', sentOn: '2026-10-10', channel: 'app' })
    // A student the people list doesn't hold is named as the server names them; a hidden phone reads as none.
    expect(list[1]!.student).toMatchObject({ firstName: 'Dev', lastName: 'Nair Rao', admissionNo: 'APS-2019-0007' })
    expect(list[1]!.guardian).toMatchObject({ name: 'Father Nair', phone: '' })
    expect(list[1]!.lastReminder).toBeUndefined()
    // "Not reachable" is its own state: never a reminder that was sent.
    expect(list.map((d) => [d.reachable, Boolean(d.lastReminder)])).toEqual([
      [true, true],
      [false, false],
    ])
  })

  it('the demo falls back to the mock’s list until it loads', () => {
    signInServer('accountant')
    expect(getFeeDefaulters().length).toBeGreaterThan(5)
    expect(getFeeDefaulters()[0]!.classLabel).toBeUndefined()
  })
})

describe('Fees → Reports', () => {
  it('reads collections by head, mode and class, dues by class and the cheque register from the cache', async () => {
    signInServer('accountant')
    const api = createFeesApi(stubClient(everything()).client)
    await Promise.all([loadCollections(api), loadOutstanding(api), loadCheques(api)])
    expect(getCollectionByHead()).toEqual([
      { name: 'Tuition', amount: 60_000 },
      { name: 'Late fees', amount: 16_000 },
    ])
    expect(getCollectionByMode()).toEqual([
      { mode: 'cash', count: 2, amount: 15_000 },
      { mode: 'upi', count: 1, amount: 61_000 },
    ])
    expect(getCollectionByClass()).toEqual([{ sectionId: '10-A', label: '10-A', amount: 76_000, count: 3 }])
    expect(getOutstandingByClass()).toEqual([{ sectionId: U(40), label: '10-A', due: 50_000, overdue: 45_000, students: 3 }])
    expect(chequesTruncated()).toBe(false)
    expect(getCheques()).toEqual([
      {
        id: U(700),
        kind: 'cheque',
        number: '000123',
        bank: 'SBI',
        studentId: 'stu-rahul',
        studentName: 'Rahul Sharma',
        classLabel: '10-A',
        amount: 30_000,
        receivedOn: '2026-10-09',
        status: 'in_clearing',
        paymentId: U(700),
        depositedOn: '2026-10-09',
      },
      {
        id: U(701),
        kind: 'dd',
        number: '000999',
        bank: 'HDFC',
        studentId: U(501),
        studentName: 'Dev Nair',
        classLabel: '2-A',
        amount: 2_000,
        receivedOn: '2026-10-10',
        status: 'bounced',
        note: 'Cheque bounced',
      },
    ])
  })
})

describe('reminders', () => {
  it('estimate and send name the API’s ids; a send carries its Idempotency-Key and refreshes the list', async () => {
    // (the defaulters stub pages by cursor: both pages load)
    signInServer('accountant')
    const run: ApiReminderRun = {
      id: U(800),
      sentOn: '2026-10-10',
      accounts: 1,
      skipped: { nothing_due: 0, not_overdue: 0, already_today: 0, no_account: 0, not_reachable: 1 },
      inApp: 1,
      paidFamilies: 0,
      estimatedPaise: 0,
    }
    const { client, calls } = stubClient({
      ...everything(),
      'POST /v1/fees/reminders/estimate': () => ({ accounts: 1 }),
      'POST /v1/fees/reminders': () => run,
    })
    const api = createFeesApi(client)
    await queryClient.fetchQuery({ queryKey: reportKeys.defaulters, queryFn: () => loadDefaulters(api) })
    const actions = reminderActions(api, queryClient)
    // The list's own API ids go as they are (a student this role's people list doesn't hold is still reminded).
    expect(getFeeDefaulters().map((d) => d.apiStudentId)).toEqual([RAHUL_API, U(501)])
    await actions.estimateReminders([RAHUL_API], true)
    expect(calls.find((c) => c.path === '/v1/fees/reminders/estimate')?.body).toEqual({ studentIds: [RAHUL_API], paid: true })
    expect(await actions.sendReminders([RAHUL_API], false, U(77))).toEqual(run)
    expect(calls.find((c) => c.path === '/v1/fees/reminders')).toMatchObject({
      body: { studentIds: [RAHUL_API], paid: false },
      options: { idempotencyKey: U(77) },
    })
    expect(queryClient.getQueryState(reportKeys.defaulters)?.isInvalidated).toBe(true)
  })

  it('the principal’s channel goes as `channel` (never with `paid`); the channels are read from the API', async () => {
    signInServer('principal')
    const run = { id: U(91), sentOn: '2026-09-10', accounts: 1, skipped: {}, inApp: 1, paidFamilies: 0, estimatedPaise: 0 }
    const { client, calls } = stubClient({
      ...everything(),
      'POST /v1/fees/reminders/estimate': () => ({ accounts: 1 }),
      'POST /v1/fees/reminders': () => run,
      'GET /v1/fees/reminders/channels': () => ({ app: 'available', whatsapp: 'not_connected' }),
    })
    const api = createFeesApi(client)
    const actions = reminderActions(api, queryClient)
    await actions.estimateReminders([RAHUL_API], 'whatsapp')
    expect(calls.find((c) => c.path === '/v1/fees/reminders/estimate')?.body).toEqual({ studentIds: [RAHUL_API], channel: 'whatsapp' })
    await actions.sendReminders([RAHUL_API], 'app', U(78))
    expect(calls.find((c) => c.path === '/v1/fees/reminders')).toMatchObject({
      body: { studentIds: [RAHUL_API], channel: 'app' },
      options: { idempotencyKey: U(78) },
    })
    expect(calls.find((c) => c.path === '/v1/fees/reminders')?.body).not.toHaveProperty('paid')
    expect(await api.reminderChannels()).toEqual({ app: 'available', whatsapp: 'not_connected' })
  })

  it('a collection at the counter marks the fee figures stale, so the tiles and the list move', async () => {
    signInServer('accountant')
    const receipt: ApiReceipt = {
      id: U(900),
      receiptNo: 'AY26-0009',
      financialYear: '2026-27',
      issuedOn: '2026-10-10',
      issuedAt: '2026-10-10T05:00:00.000Z',
      student: { id: RAHUL_API, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', sectionLabel: '10-A', rollNo: 12, guardianName: 'Suresh Sharma' },
      amountPaise: 10_000,
      mode: 'cash',
      channel: 'counter',
      reference: null,
      bank: null,
      remarks: null,
      collectedByName: 'Shalini Kamath',
      payerName: null,
      head: 'Term 3 (part)',
      lines: [{ label: 'Term 3 (part)', amountPaise: 10_000 }],
      balanceAfterPaise: 1_990_000,
      refundedPaise: 0,
      refunds: [],
      status: 'issued',
      cancellation: null,
      instrumentStatus: null,
    }
    const api = createFeesApi(stubClient({ ...everything(), 'POST /v1/fees/counter/collect': () => receipt }).client)
    await queryClient.fetchQuery({ queryKey: reportKeys.summary, queryFn: () => loadFeeSummary(api) })
    await queryClient.fetchQuery({ queryKey: reportKeys.defaulters, queryFn: () => loadDefaulters(api) })
    expect(reportKeys.summary.slice(0, 2)).toEqual([...feesKeys.reports])
    await apiActions(api, queryClient).collectAtCounter({ studentId: 'stu-rahul', amount: 100, mode: 'cash', collectedBy: 'stf-shalini' })
    expect(queryClient.getQueryState(reportKeys.summary)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(reportKeys.defaulters)?.isInvalidated).toBe(true)
  })
})
