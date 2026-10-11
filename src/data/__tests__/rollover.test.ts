// Prompt 34's year data layer: the school's years and the year in view (the session's choice, the API client's
// X-Academic-Year header, both caches emptied on a change), and the rollover wizard's loaders, pure rules and writes
// (bodies sent, decisions in calls of 500, the plan and the years marked stale, a commit ending like a session
// change). A mock session fetches and writes nothing. The API client is a stub.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiAcademicYears, ApiPlanStudent, ApiRolloverCommit, ApiRolloverPlan, ApiRolloverStatus, ApiRolloverSummary, ApiYear } from '@shared/rollover'
import { ApiError, createApiClient, selectedYear, setSelectedYear, type ApiClient } from '@/lib/api'
import { usePeopleCache } from '@/store/peopleCache'
import { useFeesCache } from '@/store/feesCache'
import { ROLE_PROFILES, useSession } from '@/store/session'
import { queryClient, reloadAllData } from '@/data/queryClient'
import { createYearsApi } from '@/data/years/api'
import { loadYears, resolveViewYear, yearsKeys } from '@/data/years/loaders'
import { headerYearOf, installYearHeader, refusedForYear, selectYear } from '@/data/years/select'
import { createRolloverApi, type PrepareResult } from '@/data/rollover/api'
import { apiActions, rolloverActions, type Decision } from '@/data/rollover/actions'
import { isNotPrepared, loadRolloverPlan, loadRolloverStatus, rolloverKeys } from '@/data/rollover/loaders'
import {
  canDecide,
  chunk,
  commitBlockedBy,
  commitRefusal,
  daysOfHalfDays,
  DECISIONS_PER_CALL,
  outcomeText,
  sectionChoices,
  targetClassName,
  warningCodes,
} from '@/data/rollover/read'

const U = (n: number) => `0199f000-0000-7000-8000-${String(n).padStart(12, '0')}`
const HASH = 'a'.repeat(64)

const year = (label: string, state: ApiYear['state'], n: number): ApiYear => ({ id: U(n), label, startsOn: `${label.slice(0, 4)}-04-01`, endsOn: `${Number(label.slice(0, 4)) + 1}-03-31`, state })
const YEARS: ApiAcademicYears = { years: [year('2027-28', 'upcoming', 3), year('2026-27', 'current', 2), year('2025-26', 'archived', 1)], current: '2026-27' }

const SUMMARY: ApiRolloverSummary = {
  students: 160,
  promoted: 118,
  detained: 1,
  graduated: 40,
  left: 1,
  placed: 0,
  feeAccounts: 121,
  carriedAccounts: 14,
  duesPaise: 23_300_000,
  creditPaise: 150_000,
  riders: 37,
  leaveEntries: 60,
  leaveHalfDays: 415,
}

const STATUS: ApiRolloverStatus = {
  fromYear: year('2026-27', 'current', 2),
  toYear: { id: null, label: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' },
  status: 'none',
  opensOn: '2027-03-31',
  today: '2026-10-11',
  prepared: null,
  last: null,
}

const student = (over: Partial<ApiPlanStudent> = {}): ApiPlanStudent => ({
  studentId: U(100),
  admissionNo: 'APS-2018-0001',
  name: 'Aarav Rao',
  fromSectionId: U(20),
  fromLabel: '9-B',
  fromClassName: '9',
  action: 'promote',
  toSectionId: U(31),
  toLabel: '10-B',
  toClassName: '10',
  rollNo: 1,
  exception: false,
  problem: null,
  carryPaise: 0,
  ...over,
})

const plan = (over: Partial<ApiRolloverPlan> = {}): ApiRolloverPlan => ({
  fromYear: '2026-27',
  toYear: '2027-28',
  planHash: HASH,
  classes: [
    { classId: U(9), className: '9', toClassName: '10', students: 40, promote: 39, detain: 1, graduate: 0, leave: 0, placed: 0 },
    { classId: U(10), className: '10', toClassName: null, students: 40, promote: 0, detain: 0, graduate: 40, leave: 0, placed: 0 },
  ],
  students: [student()],
  sections: [
    { id: U(30), label: '10-A', className: '10' },
    { id: U(31), label: '10-B', className: '10' },
    { id: U(21), label: '9-B', className: '9' },
  ],
  totals: { students: 80, promote: 39, detain: 1, graduate: 40, leave: 0, placed: 0, unplaced: 0, carriedAccounts: 14, duesPaise: 23_300_000, creditPaise: 150_000 },
  fees: { accounts: 40, carryOnlyAccounts: 2, classes: [{ className: '10', accounts: 40, hasStructure: true, annualPaise: 6_000_000 }], riders: 12 },
  leave: { staff: 20, types: [{ typeCode: 'EL', staff: 20, halfDays: 415 }] },
  preflight: { blockers: [], warnings: [] },
  ...over,
})

type Call = { method: string; path: string; body?: unknown; options?: unknown }

/** A stub ApiClient: answers by method and path, records every call with its body and options. */
function stubClient(routes: Record<string, (body: unknown) => unknown>) {
  const calls: Call[] = []
  const handle = (method: string) => async (path: string, bodyOrOptions?: unknown, maybeOptions?: unknown) => {
    const read = method === 'GET' || method === 'DELETE'
    const body = read ? undefined : bodyOrOptions
    calls.push({ method, path, body, options: read ? bodyOrOptions : maybeOptions })
    const route = routes[`${method} ${path}`]
    if (!route) throw new ApiError({ code: 'not_found', status: 404, message: `no stub for ${method} ${path}` })
    return route(body)
  }
  const client = { get: handle('GET'), post: handle('POST'), put: handle('PUT'), patch: handle('PATCH'), delete: handle('DELETE') } as unknown as ApiClient
  return { client, calls }
}

function signIn(role: 'admin' | 'principal' = 'admin') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'Greenfield School', subdomain: 'greenfield' },
    currentRole: role,
    currentUser: { id: U(900), name: 'Office Admin', title: '', kind: 'staff' },
    permissions: null,
    viewYear: null,
  })
}

beforeEach(() => {
  setSelectedYear(null)
  usePeopleCache.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null, viewYear: null })
  setSelectedYear(null)
  vi.restoreAllMocks()
})

// ── The school's years and the year in view ──────────────────────────────────────────────────────────────────────

describe('academic years', () => {
  it("lists the school's years without the year header, whatever year is in view", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(YEARS), { status: 200, headers: { 'content-type': 'application/json' } }))
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, year: () => '2025-26' })
    expect(await loadYears(createYearsApi(client))).toEqual(YEARS)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/academic-years')
    expect(new Headers(init.headers).get('x-academic-year')).toBeNull()
  })

  it('reads a stored choice as a year only when the school has it and it is not the current one', () => {
    expect(resolveViewYear(YEARS, '2025-26')?.state).toBe('archived')
    expect(resolveViewYear(YEARS, '2027-28')?.state).toBe('upcoming')
    expect(resolveViewYear(YEARS, null)).toBeNull()
    // The current year, a year the school doesn't have, and a year that has since become current.
    expect(resolveViewYear(YEARS, '2026-27')).toBeNull()
    expect(resolveViewYear(YEARS, '2019-20')).toBeNull()
    expect(resolveViewYear({ years: [year('2027-28', 'current', 3), year('2026-27', 'archived', 2)], current: '2027-28' }, '2027-28')).toBeNull()
  })

  it('choosing a year stores it, moves the header and empties both caches; the list of years stays', () => {
    signIn()
    const generation = usePeopleCache.getState().generation
    const feesGeneration = useFeesCache.getState().generation
    queryClient.setQueryData(['people', 'students'], ['someone'])
    queryClient.setQueryData(yearsKeys.list, YEARS)

    selectYear('2025-26')
    expect(useSession.getState().viewYear).toBe('2025-26')
    expect(selectedYear()).toBe('2025-26')
    expect(usePeopleCache.getState().generation).toBe(generation + 1)
    expect(useFeesCache.getState().generation).toBe(feesGeneration + 1)
    expect(queryClient.getQueryData(['people', 'students'])).toBeUndefined()
    expect(queryClient.getQueryData(yearsKeys.list)).toEqual(YEARS)

    // The same year again changes nothing (no second reload).
    selectYear('2025-26')
    expect(usePeopleCache.getState().generation).toBe(generation + 1)

    selectYear(null)
    expect(useSession.getState().viewYear).toBeNull()
    expect(selectedYear()).toBeNull()
    expect(usePeopleCache.getState().generation).toBe(generation + 2)
  })

  it('sends the chosen year with every call of the app client, and none once back on the current year', async () => {
    signIn()
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch })
    const sent = () => (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => new Headers(init.headers).get('x-academic-year'))
    await client.get('/v1/students')
    selectYear('2025-26')
    await client.get('/v1/students')
    await client.patch('/v1/students/x', { house: 'Ganga' })
    selectYear(null)
    await client.get('/v1/students')
    expect(sent()).toEqual([null, '2025-26', '2025-26', null])
  })

  it('a role shown only the current year falls back to it; a refusal while another year is in view rechecks the years', () => {
    const own: ApiAcademicYears = { years: [year('2026-27', 'current', 2)], current: '2026-27' }
    expect(resolveViewYear(own, '2025-26')).toBeNull()
    expect(refusedForYear(new ApiError({ code: 'forbidden', status: 403, message: 'Other years are for the office.' }))).toBe(true)
    expect(refusedForYear(new ApiError({ code: 'not_found', status: 404, message: 'No such year.' }))).toBe(true)
    expect(refusedForYear(new ApiError({ code: 'conflict', status: 409, message: 'x', details: { reason: 'year_not_started' } }))).toBe(false)
  })

  it('never looks at another year in a mock session', () => {
    useSession.getState().signInAs('admin')
    const generation = usePeopleCache.getState().generation
    selectYear('2025-26')
    expect(useSession.getState().viewYear).toBeNull()
    expect(selectedYear()).toBeNull()
    expect(usePeopleCache.getState().generation).toBe(generation)
    expect(headerYearOf({ source: 'mock', viewYear: '2025-26' })).toBeNull()
    expect(headerYearOf({ source: 'server', viewYear: '2025-26' })).toBe('2025-26')
  })

  it('follows the session: a reload restores the choice, a sign-out or another role clears it', () => {
    signIn()
    useSession.setState({ viewYear: '2025-26' })
    installYearHeader()
    expect(selectedYear()).toBe('2025-26')

    useSession.getState().signOut()
    expect(useSession.getState().viewYear).toBeNull()
    expect(selectedYear()).toBeNull()

    signIn()
    useSession.setState({ viewYear: '2025-26' })
    expect(selectedYear()).toBe('2025-26')
    // The dev switcher.
    useSession.getState().signInAs('teacher')
    expect(useSession.getState().viewYear).toBeNull()
    expect(selectedYear()).toBeNull()
  })

  it('keeps the choice for the same person, role and school, and drops it for another role', () => {
    const me = (activeRole: 'admin' | 'principal') => ({
      user: { id: U(900), name: 'Office Admin', phone: null, email: 'a@b.in' },
      school: { name: 'Greenfield School', subdomain: 'greenfield' },
      roles: [],
      activeRole,
      staff: { id: U(901), employeeId: 'E-1', name: 'Office Admin', designation: null },
      children: [],
      permissions: null as never,
      session: { method: 'password' as const, expiresAt: '', idleExpiresAt: '' },
    })
    useSession.getState().applyServerSession(me('admin'))
    useSession.getState().setViewYear('2025-26')
    useSession.getState().applyServerSession(me('admin'))
    expect(useSession.getState().viewYear).toBe('2025-26')
    useSession.getState().applyServerSession(me('principal'))
    expect(useSession.getState().viewYear).toBeNull()
    expect(ROLE_PROFILES.admin.home).toBe('/admin')
  })

  it('reloadAllData empties the module caches and every query but the list of years', () => {
    queryClient.setQueryData(rolloverKeys.status, STATUS)
    queryClient.setQueryData(yearsKeys.list, YEARS)
    const generation = usePeopleCache.getState().generation
    reloadAllData()
    expect(queryClient.getQueryData(rolloverKeys.status)).toBeUndefined()
    expect(queryClient.getQueryData(yearsKeys.list)).toEqual(YEARS)
    expect(usePeopleCache.getState().generation).toBe(generation + 1)
  })
})

// ── Rollover: calls and loaders ──────────────────────────────────────────────────────────────────────────────────

describe('rollover loaders', () => {
  it('asks for the current year whatever year is in view (no year header on any rollover call)', async () => {
    const stub = stubClient({
      'GET /v1/rollover': () => STATUS,
      'GET /v1/rollover/plan': () => plan(),
      'POST /v1/rollover/prepare': () => ({ status: STATUS }),
      'POST /v1/rollover/fee-structures/copy': () => ({ copied: [] }),
      'PUT /v1/rollover/decisions': () => ({ changed: 0 }),
      'POST /v1/rollover/commit': () => ({ committed: true, fromYear: '2026-27', toYear: '2027-28', summary: SUMMARY }),
    })
    const api = createRolloverApi(stub.client)
    await api.status()
    await api.plan()
    await api.prepare({ copyTimetable: true }, 'k1')
    await api.copyFeeStructures('k2')
    await api.saveDecisions({ decisions: [] }, 'k3')
    await api.commit({ planHash: HASH, confirm: '2027-28', acknowledged: [] }, 'k4')
    expect(stub.calls.map((c) => (c.options as { currentYear?: boolean }).currentYear)).toEqual([true, true, true, true, true, true])
    expect(stub.calls.slice(2).map((c) => (c.options as { idempotencyKey?: string }).idempotencyKey)).toEqual(['k1', 'k2', 'k3', 'k4'])
  })

  it('loads the status, and nothing for a role the API refuses', async () => {
    expect(await loadRolloverStatus(createRolloverApi(stubClient({ 'GET /v1/rollover': () => STATUS }).client))).toEqual(STATUS)
    const refused = stubClient({
      'GET /v1/rollover': () => {
        throw new ApiError({ code: 'forbidden', status: 403, message: 'no' })
      },
    })
    expect(await loadRolloverStatus(createRolloverApi(refused.client))).toBeNull()
  })

  it('loads no plan until the next year has been made ready, and fails on a real failure', async () => {
    const notPrepared = new ApiError({ code: 'conflict', status: 409, message: 'Make the next year ready first.', details: { reason: 'not_prepared' } })
    expect(isNotPrepared(notPrepared)).toBe(true)
    expect(isNotPrepared(new ApiError({ code: 'conflict', status: 409, message: 'x', details: { reason: 'dues' } }))).toBe(false)
    const early = stubClient({
      'GET /v1/rollover/plan': () => {
        throw notPrepared
      },
    })
    expect(await loadRolloverPlan(createRolloverApi(early.client))).toBeNull()
    expect((await loadRolloverPlan(createRolloverApi(stubClient({ 'GET /v1/rollover/plan': () => plan() }).client)))?.planHash).toBe(HASH)
    const broken = stubClient({
      'GET /v1/rollover/plan': () => {
        throw new ApiError({ code: 'internal_error', status: 500, message: 'boom' })
      },
    })
    await expect(loadRolloverPlan(createRolloverApi(broken.client))).rejects.toMatchObject({ status: 500 })
  })
})

// ── Rollover: pure rules ─────────────────────────────────────────────────────────────────────────────────────────

describe('rollover rules', () => {
  it('splits decisions into calls of 500', () => {
    expect(DECISIONS_PER_CALL).toBe(500)
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 2)).toEqual([])
    expect(daysOfHalfDays(415)).toBe('207.5')
    expect(daysOfHalfDays(20)).toBe('10')
  })

  it("offers the sections of the class a decision puts the student in, by the plan's class names", () => {
    const p = plan()
    expect(targetClassName(p, student(), 'promote')).toBe('10')
    expect(targetClassName(p, student(), 'detain')).toBe('9')
    expect(targetClassName(p, student(), 'leave')).toBeNull()
    // The last class promotes to nothing: they graduate.
    const last = student({ fromLabel: '10-A', fromClassName: '10', action: 'graduate', toClassName: null, toLabel: null })
    expect(targetClassName(p, last, 'promote')).toBeNull()
    expect(targetClassName(p, last, 'detain')).toBe('10')
    // A detained row put back on the usual path: the class after theirs, from the plan (its own toClassName is 9).
    expect(targetClassName(p, student({ action: 'detain', toClassName: '9' }), 'promote')).toBe('10')
    // A class name with a hyphen is taken as the API names it, never cut from the label.
    expect(targetClassName(p, student({ fromLabel: 'Pre-KG-A', fromClassName: 'Pre-KG' }), 'detain')).toBe('Pre-KG')
    expect(sectionChoices(p, student(), 'promote').map((s) => s.label)).toEqual(['10-A', '10-B'])
    expect(sectionChoices(p, student(), 'detain').map((s) => s.label)).toEqual(['9-B'])
    expect(sectionChoices(p, last, 'promote')).toEqual([])
    expect(canDecide(student({ action: 'placed' }))).toBe(false)
    expect(canDecide(student({ action: 'graduate' }))).toBe(true)
  })

  it('says in words what happens to a student', () => {
    expect(outcomeText(student())).toBe('10-B')
    expect(outcomeText(student({ action: 'graduate', toLabel: null }))).toMatch(/Graduates/)
    expect(outcomeText(student({ action: 'leave', toLabel: null }))).toMatch(/Leaves the school/)
    expect(outcomeText(student({ action: 'placed', toLabel: '10-A' }))).toBe('Already placed in 10-A for the new year')
    expect(outcomeText(student({ action: 'detain', toLabel: '9-B' }))).toBe('Stays in class: 9-B')
    expect(outcomeText(student({ toLabel: null, toSectionId: null, problem: 'no_section' }))).toBe('No section for them in the new year')
  })

  it('holds the commit until nothing blocks and every warning is ticked', () => {
    const check = (code: string) => ({ code, title: code, detail: '', count: 1, items: [] })
    const clear = plan()
    expect(commitBlockedBy(clear, new Set())).toBeNull()
    const blocked = plan({ preflight: { blockers: [check('no_fee_structure') as never], warnings: [] } })
    expect(commitBlockedBy(blocked, new Set())).toMatch(/One check/)
    const warned = plan({ preflight: { blockers: [], warnings: [check('leave_pending') as never, check('payroll_open') as never] } })
    expect(warningCodes(warned)).toEqual(['leave_pending', 'payroll_open'])
    expect(commitBlockedBy(warned, new Set(['leave_pending']))).toMatch(/One warning/)
    expect(commitBlockedBy(warned, new Set())).toMatch(/2 warnings/)
    expect(commitBlockedBy(warned, new Set(['leave_pending', 'payroll_open']))).toBeNull()
  })

  it('reads what a refused commit said', () => {
    expect(commitRefusal(new ApiError({ code: 'plan_changed', status: 409, message: 'Records changed.' }))).toEqual({ kind: 'plan_changed', message: 'Records changed.' })
    const blocked = commitRefusal(
      new ApiError({
        code: 'rollover_blocked',
        status: 409,
        message: 'The rollover is blocked.',
        details: { blockers: [{ code: 'counter_open', title: 'The fee counter is open', detail: 'Close the day.', count: 1, items: [] }], warnings: [], unacknowledged: ['leave_pending'] },
      }),
    )
    expect(blocked).toMatchObject({ kind: 'blocked', unacknowledged: ['leave_pending'] })
    expect(blocked?.kind === 'blocked' && blocked.blockers[0]?.title).toBe('The fee counter is open')
    // Details that aren't what the contract says don't break the dialog.
    expect(commitRefusal(new ApiError({ code: 'rollover_blocked', status: 409, message: 'x', details: { blockers: 'many' } }))).toMatchObject({ kind: 'blocked', blockers: [], unacknowledged: [] })
    expect(commitRefusal(new ApiError({ code: 'bad_request', status: 400, message: 'Type 2027-28 to confirm.' }))).toEqual({ kind: 'confirmation', message: 'Type 2027-28 to confirm.' })
    expect(commitRefusal(new ApiError({ code: 'forbidden', status: 403, message: 'no' }))).toBeNull()
    expect(commitRefusal(new Error('offline'))).toBeNull()
  })
})

// ── Rollover: writes ─────────────────────────────────────────────────────────────────────────────────────────────

describe('rollover actions', () => {
  function setup(routes: Record<string, (body: unknown) => unknown>) {
    signIn()
    const stub = stubClient(routes)
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const invalidated = () => invalidate.mock.calls.map(([filters]) => (filters as { queryKey: readonly unknown[] }).queryKey)
    const reload = vi.fn()
    return { ...stub, client, invalidated, reload, actions: apiActions(createRolloverApi(stub.client), client, reload) }
  }

  it('makes the next year ready: the status follows, the plan and the years are asked for again', async () => {
    const ready: ApiRolloverStatus = { ...STATUS, status: 'draft', toYear: { ...STATUS.toYear!, id: U(3) }, prepared: { sections: 32, timetableLessons: 0, feeStructures: 0, routeFees: 6 } }
    const result: PrepareResult = {
      fromYear: '2026-27',
      toYear: '2027-28',
      yearCreated: true,
      sectionsAdded: 32,
      timetableLessonsAdded: 0,
      subjectTeachersAdded: 0,
      routeFeesAdded: 6,
      oneTimeHeadsAdded: 3,
      concessionRulesAdded: 4,
      lateFeeRuleAdded: true,
      status: ready,
    }
    const { actions, calls, client, invalidated } = setup({ 'POST /v1/rollover/prepare': () => result })
    expect((await actions.prepare(false, { idempotencyKey: 'k-prepare' })).sectionsAdded).toBe(32)
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/rollover/prepare', body: { copyTimetable: false }, options: { idempotencyKey: 'k-prepare', currentYear: true } })
    expect(client.getQueryData(rolloverKeys.status)).toEqual(ready)
    expect(invalidated()).toEqual(expect.arrayContaining([rolloverKeys.plan, yearsKeys.all]))
  })

  it('copies the fee structures and reloads the plan', async () => {
    const { actions, calls, invalidated } = setup({ 'POST /v1/rollover/fee-structures/copy': () => ({ copied: ['9', '10'] }) })
    expect(await actions.copyFeeStructures()).toEqual(['9', '10'])
    expect(calls[0]?.body).toBeUndefined()
    expect(invalidated()).toEqual(expect.arrayContaining([rolloverKeys.plan, rolloverKeys.status]))
  })

  it('saves decisions 500 a call, the first under the form key, and reloads the plan', async () => {
    const { actions, calls, invalidated } = setup({ 'PUT /v1/rollover/decisions': (body) => ({ changed: (body as { decisions: Decision[] }).decisions.length }) })
    const decisions: Decision[] = Array.from({ length: 1_100 }, (_, i) => ({ studentId: U(1_000 + i), action: 'detain' as const }))
    expect(await actions.saveDecisions(decisions, { idempotencyKey: 'k-first' })).toBe(1_100)
    expect(calls.map((c) => (c.body as { decisions: Decision[] }).decisions.length)).toEqual([500, 500, 100])
    const keys = calls.map((c) => (c.options as { idempotencyKey: string }).idempotencyKey)
    expect(keys[0]).toBe('k-first')
    expect(new Set(keys).size).toBe(3)
    expect(invalidated()).toEqual([rolloverKeys.plan])
  })

  it('sends a section only when the office chose one, and nothing at all for no decisions', async () => {
    const { actions, calls, invalidated } = setup({ 'PUT /v1/rollover/decisions': () => ({ changed: 1 }) })
    expect(await actions.saveDecisions([])).toBe(0)
    expect(calls).toHaveLength(0)
    expect(invalidated()).toEqual([])
    await actions.saveDecisions([{ studentId: U(100), action: 'promote', toSectionId: null }])
    expect(calls[0]?.body).toEqual({ decisions: [{ studentId: U(100), action: 'promote', toSectionId: null }] })
  })

  it('reloads the plan even when a later call of a large save fails', async () => {
    let n = 0
    const { actions, invalidated } = setup({
      'PUT /v1/rollover/decisions': () => {
        if (++n === 2) throw new ApiError({ code: 'network_error', status: 0, message: 'offline' })
        return { changed: 500 }
      },
    })
    const decisions: Decision[] = Array.from({ length: 600 }, (_, i) => ({ studentId: U(2_000 + i), action: 'leave' as const }))
    await expect(actions.saveDecisions(decisions)).rejects.toMatchObject({ code: 'network_error' })
    expect(invalidated()).toEqual([rolloverKeys.plan])
  })

  it('commits the plan that was reviewed under the dialog key, then reloads everything', async () => {
    const done: ApiRolloverCommit = { committed: true, fromYear: '2026-27', toYear: '2027-28', summary: SUMMARY }
    const { actions, calls, invalidated, reload } = setup({ 'POST /v1/rollover/commit': () => done })
    const body = { planHash: HASH, confirm: '2027-28', acknowledged: ['leave_pending'] }
    expect(await actions.commit(body, { idempotencyKey: 'k-commit' })).toEqual(done)
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/rollover/commit', body, options: { idempotencyKey: 'k-commit', currentYear: true } })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(invalidated()).toEqual(expect.arrayContaining([yearsKeys.all, rolloverKeys.all]))
  })

  it('reloads everything too when the school had already been rolled over (nothing written)', async () => {
    const { actions, reload } = setup({ 'POST /v1/rollover/commit': () => ({ committed: false, fromYear: '2026-27', toYear: '2027-28', summary: SUMMARY }) })
    expect((await actions.commit({ planHash: HASH, confirm: '2027-28', acknowledged: [] })).committed).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('on a plan that moved, or a check that came up: the plan is loaded again and nothing else is touched', async () => {
    for (const code of ['plan_changed', 'rollover_blocked'] as const) {
      const { actions, invalidated, reload } = setup({
        'POST /v1/rollover/commit': () => {
          throw new ApiError({ code, status: 409, message: 'Not committed.' })
        },
      })
      await expect(actions.commit({ planHash: HASH, confirm: '2027-28', acknowledged: [] })).rejects.toMatchObject({ code })
      expect(reload).not.toHaveBeenCalled()
      expect(invalidated()).toEqual(expect.arrayContaining([rolloverKeys.plan, rolloverKeys.status]))
    }
  })

  it('leaves everything as it is when no answer came back (the dialog sends the same key again)', async () => {
    const { actions, invalidated, reload } = setup({
      'POST /v1/rollover/commit': () => {
        throw new ApiError({ code: 'network_error', status: 0, message: 'offline', idempotencyKey: 'k-commit' })
      },
    })
    await expect(actions.commit({ planHash: HASH, confirm: '2027-28', acknowledged: [] }, { idempotencyKey: 'k-commit' })).rejects.toMatchObject({ idempotencyKey: 'k-commit' })
    expect(reload).not.toHaveBeenCalled()
    expect(invalidated()).toEqual([])
  })

  it('after a commit the year in view is the current one and both caches are empty', async () => {
    signIn()
    selectYear('2025-26')
    queryClient.setQueryData(['people', 'students'], ['last year'])
    const generation = usePeopleCache.getState().generation
    const stub = stubClient({ 'POST /v1/rollover/commit': () => ({ committed: true, fromYear: '2026-27', toYear: '2027-28', summary: SUMMARY }) })
    // The real "after commit" (no injected reload).
    await apiActions(createRolloverApi(stub.client), queryClient).commit({ planHash: HASH, confirm: '2027-28', acknowledged: [] })
    expect(useSession.getState().viewYear).toBeNull()
    expect(selectedYear()).toBeNull()
    expect(usePeopleCache.getState().generation).toBe(generation + 1)
    expect(queryClient.getQueryData(['people', 'students'])).toBeUndefined()

    // And from the current year: still a full reload.
    queryClient.setQueryData(['fees', 'setup'], { stale: true })
    await apiActions(createRolloverApi(stub.client), queryClient).commit({ planHash: HASH, confirm: '2027-28', acknowledged: [] })
    expect(usePeopleCache.getState().generation).toBe(generation + 2)
    expect(queryClient.getQueryData(['fees', 'setup'])).toBeUndefined()
  })

  it('does nothing in a mock session', async () => {
    const actions = rolloverActions('mock')
    await expect(actions.prepare(true)).rejects.toThrow(/signed-in school/)
    await expect(actions.copyFeeStructures()).rejects.toThrow(/signed-in school/)
    await expect(actions.saveDecisions([{ studentId: U(1), action: 'detain' }])).rejects.toThrow(/signed-in school/)
    await expect(actions.commit({ planHash: HASH, confirm: '2027-28', acknowledged: [] })).rejects.toThrow(/signed-in school/)
  })
})
