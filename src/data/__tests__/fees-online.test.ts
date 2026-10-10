// Online payment's data layer (Prompt 19): an order goes out in paise under the API's student id with the attempt's
// Idempotency-Key; a paid order (and only the server's "paid") puts its receipt in the fees cache and refreshes the
// child's account; a mock session never calls the API; the office's reconciliation and the gateway settings fill the
// cache, a refusal (403) loads as nothing, and the caches clear when the session changes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { ApiReceipt } from '@shared/fee-counter'
import type { ApiGatewayAccount, ApiGatewayMismatch, ApiGatewaySettings, ApiOnlineOrder, ApiReconciliation, OnlinePayConfig } from '@shared/fee-online'
import { ApiError, type ApiClient, type RequestOptions } from '@/lib/api'
import { getPaymentById, paymentChannel } from '@/mock'
import { useDataStore } from '@/store/data'
import { useFeesCache } from '@/store/feesCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createFeesApi } from '@/data/fees/api'
import { counterKeys } from '@/data/fees/counter-loaders'
import {
  apiGatewayOfficeActions,
  apiOnlinePayActions,
  gatewayOfficeActions,
  loadGatewaySettings,
  loadOnlinePayConfig,
  loadReconciliation,
  onlineKeys,
  onlinePayActions,
} from '@/data/fees/online'
import { safeReturnPath, withParams } from '@/data/fees/sim-return'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const RAHUL_API = U(500)
const ORDER = U(900)
const RECEIPT = U(700)

const CONFIG: OnlinePayConfig = { enabled: true, provider: 'simulated', mode: 'test' }

const order = (over: Partial<ApiOnlineOrder> = {}): ApiOnlineOrder => ({
  id: ORDER,
  studentId: RAHUL_API,
  amountPaise: 2_000_000,
  status: 'created',
  provider: 'simulated',
  mode: 'test',
  createdAt: '2026-10-10T05:00:00.000Z',
  receiptId: null,
  receiptNo: null,
  ...over,
})

const receipt = (over: Partial<ApiReceipt> = {}): ApiReceipt => ({
  id: RECEIPT,
  receiptNo: 'AY26-0340',
  financialYear: '2026-27',
  issuedOn: '2026-10-10',
  issuedAt: '2026-10-10T05:01:00.000Z',
  student: { id: RAHUL_API, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', sectionLabel: '10-A', rollNo: 12, guardianName: 'Suresh Sharma' },
  amountPaise: 2_000_000,
  mode: 'upi',
  channel: 'online',
  reference: 'pay_sim_1',
  bank: null,
  remarks: null,
  collectedByName: 'Online · parent app',
  payerName: 'Suresh Sharma',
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

const mismatch = (over: Partial<ApiGatewayMismatch> = {}): ApiGatewayMismatch => ({
  id: U(950),
  kind: 'amount_mismatch',
  held: true,
  provider: 'simulated',
  providerPaymentId: 'pay_sim_2',
  student: { id: RAHUL_API, name: 'Rahul Sharma', admissionNo: 'APS-2017-0412', sectionLabel: '10-A' },
  gatewayAmountPaise: 1_900_000,
  expectedAmountPaise: 2_000_000,
  detail: 'The gateway captured ₹19,000 on an order of ₹20,000.',
  foundBy: 'webhook',
  foundAt: '2026-10-10T05:02:00.000Z',
  receiptNo: null,
  resolution: null,
  ...over,
})

const reconciliation = (mismatches: ApiGatewayMismatch[] = [mismatch()]): ApiReconciliation => ({ config: CONFIG, mismatches, runs: [] })

const account = (over: Partial<ApiGatewayAccount> = {}): ApiGatewayAccount => ({
  mode: 'test',
  provider: 'razorpay',
  keyIdMasked: 'rzp_test_••••••••1a2B',
  enabled: true,
  webhookUrl: 'https://aarambh.zocampus.in/api/webhooks/payments/razorpay/tok',
  lastTestedAt: null,
  lastTestOk: null,
  lastTestMessage: null,
  updatedAt: '2026-10-10T05:00:00.000Z',
  updatedByName: 'Ramesh Pai',
  ...over,
})

const settings = (): ApiGatewaySettings => ({ effectiveMode: 'test', test: account(), live: null, providers: ['razorpay', 'simulated'] })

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

function signInServer(role: MeResponse['activeRole']) {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'Aarambh Public School', subdomain: 'aarambh' },
    currentRole: role === 'parent' ? 'parent' : 'accountant',
    currentUser: { id: U(9), name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
  usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API }, appId: { [RAHUL_API]: 'stu-rahul' } })
}

/** The query keys a call invalidated. */
function watchInvalidations() {
  const spy = vi.spyOn(queryClient, 'invalidateQueries')
  return () => spy.mock.calls.map(([filters]) => filters?.queryKey)
}

beforeEach(() => {
  useFeesCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  vi.restoreAllMocks()
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  usePeopleCache.getState().reset()
})

describe('the parent pays online', () => {
  it('the config loads into the cache', async () => {
    signInServer('parent')
    const { client } = stubClient({ 'GET /v1/fees/online/config': () => CONFIG })
    expect(await loadOnlinePayConfig(createFeesApi(client))).toEqual(CONFIG)
    expect(useFeesCache.getState().onlineConfig).toEqual(CONFIG)
  })

  it('an order goes out in paise, under the API’s student id, with the attempt’s key', async () => {
    signInServer('parent')
    const created = { order: order(), checkout: { provider: 'simulated' as const, url: '/sim-gateway/pay?order=order_sim_1&a=x&t=y' } }
    const { client, calls } = stubClient({ 'POST /v1/fees/online/orders': () => created })
    const answer = await apiOnlinePayActions(createFeesApi(client), queryClient).startOnlinePayment('stu-rahul', 20_000, U(42))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/v1/fees/online/orders',
      body: { studentId: RAHUL_API, amountPaise: 2_000_000 },
      options: { idempotencyKey: U(42) },
    })
    expect(answer).toEqual(created)
    // Making an order records nothing.
    expect(useFeesCache.getState().receipts).toEqual({})
  })

  it('refuses a child the API doesn’t know, before any call', async () => {
    signInServer('parent')
    const { client, calls } = stubClient({})
    await expect(apiOnlinePayActions(createFeesApi(client), queryClient).startOnlinePayment('stu-unknown', 100)).rejects.toThrow(/isn't on School OS/)
    expect(calls).toEqual([])
  })

  it('telling the server the browser is back is tried again when no answer comes, and not after a refusal', async () => {
    signInServer('parent')
    let attempts = 0
    const { client } = stubClient({
      [`POST /v1/fees/online/orders/${ORDER}/return`]: () => {
        attempts++
        if (attempts < 3) throw new ApiError({ code: 'network_error', status: 0, message: 'offline' })
        return order({ status: 'processing' })
      },
    })
    const actions = apiOnlinePayActions(createFeesApi(client), queryClient)
    expect((await actions.returnFromCheckout(ORDER, 'pay_sim_1', 'a'.repeat(64))).status).toBe('processing')
    expect(attempts).toBe(3)
    let refusals = 0
    const refusing = stubClient({
      [`POST /v1/fees/online/orders/${ORDER}/return`]: () => {
        refusals++
        throw new ApiError({ code: 'not_found', status: 404, message: 'No such order.' })
      },
    })
    const refused = apiOnlinePayActions(createFeesApi(refusing.client), queryClient)
    await expect(refused.returnFromCheckout(ORDER, 'pay_sim_1', 'a'.repeat(64))).rejects.toMatchObject({ status: 404 })
    expect(refusals).toBe(1)
  })

  it('an order that isn’t paid yet records nothing, whatever the browser brought back', async () => {
    signInServer('parent')
    const invalidated = watchInvalidations()
    const { client, calls } = stubClient({
      [`POST /v1/fees/online/orders/${ORDER}/return`]: () => order({ status: 'processing' }),
      [`GET /v1/fees/online/orders/${ORDER}`]: () => order({ status: 'processing' }),
    })
    const actions = apiOnlinePayActions(createFeesApi(client), queryClient)
    expect((await actions.returnFromCheckout(ORDER, 'pay_sim_1', 'a'.repeat(64))).status).toBe('processing')
    expect(calls[0]).toMatchObject({ body: { providerPaymentId: 'pay_sim_1', signature: 'a'.repeat(64) } })
    expect((await actions.checkOrder(ORDER)).status).toBe('processing')
    expect(useFeesCache.getState().receipts).toEqual({})
    expect(invalidated()).toEqual([])
  })

  it('a paid order puts its receipt in the cache, once, and refreshes the child’s account', async () => {
    signInServer('parent')
    const invalidated = watchInvalidations()
    const paid = order({ status: 'paid', receiptId: RECEIPT, receiptNo: 'AY26-0340' })
    const { client, calls } = stubClient({
      [`GET /v1/fees/online/orders/${ORDER}`]: () => paid,
      [`GET /v1/fees/receipts/${RECEIPT}`]: () => receipt(),
    })
    const actions = apiOnlinePayActions(createFeesApi(client), queryClient)
    expect(await actions.checkOrder(ORDER)).toEqual(paid)
    expect(useFeesCache.getState().receipts[RECEIPT]?.receiptNo).toBe('AY26-0340')
    expect(invalidated()).toEqual([counterKeys.account('stu-rahul')])
    // The receipt as the screens read it: online, by its real channel.
    const payment = getPaymentById(RECEIPT)!
    expect(payment).toMatchObject({ receiptNo: 'AY26-0340', amount: 20_000, mode: 'upi', channel: 'online', studentId: 'stu-rahul', balanceAfter: 0 })
    expect(paymentChannel(payment)).toBe('online')
    // The dialog's next poll doesn't read the receipt again.
    await actions.checkOrder(ORDER)
    expect(calls.filter((c) => c.path === `/v1/fees/receipts/${RECEIPT}`)).toHaveLength(1)
  })

  it('a paid order is paid even when its receipt can’t be read just now; the next check reads it', async () => {
    signInServer('parent')
    const paid = order({ status: 'paid', receiptId: RECEIPT, receiptNo: 'AY26-0340' })
    let fail = true
    const { client } = stubClient({
      [`GET /v1/fees/online/orders/${ORDER}`]: () => paid,
      [`GET /v1/fees/receipts/${RECEIPT}`]: () => {
        if (fail) throw new ApiError({ code: 'network_error', status: 0, message: 'offline' })
        return receipt()
      },
    })
    const actions = apiOnlinePayActions(createFeesApi(client), queryClient)
    expect((await actions.checkOrder(ORDER)).status).toBe('paid')
    expect(useFeesCache.getState().receipts).toEqual({})
    fail = false
    await actions.checkOrder(ORDER)
    expect(useFeesCache.getState().receipts[RECEIPT]).toBeDefined()
  })

  it('a counter receipt keeps its channel', () => {
    signInServer('accountant')
    useFeesCache.getState().putReceipt(receipt({ channel: 'counter', mode: 'upi' }))
    expect(getPaymentById(RECEIPT)?.channel).toBe('counter')
  })

  it('a mock session never calls the API', async () => {
    useSession.setState({ source: 'mock', currentRole: 'parent' })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in a mock session'))
    const pay = onlinePayActions('mock')
    await expect(pay.startOnlinePayment('stu-rahul', 20_000)).rejects.toThrow(/Sign in/)
    await expect(pay.checkOrder(ORDER)).rejects.toThrow(/Sign in/)
    await expect(pay.returnFromCheckout(ORDER, 'pay_sim_1', 'a'.repeat(64))).rejects.toThrow(/Sign in/)
    await expect(pay.onlineConfig()).rejects.toThrow(/Sign in/)
    const office = gatewayOfficeActions('mock')
    await expect(office.reconcileNow()).rejects.toThrow(/Sign in/)
    await expect(office.saveGateway('test', { provider: 'simulated', enabled: true })).rejects.toThrow(/Sign in/)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(useFeesCache.getState().onlineConfig).toBeNull()
  })
})

describe('the office', () => {
  it('the reconciliation loader fills the cache; a role without Finance view loads nothing', async () => {
    signInServer('accountant')
    const { client } = stubClient({ 'GET /v1/fees/online/reconciliation': () => reconciliation() })
    expect(await loadReconciliation(createFeesApi(client))).toBe(true)
    expect(useFeesCache.getState().reconciliation?.mismatches.map((m) => m.kind)).toEqual(['amount_mismatch'])

    useFeesCache.getState().reset()
    const refused = stubClient({
      'GET /v1/fees/online/reconciliation': () => {
        throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
      },
    })
    expect(await loadReconciliation(createFeesApi(refused.client))).toBe(false)
    expect(useFeesCache.getState().reconciliation).toBeNull()
  })

  it('reconcile now sends its key and refreshes the card, the day and the accounts', async () => {
    signInServer('accountant')
    const invalidated = watchInvalidations()
    const run = { id: U(960), ranAt: '2026-10-10T06:00:00.000Z', status: 'ok' as const, triggeredBy: 'manual' as const, runByName: 'Shalini Kamath', gatewayPayments: 3, recovered: 1, held: 0, mismatches: 0, settled: 2, error: null }
    const { client, calls } = stubClient({ 'POST /v1/fees/online/reconcile': () => run })
    expect(await apiGatewayOfficeActions(createFeesApi(client), queryClient).reconcileNow(U(43))).toEqual(run)
    expect(calls[0]).toMatchObject({ method: 'POST', options: { idempotencyKey: U(43) } })
    expect(invalidated()).toEqual([onlineKeys.reconciliation, counterKeys.dayEnd, onlineKeys.accounts])
  })

  it('resolve sends the action and the trimmed note, keeps the receipt it issued and refreshes that account', async () => {
    signInServer('accountant')
    const invalidated = watchInvalidations()
    const resolved = mismatch({ held: false, receiptNo: 'AY26-0341', resolution: { action: 'posted', note: 'Checked with the bank', byName: 'Meera Nair', at: '2026-10-10T06:10:00.000Z' } })
    const { client, calls } = stubClient({
      [`POST /v1/fees/online/mismatches/${U(950)}/resolve`]: () => ({ mismatch: resolved, receipt: receipt({ id: U(701), receiptNo: 'AY26-0341', amountPaise: 1_900_000 }) }),
    })
    const result = await apiGatewayOfficeActions(createFeesApi(client), queryClient).resolveMismatch(U(950), 'post', '  Checked with the bank ', U(44))
    expect(calls[0]).toMatchObject({ body: { action: 'post', note: 'Checked with the bank' }, options: { idempotencyKey: U(44) } })
    expect(result.receipt?.receiptNo).toBe('AY26-0341')
    expect(useFeesCache.getState().receipts[U(701)]?.amountPaise).toBe(1_900_000)
    expect(invalidated()).toEqual([onlineKeys.reconciliation, counterKeys.dayEnd, counterKeys.account('stu-rahul')])
  })

  it('dismiss sends its body and issues no receipt', async () => {
    signInServer('accountant')
    const { client, calls } = stubClient({
      [`POST /v1/fees/online/mismatches/${U(950)}/resolve`]: () => ({ mismatch: mismatch({ held: false }), receipt: null }),
    })
    await apiGatewayOfficeActions(createFeesApi(client), queryClient).resolveMismatch(U(950), 'dismiss', 'Refunded by the bank')
    expect(calls[0]!.body).toEqual({ action: 'dismiss', note: 'Refunded by the bank' })
    expect(useFeesCache.getState().receipts).toEqual({})
  })
})

describe('the gateway’s settings', () => {
  it('load into the cache; a role that may not see them loads nothing', async () => {
    signInServer('admin')
    const { client } = stubClient({ 'GET /v1/settings/payment-gateway': () => settings() })
    expect(await loadGatewaySettings(createFeesApi(client))).toBe(true)
    expect(useFeesCache.getState().gatewaySettings?.test?.keyIdMasked).toBe('rzp_test_••••••••1a2B')

    useFeesCache.getState().reset()
    const refused = stubClient({
      'GET /v1/settings/payment-gateway': () => {
        throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
      },
    })
    expect(await loadGatewaySettings(createFeesApi(refused.client))).toBe(false)
    expect(useFeesCache.getState().gatewaySettings).toBeNull()
  })

  it('save sends the body to its mode with the form’s key; the answer (never a secret) replaces the account', async () => {
    signInServer('admin')
    useFeesCache.getState().putGatewaySettings(settings())
    const body = { provider: 'razorpay' as const, keyId: 'rzp_test_abcdefgh1a2B', keySecret: 'a-secret-typed-once', webhookSecret: 'hook-secret-typed-once', enabled: true }
    const { client, calls } = stubClient({ 'PUT /v1/settings/payment-gateway/test': () => account({ enabled: true }) })
    await apiGatewayOfficeActions(createFeesApi(client), queryClient).saveGateway('test', body, U(45))
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/v1/settings/payment-gateway/test', body, options: { idempotencyKey: U(45) } })
    // Nothing typed is kept: the cache holds only what the API answered.
    expect(JSON.stringify(useFeesCache.getState())).not.toContain('typed-once')
  })

  it('switching off sends no secrets; a test’s result replaces the account', async () => {
    signInServer('admin')
    useFeesCache.getState().putGatewaySettings(settings())
    const { client, calls } = stubClient({
      'PUT /v1/settings/payment-gateway/test': () => account({ enabled: false }),
      'POST /v1/settings/payment-gateway/test/test': () => ({ ok: false, message: 'The key was refused.', account: account({ enabled: false, lastTestOk: false, lastTestMessage: 'The key was refused.' }) }),
    })
    const actions = apiGatewayOfficeActions(createFeesApi(client), queryClient)
    await actions.saveGateway('test', { provider: 'razorpay', enabled: false })
    expect(calls[0]!.body).toEqual({ provider: 'razorpay', enabled: false })
    expect(useFeesCache.getState().gatewaySettings?.test?.enabled).toBe(false)
    expect((await actions.testGateway('test')).ok).toBe(false)
    expect(useFeesCache.getState().gatewaySettings?.test?.lastTestMessage).toBe('The key was refused.')
  })
})

describe('a session change', () => {
  it('clears the online config, the reconciliation and the gateway settings with the rest', () => {
    clearCachesOnSessionChange()
    signInServer('admin')
    const cache = useFeesCache.getState()
    cache.putOnlineConfig(CONFIG)
    cache.putReconciliation(reconciliation())
    cache.putGatewaySettings(settings())
    cache.putReceipt(receipt())
    // Someone else signs in on this browser.
    signInServer('parent')
    expect(useFeesCache.getState()).toMatchObject({ onlineConfig: null, reconciliation: null, gatewaySettings: null, receipts: {} })
  })
})

describe('the simulated gateway’s way back', () => {
  it('follows only the parent’s fee screen', () => {
    const back = `/parent/fees?order=${ORDER}&child=${RAHUL_API}`
    expect(safeReturnPath(back)).toBe(back)
    expect(safeReturnPath('/parent/fees')).toBe('/parent/fees')
    for (const bad of [null, '', 'https://evil.example/parent/fees', '//evil.example/parent/fees', '/parent/feesX', '/parent/fees/../../admin', '/admin/fees', '/parent/fees#x', 'javascript:alert(1)', '/\\evil.example']) {
      expect(safeReturnPath(bad), String(bad)).toBe('/parent/fees')
    }
  })

  it('adds what the checkout handed back as query parameters', () => {
    expect(withParams('/parent/fees?order=o1', { pid: 'pay_sim_1', sig: 'ab' })).toBe('/parent/fees?order=o1&pid=pay_sim_1&sig=ab')
    expect(withParams('/parent/fees', { pid: 'p&x' })).toBe('/parent/fees?pid=p%26x')
  })
})
