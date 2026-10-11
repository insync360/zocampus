// Loaders for Prompt 29's screens: HR → Payroll run and Salary structures, the staff profile's Payroll tab, the
// person's own payslips (/staff/me), the print page, the payroll report and the principal's Money. Each screen calls
// one hook; it fetches through TanStack Query, writes the normalized records into the cache
// (src/store/payrollCache.ts) and reports a Loader for <LoadGate>. In a mock session nothing is fetched and the loader
// is ready at once (the selectors read the mock store).
//
// A refusal (403: a role that may not see pay, a person without a staff record) loads as empty, so the screen shows
// its own empty state rather than an error, and never the demo's data.
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { ApiHrStaff } from '@shared/hr'
import type { ApiPayrollRunDetail, ApiStaffStructure } from '@shared/payroll'
import { ApiError } from '@/lib/api'
import { useHrCache } from '@/store/hrCache'
import { usePayrollCache, type CachedStructure } from '@/store/payrollCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { bridgeFor } from '@/data/people/bridge'
import { loadStaff, peopleKeys, StaleLoadError } from '@/data/people/loaders'
import { staffRefsFrom } from '@/data/hr/normalize'
import { hrStaffApiId } from '@/data/hr/read'
import { payrollApi, type PayrollApi } from './api'
import { bankFrom, notOnPayrollFrom, payslipFrom, rowFrom, runFrom, templateFrom } from './normalize'

export const payrollKeys = {
  all: ['payroll'] as const,
  runs: ['payroll', 'runs'] as const,
  month: (month: string) => ['payroll', 'month', month] as const,
  setup: ['payroll', 'setup'] as const,
  bank: ['payroll', 'bank'] as const,
  myPayslips: ['payroll', 'payslips', 'me'] as const,
  staffPayslips: (staffId: string) => ['payroll', 'payslips', 'staff', staffId] as const,
  payslip: (id: string) => ['payroll', 'payslips', 'one', id] as const,
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** The caches for one load: once a sign-out or role switch resets them, writes through this throw instead. */
function payrollLoadCache() {
  const generation = usePayrollCache.getState().generation
  return () => {
    const state = usePayrollCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

const refused = (error: unknown) => error instanceof ApiError && error.status === 403
const missing = (error: unknown) => error instanceof ApiError && (error.status === 403 || error.status === 404)

/** The staff a payroll response names, into the HR cache's refs and id map (getStaff finds them; calls map them back). */
function ingestStaff(cache: ReturnType<typeof payrollLoadCache>, list: readonly ApiHrStaff[]): string[] {
  cache()
  const { refs, apiIds } = staffRefsFrom(list, bridge())
  useHrCache.getState().ingestStaff(refs, apiIds)
  return refs.map((r) => r.id)
}

export const structureFrom = (s: ApiStaffStructure): CachedStructure => ({ current: s.current, upcoming: s.upcoming })

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** Every payroll run, and the month that can be run next. False when the role may not see pay. */
export async function loadPayrollRuns(api: PayrollApi = payrollApi): Promise<boolean> {
  const cache = payrollLoadCache()
  try {
    const list = await api.runs()
    cache().ingestRuns(list.runs.map(runFrom), { today: list.today, currentMonth: list.currentMonth, nextMonth: list.nextMonth })
    return true
  } catch (error) {
    if (refused(error)) {
      cache().setRefused()
      return false
    }
    throw error
  }
}

/** Writes a run's detail (a stored run, or a month's preview) into the cache. */
export function ingestRunDetail(cache: ReturnType<typeof payrollLoadCache>, detail: ApiPayrollRunDetail): void {
  ingestStaff(
    cache,
    detail.rows.map((r) => r.staff),
  )
  cache().ingestRun(
    runFrom(detail.run),
    detail.rows.map((r) => rowFrom(r, bridge())),
    notOnPayrollFrom(detail.notOnPayroll),
  )
}

/** A month's register: its stored run, or (not run yet) the month worked out as it stands. 0 when refused. */
export async function loadPayrollMonth(month: string, api: PayrollApi = payrollApi): Promise<number> {
  const cache = payrollLoadCache()
  try {
    const detail = await api.preview(month)
    ingestRunDetail(cache, detail)
    return detail.rows.length
  } catch (error) {
    // Refused: nothing of pay cached earlier in the session is kept. A month that can't be shown (ahead of today):
    // no rows. Never the mock's.
    if (refused(error)) {
      cache().setRefused()
      return 0
    }
    if (error instanceof ApiError && error.status === 400) {
      cache()
      return 0
    }
    throw error
  }
}

/** Salary templates, what is scheduled, and everyone's structure. False when the role may not see pay. */
export async function loadSalarySetup(api: PayrollApi = payrollApi): Promise<boolean> {
  const cache = payrollLoadCache()
  try {
    const setup = await api.structures()
    const ids = ingestStaff(
      cache,
      setup.staff.map((s) => s.staff),
    )
    cache().ingestSetup(
      // Prompt 30: the statutory rules in force this month, so a structure's preview takes PF, ESI and PT as a payslip would.
      { month: setup.month, earliestEffectiveMonth: setup.earliestEffectiveMonth, statutoryRules: setup.statutoryRules },
      setup.templates.map(templateFrom),
      Object.fromEntries(setup.staff.map((s, i) => [ids[i]!, structureFrom(s)])),
    )
    return true
  } catch (error) {
    if (refused(error)) {
      cache().refuseSetup()
      return false
    }
    throw error
  }
}

/** Salary accounts, masked. False (and nothing cached) when the role may not manage payroll. */
export async function loadBankAccounts(api: PayrollApi = payrollApi): Promise<boolean> {
  const cache = payrollLoadCache()
  try {
    const { items } = await api.bankAccounts()
    const appId = new Map(Object.entries(useHrCache.getState().ids.staff).map(([app, apiId]) => [apiId, app]))
    cache().ingestBank(Object.fromEntries(items.map((a) => [appId.get(a.staffId) ?? a.staffId, bankFrom(a)])))
    return true
  } catch (error) {
    if (refused(error)) {
      cache().ingestBank(null)
      return false
    }
    throw error
  }
}

/** The signed-in person's own published payslips. False when they have no staff record. */
export async function loadMyPayslips(api: PayrollApi = payrollApi): Promise<boolean> {
  const cache = payrollLoadCache()
  try {
    const mine = await api.myPayslips()
    const [staffId] = ingestStaff(cache, [mine.staff])
    useHrCache.getState().setMyStaff(staffId!)
    cache().ingestPayslips(
      mine.items.map((p) => payslipFrom(p, bridge())),
      staffId,
    )
    return true
  } catch (error) {
    if (refused(error)) {
      // No staff record, or no longer allowed: nothing cached earlier stays.
      cache().clearPayslips()
      return false
    }
    throw error
  }
}

/** A staff member's locked payslips (the office's view). 0 when refused or when the person isn't on School OS. */
export async function loadStaffPayslips(staffId: string, api: PayrollApi = payrollApi): Promise<number> {
  const cache = payrollLoadCache()
  const apiId = hrStaffApiId(staffId)
  if (!apiId) {
    cache().ingestPayslips([], staffId)
    return 0
  }
  try {
    const { items } = await api.staffPayslips(apiId)
    cache().ingestPayslips(
      // The list was asked for by this person's id: every payslip in it is theirs, whatever the bridge makes of it.
      items.map((p) => ({ ...payslipFrom(p, bridge()), staffId })),
      staffId,
    )
    return items.length
  } catch (error) {
    if (refused(error)) {
      cache().clearPayslips(staffId)
      return 0
    }
    throw error
  }
}

/** One payslip (the print page). False when it doesn't exist or isn't this person's to read. */
export async function loadPayslip(id: string, api: PayrollApi = payrollApi): Promise<boolean> {
  const cache = payrollLoadCache()
  try {
    const slip = await api.payslip(id)
    ingestStaff(cache, [slip.staff])
    cache().ingestPayslips([payslipFrom(slip, bridge())])
    return true
  } catch (error) {
    if (missing(error) || (error instanceof ApiError && error.status === 400)) {
      cache().markPayslipMissing(id)
      return false
    }
    throw error
  }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled })
}

/**
 * /admin/hr for a role that sees pay: the runs, the templates and structures, the staff directory, and (for the office
 * that runs payroll) the masked salary accounts. `enabled` false (salaries hidden for the role): nothing is fetched.
 */
/** What an ungated payroll load tells its screen: still loading, failed with nothing to show, and how to ask again. */
export interface PayrollStatus {
  loading: boolean
  failed: boolean
  retry: () => void
}

const IDLE: PayrollStatus = { loading: false, failed: false, retry: () => undefined }

function statusOf(queries: readonly Pick<UseQueryResult, 'isPending' | 'isError' | 'data' | 'refetch'>[]): PayrollStatus {
  const failed = queries.filter((q) => q.isError && q.data === undefined)
  return { loading: queries.some((q) => q.isPending), failed: failed.length > 0, retry: () => failed.forEach((q) => void q.refetch()) }
}

export function usePayrollConsoleLoader(enabled: boolean, withBank: boolean): Loader {
  const source = useDataSource()
  const runs = useApiQuery(payrollKeys.runs, () => loadPayrollRuns(), enabled)
  const setup = useApiQuery(payrollKeys.setup, () => loadSalarySetup(), enabled)
  // After the structures: the accounts are keyed by the staff the setup named.
  useApiQuery(payrollKeys.bank, () => loadBankAccounts(), enabled && withBank && setup.isSuccess)
  return source === 'api' && enabled ? combineLoaders(fromQuery(runs), fromQuery(setup)) : READY
}

/** One month's register (the Payroll run tab and the payroll report). Not a gate: the table fills when it answers. */
export function usePayrollMonthStatus(month: string | undefined, enabled = true): PayrollStatus {
  const source = useDataSource()
  const query = useApiQuery(payrollKeys.month(month ?? ''), () => loadPayrollMonth(month!), enabled && Boolean(month))
  if (source !== 'api' || !enabled || !month) return IDLE
  return statusOf([query])
}

/** The runs and structures without holding the page (the claims queue, the principal's Money, the payroll report). */
export function usePayrollStatus(enabled = true): void {
  useApiQuery(payrollKeys.runs, () => loadPayrollRuns(), enabled)
}

export function useSalarySetupStatus(enabled = true): PayrollStatus {
  const source = useDataSource()
  const staff = useApiQuery(peopleKeys.staffList, () => loadStaff(), enabled)
  const setup = useApiQuery(payrollKeys.setup, () => loadSalarySetup(), enabled && staff.isSuccess)
  if (source !== 'api' || !enabled) return IDLE
  return statusOf([staff, setup])
}

/** /staff/me: the person's own published payslips. */
export function useMyPayslipsLoader(): Loader {
  const source = useDataSource()
  const mine = useApiQuery(payrollKeys.myPayslips, () => loadMyPayslips())
  return source === 'api' ? fromQuery(mine) : READY
}

/** The staff profile's Payroll tab: the person's structure (with the templates) and locked payslips. Not a gate. */
export function useStaffPayrollStatus(staffId: string, enabled = true): PayrollStatus {
  const source = useDataSource()
  const setup = useApiQuery(payrollKeys.setup, () => loadSalarySetup(), enabled)
  useApiQuery(payrollKeys.runs, () => loadPayrollRuns(), enabled)
  const slips = useApiQuery(payrollKeys.staffPayslips(staffId), () => loadStaffPayslips(staffId), enabled && Boolean(staffId))
  if (source !== 'api' || !enabled) return IDLE
  return statusOf(staffId ? [setup, slips] : [setup])
}

/** /print/payslip/:id: the payslip (one's own once published, or anyone's for the office). */
export function usePayslipLoader(id: string): Loader {
  const source = useDataSource()
  const slip = useApiQuery(payrollKeys.payslip(id), () => loadPayslip(id), Boolean(id))
  return source === 'api' && id ? fromQuery(slip) : READY
}
