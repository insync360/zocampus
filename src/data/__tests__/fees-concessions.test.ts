// Fees → Concessions, credits, payers, refunds and the account ledger in the app's data layer (Prompt 18): in an API
// session getConcessionRules / getConcessionRequests / getConcessionRegister read the fees cache (rules by key, students
// by the app's id, amounts in rupees), the demo falls back to the mock until the tab loads and a real school never sees
// the demo's; the actions send what the API takes with an Idempotency-Key and refresh; the account shows credit held and
// who paid; getFeeLedger is the account's own ledger with a running balance.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { ApiConcessions, ApiConcessionRequest } from '@shared/fee-concessions'
import type { ApiReceipt } from '@shared/fee-counter'
import type { ApiFeeAccount } from '@shared/fee-setup'
import { ApiError, type ApiClient, type RequestOptions } from '@/lib/api'
import { getConcessionRegister, getConcessionRequests, getConcessionRules, getAccountActivity, getFeeAccount, getFeeLedger } from '@/mock'
import { concessionRules as mockRules } from '@/mock/data/fees'
import { useDataStore } from '@/store/data'
import { useFeesCache } from '@/store/feesCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { queryClient } from '@/data/queryClient'
import { createFeesApi } from '@/data/fees/api'
import { apiConcessionActions, loadConcessions } from '@/data/fees/concessions'
import { loadFeeAccount } from '@/data/fees/counter-loaders'
import { apiActions } from '@/data/fees/counter-actions'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const RAHUL_API = U(500)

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
    currentRole: 'accountant',
    currentUser: { id: U(9), name: 'Someone', title: '', kind: 'staff' },
    permissions: null,
  })
  usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API }, appId: { [RAHUL_API]: 'stu-rahul' } })
}

const rahul = { id: RAHUL_API, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', sectionLabel: '10-A', rollNo: 12 }

const pending: ApiConcessionRequest = {
  id: U(1),
  student: rahul,
  ruleKey: 'merit',
  ruleName: 'Merit scholarship',
  amountPaise: 500_000,
  reason: 'Science Olympiad',
  requestedByName: 'Meera Nair',
  requestedOn: '2026-09-08',
  status: 'pending',
  decision: null,
}

const tab = (): ApiConcessions => ({
  year: { id: U(2), label: '2026-27' },
  rules: [
    {
      key: 'sibling',
      versionId: U(3),
      version: 1,
      name: 'Sibling discount',
      kind: 'percent',
      percentBp: 1_000,
      amountPaise: null,
      capPaise: 300_000,
      appliesTo: 'tuition',
      automatic: 'sibling',
      eligibility: 'Younger children',
      approverRole: 'accountant',
      active: true,
      students: 1,
    },
    {
      key: 'merit',
      versionId: U(4),
      version: 2,
      name: 'Merit scholarship',
      kind: 'fixed',
      percentBp: null,
      amountPaise: 500_000,
      capPaise: null,
      appliesTo: 'all',
      automatic: null,
      eligibility: 'Top performers',
      approverRole: 'principal',
      active: false,
      students: 0,
    },
  ],
  requests: [pending],
  register: [
    {
      id: `${U(5)}:sibling`,
      student: rahul,
      ruleKey: 'sibling',
      name: 'Sibling discount',
      amountPaise: 300_000,
      approvedByName: 'Demo data (seed)',
      approvedOn: '2026-06-01',
    },
  ],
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

describe('the Concessions tab in an API session', () => {
  it('reads rules by key, requests under the app’s student id, in rupees', async () => {
    signInServer('accountant')
    const { client } = stubClient({ 'GET /v1/fees/concessions': () => tab() })
    await loadConcessions(createFeesApi(client))
    expect(getConcessionRules().map((r) => [r.id, r.kind, r.value, r.cap, r.approver, r.active])).toEqual([
      ['sibling', 'percent', 10, 3_000, 'Accountant', true],
      ['merit', 'fixed', 5_000, undefined, 'Principal', false],
    ])
    expect(getConcessionRequests()).toEqual([
      {
        id: U(1),
        studentId: 'stu-rahul',
        ruleId: 'merit',
        amount: 5_000,
        reason: 'Science Olympiad',
        requestedBy: 'Meera Nair',
        requestedOn: '2026-09-08',
        status: 'pending',
      },
    ])
    // The register names each student as the people cache has them; one it doesn't know isn't shown.
    expect(getConcessionRegister()).toEqual([])
  })

  it('the demo falls back to the mock until the tab loads; a real school sees none of the demo’s', () => {
    signInServer('accountant')
    expect(getConcessionRules()).toEqual(mockRules)
    expect(getConcessionRequests().length).toBe(3)
    signInServer('accountant', 'real-school')
    expect(getConcessionRules()).toEqual([])
    expect(getConcessionRequests()).toEqual([])
    expect(getConcessionRegister()).toEqual([])
  })

  it('approving sends the decision with a key, keeps the answer (what came off) and refreshes', async () => {
    signInServer('accountant')
    const approved: ApiConcessionRequest = {
      ...pending,
      status: 'approved',
      decision: { byName: 'Shalini Kamath', on: '2026-10-03', at: '2026-10-03T05:00:00.000Z', note: null, appliedPaise: 400_000 },
    }
    const { client, calls } = stubClient({
      'GET /v1/fees/concessions': () => tab(),
      [`POST /v1/fees/concessions/requests/${U(1)}/decide`]: () => approved,
    })
    const api = createFeesApi(client)
    await loadConcessions(api)
    await apiConcessionActions(api, queryClient).decideConcession(U(1), 'approved', 'stf-shalini', U(77))
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ body: { decision: 'approved' }, options: { idempotencyKey: U(77) } })
    expect(getConcessionRequests()[0]).toMatchObject({ status: 'approved', amount: 4_000, decidedBy: 'Shalini Kamath', decidedOn: '2026-10-03' })
  })

  it('a rule’s switch sends the other state for its key', async () => {
    signInServer('accountant')
    const { client, calls } = stubClient({
      'GET /v1/fees/concessions': () => tab(),
      'PUT /v1/fees/concession-rules/merit/active': (body) => ({ ...tab().rules[1]!, version: 3, active: (body as { active: boolean }).active }),
    })
    const api = createFeesApi(client)
    await loadConcessions(api)
    await apiConcessionActions(api, queryClient).toggleConcessionRule('merit')
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ active: true })
    expect(getConcessionRules().find((r) => r.id === 'merit')?.active).toBe(true)
  })
})

const account = (): ApiFeeAccount => ({
  id: U(600),
  studentId: RAHUL_API,
  year: { id: U(2), label: '2026-27' },
  className: '10',
  structureVersion: 1,
  heads: [{ name: 'Tuition', category: 'tuition', amountPaise: 3_000_000, frequency: 'termly' }],
  concessions: [],
  annualFeePaise: 3_000_000,
  openingBalancePaise: 0,
  paidPaise: 3_000_000,
  advancePaise: 50_000,
  lateFeePaise: 0,
  refundedPaise: 0,
  balancePaise: -50_000,
  instalments: [
    {
      kind: 'instalment',
      seq: 1,
      name: 'Term 1',
      dueDate: '2026-06-10',
      amountPaise: 3_000_000,
      paidPaise: 3_000_000,
      remainingPaise: 0,
      status: 'paid',
      paidOn: '2026-10-03',
      receiptNo: 'AY26-0337',
      paidBy: [
        { name: 'Suresh Sharma', amountPaise: 2_000_000 },
        { name: 'Kavita Sharma', amountPaise: 1_000_000 },
      ],
    },
  ],
  ledger: [
    {
      id: U(10),
      type: 'charge',
      amountPaise: 3_000_000,
      instalmentSeq: 1,
      effectiveOn: '2026-06-01',
      description: 'Term 1 fee (Tuition)',
      note: null,
      reason: null,
      reversesEntryId: null,
      receiptNo: null,
      payerName: null,
      createdAt: '2026-06-01T00:00:00.000Z',
      createdByName: 'Seed',
    },
    {
      id: U(11),
      type: 'payment',
      amountPaise: -3_050_000,
      instalmentSeq: 1,
      effectiveOn: '2026-10-03',
      description: 'Term 1 · receipt AY26-0337',
      note: null,
      reason: null,
      reversesEntryId: null,
      receiptNo: 'AY26-0337',
      payerName: 'Suresh Sharma',
      createdAt: '2026-10-03T05:00:00.000Z',
      createdByName: 'Shalini Kamath',
    },
  ],
  payments: [],
  guardians: [
    { id: U(20), name: 'Suresh Sharma', relation: 'father' },
    { id: U(21), name: 'Kavita Sharma', relation: 'mother' },
  ],
  payers: [],
})

describe('the account in an API session', () => {
  it('shows credit held, who paid each instalment, the payers to name, and the ledger with its running balance', async () => {
    signInServer('accountant')
    const { client } = stubClient({ [`GET /v1/fees/accounts/${RAHUL_API}`]: () => account() })
    await loadFeeAccount('stu-rahul', createFeesApi(client))
    const acc = getFeeAccount('stu-rahul')!
    expect(acc).toMatchObject({ credit: 500, due: 0 })
    expect(acc.instalments[0]!.paidBy).toEqual([
      { name: 'Suresh Sharma', amount: 20_000 },
      { name: 'Kavita Sharma', amount: 10_000 },
    ])
    expect(acc.payerOptions?.map((g) => g.name)).toEqual(['Suresh Sharma', 'Kavita Sharma'])
    expect(getFeeLedger('stu-rahul')).toEqual([
      { id: U(10), date: '2026-06-01', particulars: 'Term 1 fee (Tuition)', debit: 30_000, balance: 30_000 },
      {
        id: U(11),
        date: '2026-10-03',
        particulars: 'Term 1 · receipt AY26-0337 · paid by Suresh Sharma',
        credit: 30_500,
        balance: -500,
      },
    ])
  })
})

describe('the account’s activity (the counter’s Ledger list)', () => {
  const line = (n: number, over: Partial<ApiFeeAccount['ledger'][number]>): ApiFeeAccount['ledger'][number] => ({
    id: U(n),
    type: 'charge',
    amountPaise: 0,
    instalmentSeq: null,
    effectiveOn: '2026-10-03',
    description: '',
    note: null,
    reason: null,
    reversesEntryId: null,
    receiptNo: null,
    payerName: null,
    createdAt: '2026-10-03T05:00:00.000Z',
    createdByName: 'Shalini Kamath',
    ...over,
  })

  it('lists receipts, refunds (naming the receipt), late fees and concessions, newest first; reversed ones are gone', async () => {
    signInServer('accountant')
    const base = account()
    const api: ApiFeeAccount = {
      ...base,
      payments: [
        {
          id: U(700),
          kind: 'receipt',
          receiptNo: 'AY26-0337',
          date: '2026-10-03',
          time: '10:30',
          amountPaise: 3_050_000,
          mode: 'cash',
          head: 'Term 1, Advance (credit)',
          status: 'issued',
        } as ApiFeeAccount['payments'][number],
      ],
      ledger: [
        ...base.ledger,
        line(12, { type: 'concession', amountPaise: -500_000, effectiveOn: '2026-10-04', description: 'Merit scholarship (Term 3)', createdAt: '2026-10-04T05:00:00.000Z' }),
        line(13, { type: 'late_fee', amountPaise: 5_000, effectiveOn: '2026-10-05', description: 'Late fee · Term 3 (5 Oct)', createdAt: '2026-10-05T05:00:00.000Z' }),
        line(14, { type: 'late_fee', amountPaise: 5_000, effectiveOn: '2026-10-06', description: 'Late fee · Term 3 (6 Oct)', createdAt: '2026-10-06T05:00:00.000Z' }),
        line(15, { type: 'reversal', amountPaise: -5_000, effectiveOn: '2026-10-06', description: 'Waived', reversesEntryId: U(14), createdAt: '2026-10-06T06:00:00.000Z' }),
        line(16, { type: 'refund', amountPaise: 50_000, effectiveOn: '2026-10-07', description: 'Refund of AY26-0337 · Cash', receiptNo: 'AY26-0337', note: 'Paid twice', createdAt: '2026-10-07T05:00:00.000Z' }),
      ],
    }
    const { client } = stubClient({ [`GET /v1/fees/accounts/${RAHUL_API}`]: () => api })
    await loadFeeAccount('stu-rahul', createFeesApi(client))
    const rows = getAccountActivity('stu-rahul')
    expect(rows.map((r) => (r.kind === 'payment' ? ['payment', r.payment.receiptNo, r.payment.amount] : [r.kind, r.receiptNo, r.detail, r.amount]))).toEqual([
      ['refund', 'AY26-0337', 'Cash', 500],
      ['late_fee', undefined, 'Term 3 (5 Oct)', 50],
      ['concession', undefined, 'Merit scholarship (Term 3)', 5_000],
      ['payment', 'AY26-0337', 30_500],
    ])
    // The office's note on the refund is not part of a row.
    expect(JSON.stringify(rows)).not.toContain('Paid twice')
  })
})

describe('the counter’s Prompt 18 actions', () => {
  const receipt = (over: Partial<ApiReceipt> = {}): ApiReceipt => ({
    id: U(700),
    receiptNo: 'AY26-0337',
    financialYear: '2026-27',
    issuedOn: '2026-10-03',
    issuedAt: '2026-10-03T05:35:00.000Z',
    student: { ...rahul, guardianName: 'Suresh Sharma' },
    amountPaise: 3_050_000,
    mode: 'cash',
    channel: 'counter',
    reference: null,
    bank: null,
    remarks: null,
    collectedByName: 'Shalini Kamath',
    payerName: 'Suresh Sharma',
    head: 'Term 1, Advance (credit)',
    lines: [
      { label: 'Term 1', amountPaise: 3_000_000 },
      { label: 'Advance (credit)', amountPaise: 50_000 },
    ],
    balanceAfterPaise: -50_000,
    refundedPaise: 0,
    refunds: [],
    status: 'issued',
    cancellation: null,
    instrumentStatus: null,
    ...over,
  })

  it('collect names the payer by the API’s guardian id', async () => {
    signInServer('accountant')
    const { client, calls } = stubClient({ 'POST /v1/fees/counter/collect': () => receipt() })
    const payment = await apiActions(createFeesApi(client), queryClient).collectAtCounter(
      { studentId: 'stu-rahul', amount: 30_500, mode: 'cash', collectedBy: 'stf-shalini', payerGuardianId: U(20) },
      U(42),
    )
    expect(calls[0]?.body).toMatchObject({ amountPaise: 3_050_000, payerGuardianId: U(20) })
    expect(payment).toMatchObject({ payerName: 'Suresh Sharma', balanceAfter: -500 })
  })

  it('a refund is asked for in paise with its reason, then approved; the receipt is read again each time', async () => {
    signInServer('accountant')
    const asked = { id: U(30), amountPaise: 50_000, mode: 'cash' as const, reference: null, reason: 'Advance returned', requestedByName: 'Shalini Kamath', requestedOn: '2026-10-03', status: 'pending' as const, decidedByName: null, decidedOn: null, note: null }
    let current = receipt({ refunds: [asked] })
    const { client, calls } = stubClient({
      'POST /v1/fees/refunds': () => ({}),
      [`POST /v1/fees/refunds/${U(30)}/decide`]: () => {
        current = receipt({ refundedPaise: 50_000, refunds: [{ ...asked, status: 'approved', decidedByName: 'Meera Nair', decidedOn: '2026-10-03' }] })
        return {}
      },
      [`GET /v1/fees/receipts/${U(700)}`]: () => current,
    })
    const actions = apiActions(createFeesApi(client), queryClient)
    const after = await actions.requestRefund(U(700), { amount: 500, mode: 'cash', reason: ' Advance returned ' }, U(43))
    expect(calls[0]).toMatchObject({
      path: '/v1/fees/refunds',
      body: { receiptId: U(700), amountPaise: 50_000, mode: 'cash', reason: 'Advance returned' },
      options: { idempotencyKey: U(43) },
    })
    expect(after.refunds?.[0]).toMatchObject({ amount: 500, status: 'pending' })
    const approved = await actions.decideRefund(U(700), U(30), 'approved', U(44))
    expect(approved).toMatchObject({ refunded: 500, refunds: [expect.objectContaining({ status: 'approved', decidedByName: 'Meera Nair' })] })
  })
})
