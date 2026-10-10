// The counter's data layer (Prompt 17): in an API session the fee selectors (getFeeAccount, getPayments,
// getCollections, getDayClosing, getDayClosings, getPaymentById) read the fees cache that the loaders fill, in rupees and
// the app's student ids; a dev-switcher session reads the mock store; a real school never sees the demo's fees; the
// actions send paise with the form's Idempotency-Key, put the API's answer in the cache and refresh the fee queries.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { ApiDayEnd, ApiReceipt } from '@shared/fee-counter'
import { dayTotals } from '@shared/fee-counter'
import type { ApiFeeAccount } from '@shared/fee-setup'
import { ApiError, type ApiClient, type RequestOptions } from '@/lib/api'
import { getCollections, getDayClosing, getFeeAccount, getPaymentById, getPayments } from '@/mock'
import { feeAccounts as mockAccounts } from '@/mock/data/students'
import { useDataStore } from '@/store/data'
import { useFeesCache } from '@/store/feesCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { queryClient } from '@/data/queryClient'
import { createFeesApi } from '@/data/fees/api'
import { loadDayEnd, loadFeeAccount, loadReceipt } from '@/data/fees/counter-loaders'
import { apiActions } from '@/data/fees/counter-actions'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const RAHUL_API = U(500)

function account(paidTerm3 = false): ApiFeeAccount {
  const term = (seq: number, name: string, dueDate: string, paid: boolean) => ({
    kind: 'instalment' as const,
    seq,
    name,
    dueDate,
    amountPaise: 2_000_000,
    paidPaise: paid ? 2_000_000 : 0,
    remainingPaise: paid ? 0 : 2_000_000,
    status: paid ? ('paid' as const) : ('overdue' as const),
    paidOn: paid ? '2026-10-03' : null,
    receiptNo: paid && seq === 3 ? 'AY26-0336' : null,
    paidBy: [],
  })
  return {
    id: U(600),
    studentId: RAHUL_API,
    year: { id: U(1), label: '2026-27' },
    className: '10',
    structureVersion: 1,
    heads: [{ name: 'Tuition', category: 'tuition', amountPaise: 6_000_000, frequency: 'termly' }],
    concessions: [],
    annualFeePaise: 6_000_000,
    openingBalancePaise: 0,
    paidPaise: paidTerm3 ? 6_000_000 : 4_000_000,
    advancePaise: 0,
    lateFeePaise: 0,
    refundedPaise: 0,
    balancePaise: paidTerm3 ? 0 : 2_000_000,
    instalments: [
      term(1, 'Term 1', '2026-06-10', true),
      term(2, 'Term 2', '2026-07-10', true),
      term(3, 'Term 3', '2026-09-15', paidTerm3),
    ],
    ledger: [],
    payments: [
      ...(paidTerm3
        ? [
            {
              id: U(700),
              kind: 'receipt' as const,
              receiptNo: 'AY26-0336',
              date: '2026-10-03',
              time: '11:05',
              amountPaise: 2_000_000,
              mode: 'cash' as const,
              head: 'Term 3',
              status: 'issued' as const,
              collectedByName: 'Shalini Kamath',
              reference: null,
              remarks: null,
              payerName: null,
              refundedPaise: 0,
            },
          ]
        : []),
      {
        id: U(701),
        kind: 'imported',
        receiptNo: null,
        date: '2026-07-10',
        time: null,
        amountPaise: 2_000_000,
        mode: 'netbanking',
        head: 'Term 2 · paid before School OS',
        status: 'issued',
        collectedByName: null,
        reference: null,
        remarks: null,
        payerName: null,
        refundedPaise: 0,
      },
    ],
    guardians: [],
    payers: [],
  }
}

const receipt = (over: Partial<ApiReceipt> = {}): ApiReceipt => ({
  id: U(700),
  receiptNo: 'AY26-0336',
  financialYear: '2026-27',
  issuedOn: '2026-10-03',
  issuedAt: '2026-10-03T05:35:00.000Z',
  student: { id: RAHUL_API, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', sectionLabel: '10-A', rollNo: 12, guardianName: 'Suresh Sharma' },
  amountPaise: 2_000_000,
  mode: 'cash',
  channel: 'counter',
  reference: null,
  bank: null,
  remarks: null,
  collectedByName: 'Shalini Kamath',
  payerName: null,
  head: 'Term 3',
  lines: [{ label: 'Term 3', amountPaise: 2_000_000 }],
  balanceAfterPaise: 0,
  refundedPaise: 0,
  refunds: [],
  status: 'issued',
  cancellation: null,
  instrumentStatus: null,
  ...over,
})

const dayEnd = (receipts: ApiReceipt[], closed = false): ApiDayEnd => ({
  date: '2026-10-03',
  open: !closed,
  closing: closed
    ? {
        id: U(800),
        date: '2026-10-03',
        closedAt: '2026-10-03T11:45:00.000Z',
        closedByName: 'Shalini Kamath',
        slipNo: 'DS-261003',
        totals: dayTotals(receipts),
        toDepositPaise: dayTotals(receipts).cashPaise,
        depositedPaise: 0,
        deposits: [],
      }
    : null,
  totals: dayTotals(receipts),
  receipts,
})

/** A stub ApiClient: answers by method and path, records every call with its options. */
function stubClient(routes: Record<string, (body?: unknown) => unknown>) {
  const calls: { method: string; path: string; body?: unknown; options?: RequestOptions }[] = []
  const handle = (method: string) => async (path: string, a?: unknown, b?: unknown) => {
    const body = method === 'GET' ? undefined : a
    const options = (method === 'GET' ? a : b) as RequestOptions | undefined
    calls.push({ method, path, body, options })
    const route = routes[`${method} ${path}`]
    if (!route) throw new ApiError({ code: 'not_found', status: 404, message: `no stub for ${method} ${path}` })
    return route(body)
  }
  const client = { get: handle('GET'), post: handle('POST'), put: handle('PUT'), patch: handle('PATCH'), delete: handle('DELETE') } as unknown as ApiClient
  return { client, calls }
}

function signInServer(role: MeResponse['activeRole'], subdomain = 'aarambh') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: subdomain === 'aarambh' ? 'Aarambh Public School' : 'Real School', subdomain },
    currentRole: role === 'parent' ? 'parent' : 'accountant',
    currentUser: { id: U(9), name: 'Someone', title: '', kind: 'staff' },
    permissions: null,
  })
  usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API }, appId: { [RAHUL_API]: 'stu-rahul' } })
}

beforeEach(() => {
  useFeesCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  usePeopleCache.getState().reset()
})

describe('selectors in an API session', () => {
  it('a fee account and its payments come from the ledger, in rupees, under the app’s student id', async () => {
    signInServer('accountant')
    const { client } = stubClient({ [`GET /v1/fees/accounts/${RAHUL_API}`]: () => account(true) })
    expect(await loadFeeAccount('stu-rahul', createFeesApi(client))).toBe(true)
    const acc = getFeeAccount('stu-rahul')!
    expect(acc).toMatchObject({ studentId: 'stu-rahul', annualFee: 60_000, paid: 60_000, due: 0 })
    expect(acc.instalments.map((i) => [i.name, i.status, i.receiptNo])).toEqual([
      ['Term 1', 'paid', undefined],
      ['Term 2', 'paid', undefined],
      ['Term 3', 'paid', 'AY26-0336'],
    ])
    const payments = getPayments('stu-rahul')
    expect(payments.map((p) => [p.receiptNo, p.amount, p.collectedByName])).toEqual([
      ['AY26-0336', 20_000, 'Shalini Kamath'],
      ['', 20_000, undefined],
    ])
  })

  it('the demo falls back to the mock until the account loads; a real school sees nothing of the demo', async () => {
    signInServer('accountant')
    expect(getFeeAccount('stu-rahul')).toEqual(mockAccounts.find((a) => a.studentId === 'stu-rahul'))
    signInServer('accountant', 'real-school')
    expect(getFeeAccount('stu-rahul')).toBeUndefined()
    expect(getPayments('stu-rahul')).toEqual([])
    expect(getCollections()).toEqual([])
    expect(getDayClosing()).toBeUndefined()
  })

  it('a student without an account (or someone else’s child) loads as missing', async () => {
    signInServer('parent')
    const { client } = stubClient({})
    expect(await loadFeeAccount('stu-rahul', createFeesApi(client))).toBe(false)
    expect(useFeesCache.getState().accounts).toEqual({})
  })

  it('the counter’s day: today’s receipts (cancelled ones marked) and the closing, from the server’s day', async () => {
    signInServer('accountant')
    const cancelled = receipt({ id: U(701), receiptNo: 'AY26-0337', status: 'cancelled', cancellation: { reason: 'Wrong student', byName: 'Meera Nair', at: '2026-10-03T06:00:00.000Z' } })
    const { client } = stubClient({ 'GET /v1/fees/day-end': () => dayEnd([receipt(), cancelled], true) })
    await loadDayEnd(createFeesApi(client))
    const today = getCollections()
    expect(today.map((p) => [p.receiptNo, p.time, !!p.cancelled])).toEqual([
      ['AY26-0336', '11:05', false],
      ['AY26-0337', '11:05', true],
    ])
    expect(today[1]!.cancelled).toEqual({ reason: 'Wrong student', byName: 'Meera Nair', at: '2026-10-03T11:30' })
    expect(today[0]).toMatchObject({ studentId: 'stu-rahul', party: { name: 'Rahul Sharma', classLabel: '10-A', parent: 'Suresh Sharma' } })
    expect(getDayClosing()).toMatchObject({ date: '2026-10-03', closedAt: '17:15', closedByName: 'Shalini Kamath', slipNo: 'DS-261003', paymentIds: [U(700)] })
    expect(getCollections('2026-09-10')).toEqual([])
  })

  it('the print page reads one receipt; a dev-switcher session reads the mock store', async () => {
    signInServer('accountant')
    const { client } = stubClient({ [`GET /v1/fees/receipts/${U(700)}`]: () => receipt() })
    expect(await loadReceipt(U(700), createFeesApi(client))).toBe(true)
    expect(getPaymentById(U(700))).toMatchObject({ receiptNo: 'AY26-0336', amount: 20_000, balanceAfter: 0, lines: [{ label: 'Term 3', amount: 20_000 }] })
    useSession.setState({ source: 'mock' })
    expect(getPaymentById(U(700))).toBeUndefined()
    expect(getPaymentById('pay-1')?.receiptNo).toBe('AY26-0001')
  })
})

describe('actions in an API session', () => {
  it('collect sends paise and the form’s key, keeps the receipt and returns it as a payment', async () => {
    signInServer('accountant')
    const { client, calls } = stubClient({ 'POST /v1/fees/counter/collect': () => receipt() })
    const payment = await apiActions(createFeesApi(client), queryClient).collectAtCounter(
      { studentId: 'stu-rahul', amount: 20_000, mode: 'cash', reference: ' ', remarks: ' By uncle ', collectedBy: 'stf-shalini' },
      U(42),
    )
    expect(calls[0]).toMatchObject({
      body: { studentId: RAHUL_API, amountPaise: 2_000_000, mode: 'cash', remarks: 'By uncle' },
      options: { idempotencyKey: U(42) },
    })
    expect(payment).toMatchObject({ receiptNo: 'AY26-0336', amount: 20_000, studentId: 'stu-rahul' })
    expect(useFeesCache.getState().receipts[U(700)]).toBeDefined()
  })

  it('refuses a student the API doesn’t know, before any call', async () => {
    signInServer('accountant')
    const { client, calls } = stubClient({})
    await expect(
      apiActions(createFeesApi(client), queryClient).collectAtCounter({ studentId: 'stu-unknown', amount: 1, mode: 'cash', collectedBy: '' }),
    ).rejects.toThrow(/isn't on School OS/)
    expect(calls).toEqual([])
  })

  it('cancel sends the reason and the cancelled receipt replaces the one on the day’s list', async () => {
    signInServer('accountant')
    useFeesCache.getState().putDayEnd(dayEnd([receipt()]))
    const cancelled = receipt({ status: 'cancelled', cancellation: { reason: 'Entered twice', byName: 'Shalini Kamath', at: '2026-10-03T06:00:00.000Z' } })
    const { client, calls } = stubClient({ [`POST /v1/fees/receipts/${U(700)}/cancel`]: () => cancelled })
    const payment = await apiActions(createFeesApi(client), queryClient).cancelReceipt(U(700), ' Entered twice ', U(43))
    expect(calls[0]).toMatchObject({ body: { reason: 'Entered twice' }, options: { idempotencyKey: U(43) } })
    expect(payment.cancelled?.reason).toBe('Entered twice')
    expect(getCollections()[0]!.cancelled?.reason).toBe('Entered twice')
  })

  it('close puts the closed day in the cache; a deposit updates its closing', async () => {
    signInServer('accountant')
    const closed = dayEnd([receipt()], true)
    const { client } = stubClient({
      'POST /v1/fees/day-end/close': () => closed,
      [`POST /v1/fees/day-closings/${U(800)}/deposits`]: () => ({ ...closed.closing!, depositedPaise: 2_000_000 }),
    })
    const actions = apiActions(createFeesApi(client), queryClient)
    expect(await actions.closeDay('stf-shalini')).toMatchObject({ slipNo: 'DS-261003', toDeposit: 20_000, deposited: 0 })
    await actions.recordDeposit(U(800), { depositedOn: '2026-10-03', amount: 20_000, reference: 'CANARA-1' })
    expect(getDayClosing()).toMatchObject({ deposited: 20_000 })
  })
})
