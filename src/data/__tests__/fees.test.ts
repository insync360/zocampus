// The fee-setup data layer (Prompt 16): the '@/mock' fee-setup selectors read the fees cache in an API session and the
// mock store in a dev-switcher session; a real school sees only what the API returned (never the demo's fees); amounts
// go paise → rupees on the way in and back on the way out; actions send the whole heads list with each head's category
// and the version it was edited on, update the cache and invalidate the fee queries. The API client is a stub.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import type { ApiClassFees, ApiFeeSetup, ApiRouteFee, FeeStructureBody } from '@shared/fee-setup'
import { ApiError, type ApiClient } from '@/lib/api'
import {
  getFeeInstalmentPlan,
  getFeeSetup,
  getFeeSetupClasses,
  getOneTimeFees,
  getPreviousFeeYear,
  getPreviousYearHeads,
  getRouteFees,
} from '@/mock'
import { feeSetup as mockFeeSetup, oneTimeFees as mockOneTimeFees } from '@/mock/data/fees'
import { useDataStore } from '@/store/data'
import { useFeesCache } from '@/store/feesCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createFeesApi } from '@/data/fees/api'
import { feesKeys, loadFeeSetup } from '@/data/fees/loaders'
import { apiActions } from '@/data/fees/actions'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`

const class10 = (version = 1, tuitionPaise = 4_000_000): ApiClassFees => ({
  classId: U(10),
  className: '10',
  sortOrder: 10,
  structure: {
    id: U(100 + version),
    version,
    source: 'seed',
    heads: [
      { name: 'Tuition', category: 'tuition', amountPaise: tuitionPaise, frequency: 'termly' },
      { name: 'Transport', category: 'transport', amountPaise: 1_000_000, frequency: 'termly' },
      { name: 'Activities', category: 'other', amountPaise: 500_050, frequency: 'termly' },
      { name: 'Exam', category: 'other', amountPaise: 500_000, frequency: 'termly' },
    ],
    instalments: [
      { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
      { seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
      { seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
    ],
    createdAt: '2026-04-01T00:00:00Z',
    createdByName: 'Seed',
  },
})
const class3: ApiClassFees = { classId: U(3), className: '3', sortOrder: 3, structure: null }
const route3 = (amountPaise = 1_000_000): ApiRouteFee => ({ id: U(30), key: 'rt-3', name: 'Route 3', area: 'Jayanagar', amountPaise, students: 12 })

const setup = (over: Partial<ApiFeeSetup> = {}): ApiFeeSetup => ({
  year: { id: U(1), label: '2026-27' },
  previousYear: { id: U(2), label: '2025-26' },
  classes: [class3, class10()],
  previous: [
    {
      classId: U(10),
      className: '10',
      heads: [
        { name: 'Tuition', category: 'tuition', amountPaise: 3_750_000, frequency: 'termly' },
        { name: 'Bus', category: 'transport', amountPaise: 950_000, frequency: 'termly' },
      ],
    },
  ],
  routeFees: [route3()],
  oneTimeHeads: [{ id: U(40), name: 'Admission fee', amountPaise: 1_000_000, refundable: false, note: 'Once' }],
  siblingRule: null,
  accounts: { generated: 0, enrolled: 0 },
  ...over,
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
    currentRole: role === 'accountant' ? 'accountant' : 'admin',
    currentUser: { id: userId, name: 'Someone', title: '', kind: 'staff' },
    permissions: null,
  })
}

const load = (s: ApiFeeSetup = setup()) => loadFeeSetup(createFeesApi(stubClient({ 'GET /v1/fees/setup': () => s }).client))

beforeEach(() => {
  useFeesCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
})

describe('the fee-setup selectors', () => {
  it('read the mock store in a dev-switcher session, whatever the cache holds', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    useSession.setState({ source: 'mock' })
    expect(getFeeSetupClasses()).toEqual(mockFeeSetup.map((f) => f.className))
    expect(getFeeSetup('10')?.heads.map((h) => h.amount)).toEqual(mockFeeSetup.find((f) => f.className === '10')!.heads.map((h) => h.amount))
    expect(getOneTimeFees()).toEqual(mockOneTimeFees)
    expect(getPreviousFeeYear()).toBe('2025-26')
    expect(getFeeInstalmentPlan('10').map((i) => i.dueDate)).toEqual(['2026-06-10', '2026-07-10', '2026-09-15'])
    expect(getRouteFees()).toHaveLength(6)
  })

  it('read the API’s setup in an API session, in rupees, with transport as bus-only', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    expect(getFeeSetupClasses()).toEqual(['3', '10'])
    expect(getFeeSetup('10')?.heads).toEqual([
      { name: 'Tuition', amount: 40_000, frequency: 'termly' },
      { name: 'Transport', amount: 10_000, frequency: 'termly', busOnly: true },
      { name: 'Activities', amount: 5_000.5, frequency: 'termly' },
      { name: 'Exam', amount: 5_000, frequency: 'termly' },
    ])
    expect(getFeeSetup('3')?.heads).toEqual([])
    expect(getFeeInstalmentPlan('10').map((i) => i.name)).toEqual(['Term 1', 'Term 2', 'Term 3'])
    expect(getFeeInstalmentPlan('3')).toEqual([])
    expect(getPreviousYearHeads('10')).toEqual([
      { name: 'Tuition', amount: 37_500 },
      { name: 'Bus', amount: 9_500 },
    ])
    expect(getPreviousFeeYear()).toBe('2025-26')
    expect(getOneTimeFees()).toEqual([{ name: 'Admission fee', amount: 10_000, refundable: false, note: 'Once' }])
  })

  it('the demo school’s routes are the mock’s routes (stops and all); a real school’s are its own', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    const [demo] = getRouteFees()
    expect(demo).toMatchObject({ amount: 10_000, students: 12, route: { id: 'rt-3' } })
    expect(demo!.route.stops.length).toBeGreaterThan(0)

    signInServer('accountant', U(99), 'real-school')
    useFeesCache.getState().reset()
    await load()
    expect(getRouteFees()).toEqual([
      { route: { id: U(30), name: 'Route 3', area: 'Jayanagar', vehicleNo: '', stops: [] }, amount: 10_000, students: 12 },
    ])
  })

  it('a real school sees nothing before the load answers (never the demo’s fees); the demo falls back to the mock', () => {
    signInServer('accountant', U(99), 'real-school')
    expect(getFeeSetupClasses()).toEqual([])
    expect(getFeeSetup('10')).toBeUndefined()
    expect(getRouteFees()).toEqual([])
    expect(getOneTimeFees()).toEqual([])
    expect(getPreviousYearHeads('10')).toEqual([])
    expect(getPreviousFeeYear()).toBeNull()
    expect(getFeeInstalmentPlan('10')).toEqual([])
    signInServer('accountant', 'stf-shalini')
    expect(getFeeSetupClasses()).toEqual(mockFeeSetup.map((f) => f.className))
  })
})

describe('the fee-setup actions', () => {
  it('updateFeeHead sends every head (categories kept), in paise, on the cached version, and caches the answer', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    const client = new QueryClient()
    let sent: FeeStructureBody | undefined
    const { client: api, calls } = stubClient({
      [`PUT /v1/fees/structures/${U(10)}`]: (body) => {
        sent = body as FeeStructureBody
        return class10(2, 4_250_000)
      },
    })
    const invalidated: unknown[] = []
    client.invalidateQueries = (async (filters?: { queryKey?: unknown }) => void invalidated.push(filters?.queryKey)) as QueryClient['invalidateQueries']
    await apiActions(createFeesApi(api), client).updateFeeHead('10', 0, { amount: 42_500.5 })
    expect(calls).toHaveLength(1)
    expect(sent).toEqual({
      baseVersion: 1,
      heads: [
        { name: 'Tuition', category: 'tuition', amountPaise: 4_250_050, frequency: 'termly' },
        { name: 'Transport', category: 'transport', amountPaise: 1_000_000, frequency: 'termly' },
        { name: 'Activities', category: 'other', amountPaise: 500_050, frequency: 'termly' },
        { name: 'Exam', category: 'other', amountPaise: 500_000, frequency: 'termly' },
      ],
    })
    expect(getFeeSetup('10')?.heads[0]!.amount).toBe(42_500)
    expect(invalidated).toEqual([feesKeys.all])
  })

  it('setFeeHeads (copy from previous year) maps categories by name and says where it was copied from', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    let sent: FeeStructureBody | undefined
    const { client: api } = stubClient({
      [`PUT /v1/fees/structures/${U(10)}`]: (body) => {
        sent = body as FeeStructureBody
        return class10(2)
      },
    })
    await apiActions(createFeesApi(api), new QueryClient()).setFeeHeads(
      '10',
      [
        { name: 'Tuition', amount: 37_500, frequency: 'termly' },
        { name: 'Bus', amount: 9_500, frequency: 'termly' },
        { name: 'Sports', amount: 1_000, frequency: 'annual' },
      ],
      { copiedFrom: '2025-26' },
    )
    expect(sent).toEqual({
      baseVersion: 1,
      copiedFrom: '2025-26',
      heads: [
        { name: 'Tuition', category: 'tuition', amountPaise: 3_750_000, frequency: 'termly' },
        { name: 'Bus', category: 'transport', amountPaise: 950_000, frequency: 'termly' },
        { name: 'Sports', category: 'other', amountPaise: 100_000, frequency: 'annual' },
      ],
    })
  })

  it('a class’s first structure takes the school’s term dates from another class', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    let sent: FeeStructureBody | undefined
    const { client: api } = stubClient({
      [`PUT /v1/fees/structures/${U(3)}`]: (body) => {
        sent = body as FeeStructureBody
        return { ...class10(1), classId: U(3), className: '3', sortOrder: 3 }
      },
    })
    await apiActions(createFeesApi(api), new QueryClient()).setFeeHeads('3', [{ name: 'Tuition', amount: 28_000, frequency: 'termly' }])
    expect(sent?.baseVersion).toBeNull()
    expect(sent?.instalments?.map((i) => i.dueDate)).toEqual(['2026-06-10', '2026-07-10', '2026-09-15'])
  })

  it('a 409 (someone saved first) reloads the setup and reaches the screen', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    const client = new QueryClient()
    const invalidated: unknown[] = []
    client.invalidateQueries = (async (filters?: { queryKey?: unknown }) => void invalidated.push(filters?.queryKey)) as QueryClient['invalidateQueries']
    const { client: api } = stubClient({
      [`PUT /v1/fees/structures/${U(10)}`]: () => {
        throw new ApiError({ code: 'conflict', status: 409, message: 'Someone changed this structure just now.' })
      },
    })
    await expect(apiActions(createFeesApi(api), client).updateFeeHead('10', 1, { amount: 11_000 })).rejects.toMatchObject({ status: 409 })
    expect(invalidated).toEqual([feesKeys.all])
    expect(getFeeSetup('10')?.heads[1]!.amount).toBe(10_000)
  })

  it('updateRouteFee sends the API id for the demo’s route key, in paise', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    const { client: api, calls } = stubClient({ [`PUT /v1/fees/route-fees/${U(30)}`]: () => route3(1_150_000) })
    await apiActions(createFeesApi(api), new QueryClient()).updateRouteFee('rt-3', 11_500)
    expect(calls[0]!.body).toEqual({ amountPaise: 1_150_000 })
    expect(getRouteFees()[0]!.amount).toBe(11_500)
    await expect(apiActions(createFeesApi(api), new QueryClient()).updateRouteFee('rt-9', 1)).rejects.toThrow()
  })

  it('setInstalmentPlan saves a new version with the heads unchanged; for a class with no structure it waits for the first head', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    const bodies: Record<string, FeeStructureBody> = {}
    const { client: api } = stubClient({
      [`PUT /v1/fees/structures/${U(10)}`]: (body) => {
        bodies.ten = body as FeeStructureBody
        return class10(2)
      },
      [`PUT /v1/fees/structures/${U(3)}`]: (body) => {
        bodies.three = body as FeeStructureBody
        return { ...class10(1), classId: U(3), className: '3', sortOrder: 3 }
      },
    })
    const actions = apiActions(createFeesApi(api), new QueryClient())
    const plan = [
      { name: 'Term 1', dueDate: '2026-06-15' },
      { name: 'Term 2', dueDate: '2026-11-15' },
    ]
    expect(await actions.setInstalmentPlan('10', plan)).toBe('saved')
    expect(bodies.ten).toMatchObject({ baseVersion: 1, instalments: [{ seq: 1, ...plan[0] }, { seq: 2, ...plan[1] }] })
    expect(bodies.ten!.heads).toHaveLength(4)
    // Class 3 has no structure: the plan waits (shown on the tab), then goes with the first head.
    expect(await actions.setInstalmentPlan('3', plan)).toBe('draft')
    expect(getFeeInstalmentPlan('3')).toEqual(plan)
    await actions.setFeeHeads('3', [{ name: 'Tuition', amount: 28_000, frequency: 'termly' }])
    expect(bodies.three?.instalments?.map((i) => i.dueDate)).toEqual(['2026-06-15', '2026-11-15'])
  })

  it('generateFeeAccounts posts for the whole school and reloads the setup', async () => {
    signInServer('accountant', 'stf-shalini')
    await load()
    const client = new QueryClient()
    const invalidated: unknown[] = []
    client.invalidateQueries = (async (filters?: { queryKey?: unknown }) => void invalidated.push(filters?.queryKey)) as QueryClient['invalidateQueries']
    const result = { created: 3, existing: 1, siblingDiscounts: 0, missingStructure: ['3'] }
    const { client: api, calls } = stubClient({ 'POST /v1/fees/accounts/generate': () => result })
    expect(await apiActions(createFeesApi(api), client).generateFeeAccounts()).toEqual(result)
    expect(calls).toEqual([{ method: 'POST', path: '/v1/fees/accounts/generate', body: {} }])
    expect(invalidated).toEqual([feesKeys.all])
  })

  it('the mock session runs the store actions', async () => {
    useSession.setState({ source: 'mock', currentRole: 'accountant' })
    const { feeActions } = await import('@/data/fees/actions')
    await feeActions('mock').updateFeeHead('10', 0, { amount: 41_000 })
    expect(getFeeSetup('10')?.heads[0]!.amount).toBe(41_000)
  })
})

describe('the fees cache', () => {
  it('clears on a session change', async () => {
    clearCachesOnSessionChange()
    signInServer('accountant', 'stf-shalini')
    await load()
    expect(useFeesCache.getState().setup).not.toBeNull()
    signInServer('admin', 'stf-ramesh')
    expect(useFeesCache.getState().setup).toBeNull()
  })
})
