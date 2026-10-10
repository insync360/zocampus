// Prompt 29's data layer: the '@/mock' selectors read the payroll cache in an API session (runs, registers, salary
// structures, payslips) and never the mock's, the demo school included; loaders fill it through the demo bridge and
// treat a refusal as empty; normalizers turn paise into rupees and half days into days; actions send the API's ids
// and bodies (a lock sends exactly the totals that were shown; a bank account number is never cached); and the cache
// clears on a session change. The API client is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiHrStaff } from '@shared/hr'
import {
  DEFAULT_SALARY_TEMPLATES,
  resolveStructure,
  type ApiBankAccount,
  type ApiPayrollRow,
  type ApiPayrollRun,
  type ApiPayrollRunDetail,
  type ApiPayrollRuns,
  type ApiPayslip,
  type ApiSalarySetup,
  type PayLine,
} from '@shared/payroll'
import { ApiError, type ApiClient } from '@/lib/api'
import { amountInWords } from '@/lib/format'
import {
  canSeeSalaries,
  getPayrollRows,
  getPayrollRun,
  getPayrollRuns,
  getPayslip,
  getPayslipsFor,
  getSalaryAssignment,
  getSalaryTemplates,
  getStaff,
  getStaffSalary,
  getStatutory,
  payrollNextEffective,
  payrollOpenMonth,
  payrollTotals,
  previewSalaryFor,
  staffHasBank,
} from '@/mock'
import { useDataStore } from '@/store/data'
import { useHrCache } from '@/store/hrCache'
import { usePayrollCache } from '@/store/payrollCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createPayrollApi } from '@/data/payroll/api'
import { apiActions, payrollActions } from '@/data/payroll/actions'
import { loadBankAccounts, loadMyPayslips, loadPayrollMonth, loadPayrollRuns, loadPayslip, loadSalarySetup, loadStaffPayslips, payrollKeys } from '@/data/payroll/loaders'
import { componentFrom, componentsFrom, componentsToApi, payslipFrom, rowFrom, runFrom, templateFrom } from '@/data/payroll/normalize'
import {
  cachedBank,
  cachedEffectiveMonths,
  cachedLatestLockedRun,
  cachedNotOnPayroll,
  cachedPayrollRun,
  formatPay,
  hasStructure,
  payrollRefused,
  payrollRowsLoaded,
  salarySetupLoaded,
  salarySetupRefused,
} from '@/data/payroll/read'
import { bridgeFor, identityBridge } from '@/data/people/bridge'

const U = (n: number) => `0199d000-0000-7000-8000-${String(n).padStart(12, '0')}`
const PRIYA: ApiHrStaff = { id: U(30), employeeId: 'APS-T-001', name: 'Priya Sharma', designation: 'Mathematics teacher', department: 'Mathematics' }
const NEHA: ApiHrStaff = { id: U(31), employeeId: 'APS-T-012', name: 'Neha Joshi', designation: 'English teacher', department: 'English' }
const TGT = DEFAULT_SALARY_TEMPLATES.find((t) => t.key === 'tgt')!
const rs = (rupees: number) => rupees * 100
const DIGEST = 'd'.repeat(64)

function signInServer(subdomain = 'aarambh', role: 'teacher' | 'admin' | 'principal' | 'accountant' = 'accountant') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role === 'teacher' ? 'teacher' : role,
    currentUser: { id: 'stf-shalini', name: 'Shalini Kamath', title: '', kind: 'staff' },
    permissions: null,
  })
}

const run = (over: Partial<ApiPayrollRun> = {}): ApiPayrollRun => ({
  id: U(100),
  month: '2026-09',
  status: 'calculated',
  origin: 'run',
  monthDays: 30,
  workingDays: 25,
  asOf: '2026-09-10',
  payDate: null,
  headcount: 2,
  // The sum of the two rows below (Priya ₹78,198 − ₹4,000; Neha ₹58,600 − ₹2,000): a run is the sum of its rows.
  grossPaise: rs(78_198 + 58_600),
  deductionsPaise: rs(4_000 + 2_000),
  netPaise: rs(74_198 + 56_600),
  digest: DIGEST,
  calculatedOn: '2026-09-10',
  calculatedByName: 'Shalini Kamath',
  lockedOn: null,
  lockedByName: null,
  publishedOn: null,
  publishedByName: null,
  ...over,
})

const line = (kind: PayLine['kind'], code: string, label: string, rupees: number, extra: Partial<PayLine> = {}): PayLine => ({ kind, code, label, amountPaise: rs(rupees), ...extra })

/** Priya with one day's loss of pay (₹72,948 net), as the server works it out. */
const priyaRow = (over: Partial<ApiPayrollRow> = {}): ApiPayrollRow => ({
  payslipId: U(200),
  staff: PRIYA,
  monthDays: 30,
  paidHalfDays: 58,
  lopHalfDays: 2,
  lopDays: [{ date: '2026-09-22', halfDays: 2, source: 'unpaid_leave' }],
  basicPaise: rs(50_267),
  allowancesPaise: rs(26_681),
  reimbursementsPaise: rs(1_250),
  grossPaise: rs(78_198),
  pfPaise: rs(1_800),
  esiPaise: 0,
  ptPaise: rs(200),
  tdsPaise: rs(2_000),
  otherPaise: 0,
  deductionsPaise: rs(4_000),
  netPaise: rs(74_198),
  earnings: [line('earning', 'basic', 'Basic', 50_267, { fullPaise: rs(52_000) }), line('earning', 'hra', 'HRA', 20_107), line('earning', 'claim', 'Reimbursement CLM-0036', 1_250)],
  deductions: [line('deduction', 'pf', 'Provident fund', 1_800), line('deduction', 'pt', 'Professional tax', 200), line('deduction', 'tds', 'TDS', 2_000)],
  exceptions: [],
  hasBank: true,
  ...over,
})

const nehaRow = (): ApiPayrollRow =>
  priyaRow({
    payslipId: U(201),
    staff: NEHA,
    paidHalfDays: 60,
    lopHalfDays: 0,
    lopDays: [],
    basicPaise: rs(38_000),
    allowancesPaise: rs(20_600),
    reimbursementsPaise: 0,
    grossPaise: rs(58_600),
    tdsPaise: 0,
    deductionsPaise: rs(2_000),
    netPaise: rs(56_600),
    earnings: [line('earning', 'basic', 'Basic', 38_000)],
    deductions: [line('deduction', 'pf', 'Provident fund', 1_800), line('deduction', 'pt', 'Professional tax', 200)],
    exceptions: [{ code: 'bank_missing', detail: 'No bank account on file: pay by cheque or cash.' }],
    hasBank: false,
  })

const detail = (over: Partial<ApiPayrollRun> = {}): ApiPayrollRunDetail => ({ run: run(over), rows: [priyaRow(), nehaRow()], notOnPayroll: [] })

const runsList = (runs: ApiPayrollRun[], nextMonth: string | null = null): ApiPayrollRuns => ({ today: '2026-09-10', currentMonth: '2026-09', nextMonth, runs })
const AUGUST = run({ id: U(99), month: '2026-08', status: 'published', origin: 'history', payDate: '2026-08-31', lockedOn: '2026-08-28', lockedByName: 'Shalini Kamath', publishedOn: '2026-08-29', netPaise: rs(21_12_400), headcount: 36 })

const structure = (basic: number, tds: number, effectiveMonth = '2026-04') => ({
  effectiveMonth,
  templateKey: 'tgt',
  basicPayPaise: rs(basic),
  tdsMonthlyPaise: rs(tds),
  ...resolveStructure(rs(basic), rs(tds), TGT.components),
})

const setup = (over: Partial<ApiSalarySetup> = {}): ApiSalarySetup => ({
  month: '2026-09',
  earliestEffectiveMonth: '2026-09',
  templates: DEFAULT_SALARY_TEMPLATES.map((t) => ({ ...t, effectiveMonth: '2000-01', scheduled: [] })),
  staff: [
    { staff: PRIYA, current: structure(52_000, 2_000), upcoming: null },
    { staff: NEHA, current: null, upcoming: null },
  ],
  ...over,
})

const payslip = (over: Partial<ApiPayslip> = {}): ApiPayslip => ({
  id: U(300),
  month: '2026-08',
  runStatus: 'published',
  staff: { ...PRIYA, joiningDate: '2014-06-02' },
  monthDays: 31,
  paidHalfDays: 62,
  lopHalfDays: 0,
  lopDays: [],
  earnings: [line('earning', 'basic', 'Basic', 52_000), line('earning', 'hra', 'HRA', 20_800), line('earning', 'da', 'DA', 5_200), line('earning', 'ta', 'Transport allowance', 1_600)],
  deductions: [line('deduction', 'pf', 'Provident fund', 1_800), line('deduction', 'pt', 'Professional tax', 200), line('deduction', 'tds', 'TDS', 2_000)],
  grossPaise: rs(79_600),
  deductionsPaise: rs(4_000),
  netPaise: rs(75_600),
  paidOn: '2026-08-31',
  bank: { bankName: 'HDFC Bank', accountLast4: '4821' },
  ...over,
})

const BANK: ApiBankAccount = { staffId: PRIYA.id, holderName: 'Priya Sharma', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', accountLast4: '4821', updatedOn: '2026-09-01', updatedByName: 'Shalini Kamath' }

/** A stub client: answers from `routes` by path suffix (a function gets the body); calls are recorded. */
function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string; query?: unknown }[] = []
  const answer = (path: string, body?: unknown) => {
    const hit = Object.entries(routes).find(([p]) => path.endsWith(p))
    if (!hit) throw new Error(`no stub for ${path}`)
    const value = typeof hit[1] === 'function' ? (hit[1] as (b: unknown) => unknown)(body) : hit[1]
    if (value instanceof Error) throw value
    return value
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
    postForFile: async (path: string, body?: unknown) => {
      calls.push({ method: 'FILE', path, body })
      return answer(path, body)
    },
  } as unknown as ApiClient
  return { api: createPayrollApi(client), calls }
}

const refusal = (status: number, reason?: string) => new ApiError({ code: status === 403 ? 'forbidden' : 'conflict', status, message: 'Refused by the server.', ...(reason ? { details: { reason } } : {}) })

/** A query client that only records what was invalidated. */
function recordingClient() {
  const invalidated: unknown[] = []
  const client = { invalidateQueries: async ({ queryKey }: { queryKey: unknown }) => void invalidated.push(queryKey) } as unknown as QueryClient
  return { client, invalidated }
}

beforeEach(() => {
  usePayrollCache.getState().reset()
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
  it('a run: none, draft and calculated are open; locked and published are processed; paise become rupees', () => {
    expect(runFrom(run())).toMatchObject({ month: '2026-09', status: 'open', apiStatus: 'calculated', apiId: U(100), net: 130_798, netPaise: rs(130_798), headcount: 2, workingDays: 25 })
    expect(runFrom(run({ status: 'draft' })).status).toBe('open')
    expect(runFrom(run({ id: null, status: 'none' }))).toMatchObject({ status: 'open', apiId: null, apiStatus: 'none' })
    const locked = runFrom(run({ status: 'locked', payDate: '2026-09-30', lockedOn: '2026-09-28', lockedByName: 'Shalini Kamath' }))
    expect(locked).toMatchObject({ status: 'processed', lockedOn: '2026-09-28', paidOn: '2026-09-30', lockedByName: 'Shalini Kamath' })
    // Payslips are "generated" only once published.
    expect(locked.payslipsOn).toBeUndefined()
    expect(runFrom(AUGUST)).toMatchObject({ status: 'processed', payslipsOn: '2026-08-29', origin: 'history' })
  })

  it('a register row: rupees, days from half days (a half day is 0.5), exception labels, the bridge', () => {
    const row = rowFrom(priyaRow({ lopHalfDays: 1, paidHalfDays: 59 }), bridgeFor('aarambh'))
    expect(row).toMatchObject({ staffId: 'stf-priya', daysPaid: 29.5, lopDays: 0.5, basic: 50_267, allowances: 26_681, reimbursements: 1_250, gross: 78_198, pf: 1_800, pt: 200, tds: 2_000, other: 0, net: 74_198 })
    expect(row).toMatchObject({ staffName: 'Priya Sharma', employeeId: 'APS-T-001', department: 'Mathematics', payslipId: U(200), hasBank: true })
    expect(rowFrom(nehaRow(), identityBridge)).toMatchObject({ staffId: NEHA.id, exceptions: ['Bank details missing'], hasBank: false })
    // The app's columns still add up.
    expect(row.basic + row.allowances + row.reimbursements).toBe(row.gross)
    expect(row.gross - row.pf - row.esi - row.pt - row.tds - row.other).toBe(row.net)
  })

  it('a payslip: its lines as named amounts in rupees, the masked account, the person as recorded', () => {
    const p = payslipFrom(payslip(), bridgeFor('aarambh'))
    expect(p).toMatchObject({ id: U(300), staffId: 'stf-priya', month: '2026-08', gross: 79_600, totalDeductions: 4_000, net: 75_600, paidOn: '2026-08-31', daysPaid: 31, lopDays: 0 })
    expect(p.earnings[0]).toEqual({ name: 'Basic', amount: 52_000 })
    expect(p.deductions.map((d) => d.name)).toEqual(['Provident fund', 'Professional tax', 'TDS'])
    expect(p.bank).toEqual({ bankName: 'HDFC Bank', accountLast4: '4821' })
    // Only the last four digits: nothing here could be an account number.
    expect(JSON.stringify(p.bank)).not.toMatch(/\d{5,}/)
  })

  it('a template’s components: basis points ↔ %, paise ↔ rupees, pay ↔ kind, and back with caps kept', () => {
    expect(componentFrom(TGT.components[0]!)).toEqual({ id: 'hra', name: 'HRA', kind: 'fixed', value: 40, unit: 'percent' })
    expect(componentFrom(TGT.components.find((c) => c.code === 'ta')!)).toMatchObject({ value: 1_600, unit: 'month' })
    expect(componentFrom(TGT.components.find((c) => c.code === 'sub')!)).toMatchObject({ kind: 'variable', value: 300, unit: 'day' })
    expect(componentFrom(TGT.components.find((c) => c.code === 'books')!)).toMatchObject({ kind: 'claim', value: 750, unit: 'cap' })
    expect(componentFrom(TGT.components.find((c) => c.code === 'pf')!)).toMatchObject({ deduction: true, value: 12, unit: 'percent', note: 'Up to ₹1,800 a month' })
    expect(componentFrom(TGT.components.find((c) => c.code === 'pt')!)).toMatchObject({ deduction: true, value: 200, note: 'When gross is ₹25,000 or more' })
    const app = componentsFrom(TGT.components)
    // Basic is the app's first row and never goes to the server.
    expect(app[0]).toMatchObject({ id: 'basic', unit: 'staff' })
    expect(componentsToApi(app, TGT.components)).toEqual(TGT.components)
    // A changed amount and a new component: its code comes from its name; the cap of PF stays.
    const edited = [...app.map((c) => (c.id === 'ta' ? { ...c, value: 2_000 } : c)), { id: 'new-9', name: 'Class teacher allowance', kind: 'fixed' as const, value: 1_500, unit: 'month' as const }]
    const sent = componentsToApi(edited, TGT.components)
    expect(sent.find((c) => c.code === 'ta')).toMatchObject({ value: rs(2_000) })
    expect(sent.find((c) => c.code === 'pf')).toMatchObject({ capPaise: rs(1_800), value: 1200 })
    expect(sent.at(-1)).toEqual({ code: 'class_teacher_allowa', name: 'Class teacher allowance', type: 'earning', pay: 'fixed', calc: 'amount', value: rs(1_500) })
    expect(sent.some((c) => c.code === 'basic')).toBe(false)
  })

  it('a template with what is scheduled', () => {
    const t = templateFrom({ ...TGT, effectiveMonth: '2000-01', scheduled: [{ effectiveMonth: '2026-10', summary: 'Transport ₹1,600 → ₹2,000', components: TGT.components, byName: 'Shalini Kamath', on: '2026-09-10' }] })
    expect(t).toMatchObject({ id: 'tgt', name: 'TGT', basicRange: [34_000, 55_000] })
    expect(t.changes).toEqual([expect.objectContaining({ effectiveFrom: '2026-10-01', summary: 'Transport ₹1,600 → ₹2,000', by: 'Shalini Kamath', on: '2026-09-10' })])
  })
})

describe('runs and the register', () => {
  it('the runs load: oldest first, with the month that can be run next listed as open', async () => {
    signInServer()
    const { api, calls } = stub({ '/payroll/runs': runsList([AUGUST], '2026-09') })
    expect(await loadPayrollRuns(api)).toBe(true)
    expect(calls).toEqual([{ method: 'GET', path: '/v1/payroll/runs', query: undefined }])
    expect(getPayrollRuns().map((r) => [r.month, r.status])).toEqual([
      ['2026-08', 'processed'],
      ['2026-09', 'open'],
    ])
    expect(payrollOpenMonth()).toBe('2026-09')
    expect(getPayrollRun('2026-09')).toMatchObject({ status: 'open' })
    expect(cachedPayrollRun('2026-09')).toMatchObject({ apiId: null, apiStatus: 'none' })
    expect(cachedLatestLockedRun()).toMatchObject({ month: '2026-08', net: 21_12_400, paidOn: '2026-08-31' })
  })

  it('a month’s register loads through the preview; the rows and totals are the server’s', async () => {
    signInServer()
    const { api, calls } = stub({ '/payroll/runs': runsList([AUGUST], '2026-09'), '/payroll/preview': detail({ id: null, status: 'none' }) })
    await loadPayrollRuns(api)
    expect(await loadPayrollMonth('2026-09', api)).toBe(2)
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/v1/payroll/preview', query: { month: '2026-09' } })
    const rows = getPayrollRows('2026-09')
    expect(rows.map((r) => [r.staffId, r.net, r.lopDays])).toEqual([
      ['stf-priya', 74_198, 1],
      ['stf-neha', 56_600, 0],
    ])
    expect(payrollTotals(rows)).toMatchObject({ headcount: 2, net: 130_798, reimbursements: 1_250 })
    // A preview is not a run: the month still has nothing stored.
    expect(cachedPayrollRun('2026-09')).toMatchObject({ apiId: null })
    // The register's own flag says whether an account is on file.
    expect(staffHasBank('stf-priya', rows[0])).toBe(true)
    expect(staffHasBank('stf-neha', rows[1])).toBe(false)
    // The staff a response names are known to getStaff.
    expect(getStaff('stf-priya')?.name).toBe('Priya Sharma')
  })

  it('a real school never gets the mock’s payroll: unloaded is empty, a refusal is empty and says so', async () => {
    signInServer('green-valley', 'principal')
    expect(getPayrollRuns()).toEqual([])
    expect(getPayrollRows('2026-09')).toEqual([])
    expect(getPayrollRows('2026-08')).toEqual([])
    expect(getPayslipsFor('stf-priya')).toEqual([])
    expect(getSalaryTemplates()).toEqual([])
    expect(getSalaryAssignment('stf-priya')).toEqual({})
    expect(getStaffSalary('stf-priya')).toEqual({ basic: 0, allowances: [], deductions: [] })
    expect(getStatutory('2026-09')).toMatchObject({ epfEmployee: 0, tds: 0, epfMembers: 0 })
    const { api } = stub({ '/payroll/runs': refusal(403), '/payroll/preview': refusal(403), '/payroll/structures': refusal(403), '/payroll/bank-accounts': refusal(403) })
    expect(await loadPayrollRuns(api)).toBe(false)
    expect(payrollRefused()).toBe(true)
    expect(await loadPayrollMonth('2026-09', api)).toBe(0)
    expect(await loadSalarySetup(api)).toBe(false)
    expect(await loadBankAccounts(api)).toBe(false)
    expect(getPayrollRuns()).toEqual([])
    expect(getPayrollRows('2026-09')).toEqual([])
    expect(cachedBank('stf-priya')).toBeUndefined()
  })

  it('a 403 later in the session clears what was cached: nothing of pay stays on screen once the rule is off', async () => {
    signInServer('green-valley', 'admin')
    const open = stub({
      '/payroll/runs': runsList([run()]),
      '/payroll/preview': detail(),
      '/payroll/structures': setup(),
      '/payroll/bank-accounts': { items: [BANK] },
      '/payroll/payslips': { items: [payslip()] },
      [`/payslips/${U(300)}`]: payslip(),
    }).api
    await loadPayrollRuns(open)
    await loadPayrollMonth('2026-09', open)
    await loadSalarySetup(open)
    await loadBankAccounts(open)
    await loadStaffPayslips(PRIYA.id, open)
    expect(getPayrollRows('2026-09')).toHaveLength(2)
    expect(payrollRowsLoaded('2026-09')).toBe(true)
    expect(salarySetupLoaded()).toBe(true)
    expect(hasStructure(PRIYA.id)).toBe(true)
    expect(getPayslip(U(300))).toBeDefined()
    expect(cachedBank(PRIYA.id)).toBeDefined()

    // "HM can see salaries" is switched off: every payroll read now answers 403.
    const shut = stub({
      '/payroll/runs': refusal(403),
      '/payroll/preview': refusal(403),
      '/payroll/structures': refusal(403),
      '/payroll/bank-accounts': refusal(403),
      '/payroll/payslips': refusal(403),
      [`/payslips/${U(300)}`]: refusal(403),
    }).api
    expect(await loadPayrollMonth('2026-09', shut)).toBe(0)
    expect(payrollRefused()).toBe(true)
    expect(getPayrollRows('2026-09')).toEqual([])
    expect(payrollRowsLoaded('2026-09')).toBe(false)
    expect(getPayrollRuns()).toEqual([])
    expect(await loadSalarySetup(shut)).toBe(false)
    expect(salarySetupRefused()).toBe(true)
    expect(salarySetupLoaded()).toBe(false)
    expect(getSalaryTemplates()).toEqual([])
    expect(hasStructure(PRIYA.id)).toBe(false)
    expect(await loadBankAccounts(shut)).toBe(false)
    expect(cachedBank(PRIYA.id)).toBeUndefined()
    // The print page's payslip, cached a moment ago, is gone too: it renders "nothing to print".
    expect(await loadPayslip(U(300), shut)).toBe(false)
    expect(getPayslip(U(300))).toBeUndefined()
    await loadPayslip(U(300), open)
    expect(await loadStaffPayslips(PRIYA.id, shut)).toBe(0)
    expect(getPayslipsFor(PRIYA.id)).toEqual([])
    // Nothing of a figure is left anywhere in the cache.
    const left = JSON.stringify(usePayrollCache.getState())
    expect(left).not.toContain('74198')
    expect(left).not.toContain('75600')
    expect(left).not.toContain('4821')
  })

  it('pay follows the salaries field rule of the session, not the role’s name', () => {
    const permissions = (salaries: boolean) => ({ scope: 'school' as const, modules: {}, fields: { salaries }, actions: [] })
    signInServer('green-valley', 'admin')
    // Nothing known of the rule yet: no pay.
    expect(canSeeSalaries('admin')).toBe(false)
    useSession.setState({ permissions: permissions(false) })
    expect(canSeeSalaries('admin')).toBe(false)
    expect(canSeeSalaries('accountant')).toBe(false)
    useSession.setState({ permissions: permissions(true) })
    expect(canSeeSalaries('admin')).toBe(true)
  })

  it('the demo school in an API session reads the API too, never the mock’s fixture', () => {
    signInServer('aarambh')
    expect(getPayrollRows('2026-08')).toEqual([])
    expect(getPayslipsFor('stf-priya')).toEqual([])
    expect(getPayslip('stf-priya-2026-08')).toBeUndefined()
  })

  it('a dev-switcher session reads the mock and ignores the cache', async () => {
    signInServer()
    const { api } = stub({ '/payroll/runs': runsList([run({ status: 'locked', payDate: '2026-09-30', lockedOn: '2026-09-28' })]) })
    await loadPayrollRuns(api)
    useSession.setState({ source: 'mock', serverRole: null, currentRole: 'accountant' })
    expect(getPayrollRuns().map((r) => r.month)).toEqual(['2026-07', '2026-08', '2026-09'])
    expect(getPayrollRun('2026-09')?.status).toBe('open')
    expect(getPayrollRows('2026-09')).toHaveLength(36)
    expect(getPayslipsFor('stf-priya').map((p) => p.net)).toEqual([75_600, 75_600])
    expect(payrollOpenMonth()).toBe('2026-09')
    expect(payrollNextEffective()).toBe('2026-10-01')
    expect(getSalaryTemplates().map((t) => t.id)).toEqual(['pgt', 'tgt', 'prt', 'office', 'support'])
    expect(getStaffSalary('stf-priya').basic).toBe(52_000)
    expect(staffHasBank('stf-priya')).toBe(true)
    expect(staffHasBank('stf-neha')).toBe(false)
  })
})

describe('salary structures', () => {
  it('the setup loads: templates in the app’s shape, each person’s structure, the earliest month a change can take', async () => {
    signInServer()
    const { api } = stub({ '/payroll/structures': setup() })
    expect(await loadSalarySetup(api)).toBe(true)
    expect(getSalaryTemplates().map((t) => t.id)).toEqual(['pgt', 'tgt', 'prt', 'office', 'support'])
    expect(getSalaryAssignment('stf-priya')).toEqual({ current: { staffId: 'stf-priya', templateId: 'tgt', effectiveFrom: '2026-04-01' } })
    expect(getSalaryAssignment('stf-neha')).toEqual({})
    // Priya's pay by her structure: gross ₹79,600, deductions ₹4,000.
    const pay = getStaffSalary('stf-priya')
    expect(pay.basic).toBe(52_000)
    expect(pay.allowances).toEqual([
      { name: 'HRA', amount: 20_800 },
      { name: 'DA', amount: 5_200 },
      { name: 'Transport allowance', amount: 1_600 },
    ])
    expect(pay.deductions.reduce((s, d) => s + d.amount, 0)).toBe(4_000)
    expect(payrollNextEffective()).toBe('2026-09-01')
    expect(cachedEffectiveMonths()).toEqual(['2026-09-01', '2026-10-01', '2026-11-01'])
    // A preview on another basic follows the server's rule (PF capped, PT from its threshold), with her own TDS.
    expect(previewSalaryFor('tgt', 40_000, 'stf-priya')).toMatchObject({ basic: 40_000, deductions: [{ name: 'Provident fund', amount: 1_800 }, { name: 'Professional tax', amount: 200 }, { name: 'TDS', amount: 2_000 }] })
    expect(previewSalaryFor('nope', 40_000)).toBeUndefined()
  })

  it('assigning sends the API’s staff id, the template’s key and the month; the answer goes in the cache', async () => {
    signInServer()
    const next = { staff: PRIYA, current: structure(52_000, 2_000), upcoming: { ...structure(52_000, 2_000, '2026-10'), templateKey: 'pgt' } }
    const { api, calls } = stub({ '/payroll/structures': setup(), [`/structures/${PRIYA.id}`]: { earliestEffectiveMonth: '2026-09', structure: next } })
    await loadSalarySetup(api)
    const { client, invalidated } = recordingClient()
    await apiActions(api, client).assignSalaryTemplate('stf-priya', 'pgt', '2026-10-01', 'key-1')
    expect(calls.at(-1)).toEqual({ method: 'PUT', path: `/v1/payroll/structures/${PRIYA.id}`, body: { templateKey: 'pgt', effectiveMonth: '2026-10' }, key: 'key-1' })
    expect(getSalaryAssignment('stf-priya').upcoming).toEqual({ staffId: 'stf-priya', templateId: 'pgt', effectiveFrom: '2026-10-01' })
    expect(invalidated).toContainEqual(payrollKeys.all)
  })

  it('scheduling a template change sends the components as the server takes them', async () => {
    signInServer()
    const { api, calls } = stub({ '/payroll/structures': setup(), '/templates/tgt': setup() })
    await loadSalarySetup(api)
    const tgt = getSalaryTemplates().find((t) => t.id === 'tgt')!
    const components = tgt.components.map((c) => (c.id === 'ta' ? { ...c, value: 2_000 } : c))
    const { client } = recordingClient()
    await apiActions(api, client).scheduleSalaryChange('tgt', { effectiveFrom: '2026-10-01', summary: 'Transport ₹1,600 → ₹2,000', components, by: 'stf-shalini' }, 'key-2')
    const sent = calls.at(-1)!
    expect(sent).toMatchObject({ method: 'PUT', path: '/v1/payroll/templates/tgt', key: 'key-2' })
    const body = sent.body as { effectiveMonth: string; summary: string; components: { code: string; value: number }[] }
    expect(body.effectiveMonth).toBe('2026-10')
    expect(body.components.map((c) => c.code)).toEqual(TGT.components.map((c) => c.code))
    expect(body.components.find((c) => c.code === 'ta')?.value).toBe(rs(2_000))
  })

  it('a refusal (your own pay, a locked month) reaches the screen, after the figures are read again', async () => {
    signInServer()
    const { api } = stub({ '/payroll/structures': setup(), [`/structures/${PRIYA.id}`]: refusal(409, 'payroll_locked') })
    await loadSalarySetup(api)
    const { client, invalidated } = recordingClient()
    await expect(apiActions(api, client).assignSalaryTemplate('stf-priya', 'pgt', '2026-08-01')).rejects.toMatchObject({ status: 409 })
    expect(invalidated).toEqual([payrollKeys.all])
    // Someone the API doesn't know is never sent.
    await expect(apiActions(api, client).assignSalaryTemplate('stf-nobody', 'pgt', '2026-10-01')).rejects.toThrow(/isn't on School OS/)
  })
})

describe('running the month', () => {
  it('Preview starts the run and works it out; the stored totals are what a lock then sends', async () => {
    signInServer()
    const { api, calls } = stub({
      '/payroll/runs': (body: unknown) => (body ? run({ status: 'draft', headcount: 0, grossPaise: 0, deductionsPaise: 0, netPaise: 0 }) : runsList([AUGUST], '2026-09')),
      '/calculate': detail(),
      '/lock': detail({ status: 'locked', payDate: '2026-09-30', lockedOn: '2026-09-10', lockedByName: 'Shalini Kamath' }),
    })
    await loadPayrollRuns(api)
    const { client, invalidated } = recordingClient()
    const actions = apiActions(api, client)
    await actions.previewPayroll('2026-09', 'key-create', 'key-calc')
    expect(calls.slice(-2).map((c) => [c.method, c.path, c.body, c.key])).toEqual([
      ['POST', '/v1/payroll/runs', { month: '2026-09' }, 'key-create'],
      ['POST', `/v1/payroll/runs/${U(100)}/calculate`, {}, 'key-calc'],
    ])
    // The run and its rows went in together, from the one answer: what the dialog shows is what the rows add up to.
    const shown = cachedPayrollRun('2026-09')!
    expect(shown).toMatchObject({ apiId: U(100), apiStatus: 'calculated', status: 'open', digest: DIGEST, headcount: 2 })
    const rows = getPayrollRows('2026-09')
    expect(rows).toHaveLength(2)
    expect(shown.netPaise).toBe(rs(130_798))
    expect(Math.round(payrollTotals(rows).net * 100)).toBe(shown.netPaise)
    expect(Math.round(payrollTotals(rows).gross * 100)).toBe(shown.grossPaise)
    // Nothing was read again under the dialog: only the runs list is refreshed.
    expect(invalidated).toEqual([payrollKeys.runs])

    await actions.lockPayroll('2026-09', rows, 'stf-shalini', 'key-lock', shown)
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      path: `/v1/payroll/runs/${U(100)}/lock`,
      body: { expectedDigest: DIGEST, expectedNetPaise: shown.netPaise, expectedHeadcount: shown.headcount },
      key: 'key-lock',
    })
    expect(getPayrollRun('2026-09')).toMatchObject({ status: 'processed', lockedOn: '2026-09-10', paidOn: '2026-09-30' })
    expect(getPayrollRun('2026-09')?.payslipsOn).toBeUndefined()
    expect(invalidated).toContainEqual(payrollKeys.all)
  })

  it('a lock sends the run the dialog showed, even when the cache has moved on since', async () => {
    signInServer()
    const { api, calls } = stub({ '/payroll/runs': runsList([run()]), '/lock': detail({ status: 'locked', payDate: '2026-09-30', lockedOn: '2026-09-10' }) })
    await loadPayrollRuns(api)
    const shown = cachedPayrollRun('2026-09')!
    // Someone else calculates again while the dialog is open: the cache now holds other figures.
    usePayrollCache.getState().ingestRun(runFrom(run({ netPaise: rs(1), grossPaise: rs(6_001), digest: 'e'.repeat(64) })))
    await apiActions(api, recordingClient().client).lockPayroll('2026-09', [], 'stf-shalini', 'key-lock', shown)
    expect(calls.at(-1)?.body).toEqual({ expectedDigest: DIGEST, expectedNetPaise: rs(130_798), expectedHeadcount: 2 })
  })

  it('a run with nothing calculated (no fingerprint) is never sent to be locked', async () => {
    signInServer()
    const { api, calls } = stub({ '/payroll/runs': runsList([run({ status: 'draft', digest: null })]) })
    await loadPayrollRuns(api)
    await expect(apiActions(api, recordingClient().client).lockPayroll('2026-09', [], 'x')).rejects.toThrow(/Preview the month first/)
    expect(calls).toHaveLength(1)
  })

  it('a key is the caller’s for the whole attempt: a retry sends the same key, and each write has its own', async () => {
    signInServer()
    let fail = true
    const { api, calls } = stub({
      '/payroll/runs': (body: unknown) => (body ? run({ status: 'draft', digest: null }) : runsList([AUGUST], '2026-09')),
      '/calculate': () => {
        if (fail) return new ApiError({ code: 'internal_error', status: 500, message: 'Lost.' })
        return detail()
      },
    })
    await loadPayrollRuns(api)
    const actions = apiActions(api, recordingClient().client)
    await expect(actions.previewPayroll('2026-09', 'k-create', 'k-calc')).rejects.toMatchObject({ status: 500 })
    fail = false
    await actions.previewPayroll('2026-09', 'k-create', 'k-calc')
    const writes = calls.filter((c) => c.method === 'POST').map((c) => [c.path.split('/').pop(), c.key])
    expect(writes).toEqual([
      ['runs', 'k-create'],
      ['calculate', 'k-calc'],
      ['runs', 'k-create'],
      ['calculate', 'k-calc'],
    ])
    // Left to itself, an action makes a fresh UUID for each write, never one shared between two.
    await actions.previewPayroll('2026-09')
    const [create, calculate] = calls.slice(-2).map((c) => c.key!)
    expect(create).toMatch(/^[0-9a-f-]{36}$/)
    expect(calculate).toMatch(/^[0-9a-f-]{36}$/)
    expect(create).not.toBe(calculate)
  })

  it('who the run does not pay is kept with the month, and goes with it', async () => {
    signInServer()
    const { api } = stub({
      '/payroll/preview': {
        ...detail(),
        notOnPayroll: [
          { staff: NEHA, reason: 'no_structure' },
          { staff: PRIYA, reason: 'recovery_due', amountPaise: rs(1_554) },
        ],
      },
    })
    await loadPayrollMonth('2026-09', api)
    expect(cachedNotOnPayroll('2026-09')).toEqual([
      { name: 'Neha Joshi', reason: 'no_structure' },
      { name: 'Priya Sharma', reason: 'recovery_due', amount: 1_554 },
    ])
    expect(cachedNotOnPayroll('2026-08')).toEqual([])
    usePayrollCache.getState().dropRun('2026-09')
    expect(cachedNotOnPayroll('2026-09')).toEqual([])
  })

  it('a lock the server refuses (stale, changed) reads the figures again and leaves the run open', async () => {
    signInServer()
    const { api } = stub({ '/payroll/runs': runsList([run()]), '/lock': refusal(409, 'stale') })
    await loadPayrollRuns(api)
    const { client, invalidated } = recordingClient()
    await expect(apiActions(api, client).lockPayroll('2026-09', [], 'stf-shalini')).rejects.toMatchObject({ status: 409, details: { reason: 'stale' } })
    expect(invalidated).toEqual([payrollKeys.all])
    expect(getPayrollRun('2026-09')?.status).toBe('open')
  })

  it('a month with no run on School OS is never locked, published or discarded', async () => {
    signInServer()
    const { api, calls } = stub({ '/payroll/runs': runsList([AUGUST], '2026-09') })
    await loadPayrollRuns(api)
    const actions = apiActions(api, recordingClient().client)
    await expect(actions.lockPayroll('2026-09', [], 'x')).rejects.toThrow(/isn't on School OS/)
    await expect(actions.markPayslipsGenerated('2026-09')).rejects.toThrow(/isn't on School OS/)
    await expect(actions.discardPayroll('2026-09')).rejects.toThrow(/isn't on School OS/)
    await expect(actions.downloadBankSheet('2026-09')).rejects.toThrow(/isn't on School OS/)
    expect(calls).toHaveLength(1)
  })

  it('publishing shows the payslips and refreshes the claims it paid; discarding drops the run', async () => {
    signInServer()
    const locked = run({ status: 'locked', payDate: '2026-09-30', lockedOn: '2026-09-10' })
    const { api, calls } = stub({ '/payroll/runs': runsList([locked]), '/publish': { ...locked, status: 'published', publishedOn: '2026-09-11' }, [`/runs/${U(100)}`]: { discarded: true, month: '2026-09' } })
    await loadPayrollRuns(api)
    const { client, invalidated } = recordingClient()
    const actions = apiActions(api, client)
    await actions.markPayslipsGenerated('2026-09', 'key-pub')
    expect(calls.at(-1)).toEqual({ method: 'POST', path: `/v1/payroll/runs/${U(100)}/publish`, body: {}, key: 'key-pub' })
    expect(getPayrollRun('2026-09')).toMatchObject({ status: 'processed', payslipsOn: '2026-09-11' })
    expect(invalidated).toContainEqual(payrollKeys.all)
    expect(invalidated).toContainEqual(['hr'])

    await actions.discardPayroll('2026-09', 'key-del')
    expect(calls.at(-1)).toEqual({ method: 'DELETE', path: `/v1/payroll/runs/${U(100)}`, key: 'key-del' })
    expect(getPayrollRuns()).toEqual([])
    expect(getPayrollRows('2026-09')).toEqual([])
  })

  it('the bank transfer sheet is asked for by the run’s id and saved under the school’s file name', async () => {
    signInServer()
    const blob = new Blob(['csv'])
    const { api, calls } = stub({ '/payroll/runs': runsList([run({ status: 'locked', payDate: '2026-09-30', lockedOn: '2026-09-10' })]), '/exports/bank-file': blob })
    await loadPayrollRuns(api)
    const saved: [Blob, string][] = []
    const name = await apiActions(api, recordingClient().client, (b, n) => void saved.push([b, n])).downloadBankSheet('2026-09')
    expect(calls.at(-1)).toEqual({ method: 'FILE', path: '/v1/payroll/exports/bank-file', body: { runId: U(100) } })
    expect(name).toBe('bank-transfers-aarambh-2026-09.csv')
    expect(saved).toEqual([[blob, name]])
  })

  it('a mock session runs the store’s actions and never calls the API', async () => {
    useSession.setState({ source: 'mock', currentRole: 'accountant' })
    const actions = payrollActions('mock')
    await actions.previewPayroll('2026-09')
    await actions.lockPayroll('2026-09', getPayrollRows('2026-09'), 'stf-shalini')
    expect(getPayrollRun('2026-09')).toMatchObject({ status: 'processed', lockedBy: 'stf-shalini' })
    await actions.markPayslipsGenerated('2026-09')
    expect(getPayrollRun('2026-09')?.payslipsOn).toBeTruthy()
    expect(await actions.downloadBankSheet('2026-09')).toBe('')
    await expect(actions.revealBankAccount('stf-priya')).rejects.toThrow()
  })
})

describe('bank accounts', () => {
  it('the list is masked; saving sends the number once and caches only the last four digits', async () => {
    signInServer()
    const NUMBER = '50100123454821'
    const { api, calls } = stub({ '/payroll/structures': setup(), '/payroll/bank-accounts': { items: [BANK] }, [`/bank-accounts/${NEHA.id}`]: { ...BANK, staffId: NEHA.id, holderName: 'Neha Joshi', accountLast4: '4821' } })
    await loadSalarySetup(api)
    expect(await loadBankAccounts(api)).toBe(true)
    expect(cachedBank('stf-priya')).toEqual({ holderName: 'Priya Sharma', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', accountLast4: '4821', updatedOn: '2026-09-01' })
    expect(staffHasBank('stf-neha')).toBe(false)
    const body = { holderName: 'Neha Joshi', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', accountNumber: NUMBER }
    await apiActions(api, recordingClient().client).saveBankAccount('stf-neha', body, 'key-bank')
    expect(calls.at(-1)).toEqual({ method: 'PUT', path: `/v1/payroll/bank-accounts/${NEHA.id}`, body, key: 'key-bank' })
    expect(staffHasBank('stf-neha')).toBe(true)
    expect(cachedBank('stf-neha')).toMatchObject({ accountLast4: '4821' })
    // The number is in no store and no cache.
    expect(JSON.stringify(usePayrollCache.getState())).not.toContain(NUMBER)
    expect(JSON.stringify(useHrCache.getState())).not.toContain(NUMBER)
  })

  it('a revealed number is handed to the caller and never cached', async () => {
    signInServer()
    const NUMBER = '50100123454821'
    const { api, calls } = stub({ '/payroll/structures': setup(), '/reveal': { staffId: PRIYA.id, accountNumber: NUMBER } })
    await loadSalarySetup(api)
    expect(await apiActions(api, recordingClient().client).revealBankAccount('stf-priya')).toBe(NUMBER)
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: `/v1/payroll/bank-accounts/${PRIYA.id}/reveal` })
    expect(JSON.stringify(usePayrollCache.getState())).not.toContain(NUMBER)
  })
})

describe('payslips', () => {
  it('a person’s own published payslips, newest first, as the API returned them', async () => {
    signInServer('aarambh', 'teacher')
    const { api, calls } = stub({ '/payslips/me': { staff: PRIYA, items: [payslip({ id: U(301), month: '2026-07' }), payslip()] } })
    expect(await loadMyPayslips(api)).toBe(true)
    expect(calls).toEqual([{ method: 'GET', path: '/v1/payroll/payslips/me', query: undefined }])
    expect(getPayslipsFor('stf-priya').map((p) => [p.id, p.month, p.net])).toEqual([
      [U(300), '2026-08', 75_600],
      [U(301), '2026-07', 75_600],
    ])
    expect(getPayslip(U(300))).toMatchObject({ gross: 79_600, totalDeductions: 4_000, paidOn: '2026-08-31' })
    // Nobody else's.
    expect(getPayslipsFor('stf-ravi')).toEqual([])
  })

  it('paise are kept: a claim of ₹640.50 is on the payslip to the paisa, in figures and in words', () => {
    const slip = payslipFrom(
      payslip({
        earnings: [line('earning', 'basic', 'Basic', 52_000), { kind: 'earning', code: 'claim', label: 'Reimbursement CLM-0031', amountPaise: 64_050 }],
        grossPaise: rs(52_000) + 64_050,
        deductionsPaise: rs(4_000),
        netPaise: rs(48_000) + 64_050,
      }),
      identityBridge,
    )
    expect(slip.earnings[1]).toEqual({ name: 'Reimbursement CLM-0031', amount: 640.5 })
    expect(slip.net).toBe(48_640.5)
    expect(formatPay(slip.earnings[1]!.amount)).toBe('₹640.50')
    expect(formatPay(slip.gross)).toBe('₹52,640.50')
    expect(formatPay(slip.net)).toBe('₹48,640.50')
    // Whole rupees stay as the app writes them.
    expect(formatPay(slip.totalDeductions)).toBe('₹4,000')
    expect(amountInWords(slip.net)).toMatch(/and fifty paise only$/)
  })

  it('someone without a staff record (403) has none, and no error', async () => {
    signInServer('aarambh', 'teacher')
    const { api } = stub({ '/payslips/me': refusal(403) })
    expect(await loadMyPayslips(api)).toBe(false)
    expect(getPayslipsFor('stf-priya')).toEqual([])
  })

  it('the office’s view of a staff member, and one payslip for the print page; a refused one is missing', async () => {
    signInServer()
    const { api, calls } = stub({ '/payroll/structures': setup(), '/payroll/payslips': { items: [payslip()] }, [`/payslips/${U(300)}`]: payslip(), [`/payslips/${U(999)}`]: refusal(403) })
    await loadSalarySetup(api)
    expect(await loadStaffPayslips('stf-priya', api)).toBe(1)
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/v1/payroll/payslips', query: { staffId: PRIYA.id } })
    expect(getPayslipsFor('stf-priya')).toHaveLength(1)
    usePayrollCache.getState().reset()
    expect(await loadPayslip(U(300), api)).toBe(true)
    expect(getPayslip(U(300))).toMatchObject({ net: 75_600, staffId: 'stf-priya' })
    expect(await loadPayslip(U(999), api)).toBe(false)
    expect(getPayslip(U(999))).toBeUndefined()
    expect(usePayrollCache.getState().payslipsMissing[U(999)]).toBe(true)
  })
})

describe('the session', () => {
  it('the cache clears when the person, role or school changes; a load that answers afterwards is dropped', async () => {
    signInServer()
    let release: (value: ApiPayrollRuns) => void = () => undefined
    const { api } = stub({ '/payroll/runs': () => new Promise<ApiPayrollRuns>((resolve) => (release = resolve)), '/payroll/structures': setup() })
    await loadSalarySetup(api)
    expect(getSalaryTemplates()).toHaveLength(5)
    const loading = loadPayrollRuns(api)
    clearCachesOnSessionChange()
    // Someone else signs in at another school.
    signInServer('green-valley', 'admin')
    expect(getSalaryTemplates()).toEqual([])
    release(runsList([AUGUST], '2026-09'))
    await expect(loading).rejects.toThrow()
    expect(getPayrollRuns()).toEqual([])
  })
})
