// How the '@/mock' selectors read Prompt 29's cache in an API session: payroll runs and registers, salary templates
// and structures, masked salary accounts and payslips. Nothing here falls back to the mock: the demo school's payroll
// is seeded on the server, so what hasn't loaded (or what the role may not see) is honestly empty.
import { addMonths, monthStart, resolveStructure } from '@shared/payroll'
import { formatINR, formatINRPaise } from '@/lib/format'
import type { PayrollRow, SalaryAssignment, Staff } from '@/mock/types'
import { usePayrollCache, type CachedBank, type CachedNotOnPayroll, type CachedPayrollRow, type CachedPayslip, type CachedRun, type CachedTemplate } from '@/store/payrollCache'
import { assignmentFrom, salaryFrom } from './normalize'

const cache = () => usePayrollCache.getState()

/** The month the API can start a run for, as an open run the list can show (nothing is stored for it yet). */
function nextRun(month: string): CachedRun {
  return {
    month,
    status: 'open',
    apiId: null,
    apiStatus: 'none',
    origin: 'run',
    monthDays: 0,
    workingDays: 0,
    headcount: 0,
    gross: 0,
    deductions: 0,
    net: 0,
    netPaise: 0,
    grossPaise: 0,
    deductionsPaise: 0,
    digest: null,
  }
}

/** Every run, oldest first, with the month that can be run next at the end (as the mock lists "September · to run"). */
export function cachedPayrollRuns(): CachedRun[] {
  const { runs, nextMonth } = cache()
  const list = runs ?? []
  return nextMonth && !list.some((r) => r.month === nextMonth) ? [...list, nextRun(nextMonth)] : list
}

export const cachedPayrollRun = (month: string): CachedRun | undefined => cachedPayrollRuns().find((r) => r.month === month)
export const payrollRunsLoaded = () => cache().runs !== null
/** The role was refused pay (403): screens say so, and draw no figure. */
export const payrollRefused = () => cache().refused
/** The salary structures have loaded (templates, everyone's structure, the earliest effective month). */
export const salarySetupLoaded = () => cache().setup !== null
/** The structures were refused (403). */
export const salarySetupRefused = () => cache().setupRefused
/** Whether this person has a structure in force (false also while nothing has loaded: ask salarySetupLoaded first). */
export const hasStructure = (staffId: string) => Boolean(cache().structures[staffId]?.current)
/** Who a month's run does not pay (no structure, or a recovery with no pay to take it from). */
export const cachedNotOnPayroll = (month: string): CachedNotOnPayroll[] => cache().notOnPayroll[month] ?? []

/** Pay in rupees as a payslip writes it: ₹75,600, or ₹76,240.50 when there are paise (never rounded away). */
export function formatPay(rupees: number): string {
  return Number.isInteger(rupees) ? formatINR(rupees) : formatINRPaise(rupees)
}

/** The month the office is working on: the open run's, else the next to run, else the latest, else this month. */
export function cachedOpenMonth(): string | undefined {
  const { runs, nextMonth, currentMonth } = cache()
  const open = (runs ?? []).find((r) => r.status === 'open')
  return open?.month ?? nextMonth ?? runs?.[runs.length - 1]?.month ?? currentMonth ?? undefined
}

/** The earliest date a salary change can take effect: the month after the latest locked run, else this month. */
export function cachedNextEffective(): string | undefined {
  const { setup, currentMonth } = cache()
  const month = setup?.earliestEffectiveMonth || setup?.month || currentMonth
  return month ? monthStart(month) : undefined
}

export const cachedPayrollRows = (month: string): CachedPayrollRow[] => cache().rows[month] ?? []
export const payrollRowsLoaded = (month: string) => month in cache().rows
export const asCachedRow = (row: PayrollRow): CachedPayrollRow | undefined => ('earningLines' in row ? (row as CachedPayrollRow) : undefined)

/** The latest locked (or published) run: the principal's Money. */
export const cachedLatestLockedRun = (): CachedRun | undefined => [...(cache().runs ?? [])].reverse().find((r) => r.status === 'processed')

export const cachedTemplates = (): CachedTemplate[] => cache().templates ?? []
export const cachedTemplate = (id: string): CachedTemplate | undefined => cachedTemplates().find((t) => t.id === id)

export function cachedAssignment(staffId: string): { current?: SalaryAssignment; upcoming?: SalaryAssignment } {
  const s = cache().structures[staffId]
  return {
    ...(s?.current ? { current: assignmentFrom(staffId, s.current) } : {}),
    ...(s?.upcoming ? { upcoming: assignmentFrom(staffId, s.upcoming) } : {}),
  }
}

export const cachedAssignmentCount = (): number => Object.values(cache().structures).reduce((n, s) => n + (s.current ? 1 : 0) + (s.upcoming ? 1 : 0), 0)

const NO_SALARY: Staff['salary'] = { basic: 0, allowances: [], deductions: [] }

/** A person's full-month salary by their structure (now, or the next change on record). Empty when they have none. */
export function cachedSalary(staffId: string, which: 'current' | 'upcoming' = 'current'): Staff['salary'] {
  const s = cache().structures[staffId]?.[which]
  return s ? salaryFrom(s) : NO_SALARY
}

/**
 * What a template would pay on a basic (rupees), by the server's own rule (shared/payroll.ts resolveStructure). The
 * person's monthly TDS stays as it is entered on their structure.
 */
export function cachedSalaryPreview(templateId: string, basic: number, staffId?: string): Staff['salary'] | undefined {
  const template = cachedTemplate(templateId)
  if (!template) return undefined
  const basicPayPaise = Math.round(basic * 100)
  const tds = staffId ? (cache().structures[staffId]?.current?.tdsMonthlyPaise ?? 0) : 0
  // PF, ESI and professional tax by the dated rules the server sent with the setup (Prompt 30), as a payslip takes them.
  const setup = cache().setup
  const statutory = setup?.statutoryRules ? { month: setup.month, rules: setup.statutoryRules } : undefined
  return salaryFrom({ basicPayPaise, ...resolveStructure(basicPayPaise, tds, template.apiComponents, statutory) })
}

export const cachedBank = (staffId: string): CachedBank | undefined => cache().bank?.[staffId]
/** Whether the masked accounts have loaded (the office that runs payroll); otherwise a row's own flag is used. */
export const bankLoaded = () => cache().bank !== null

export const cachedPayslipsOf = (staffId: string): CachedPayslip[] =>
  Object.values(cache().payslips)
    .filter((p) => p.staffId === staffId)
    .sort((a, b) => b.month.localeCompare(a.month))
export const cachedPayslip = (id: string): CachedPayslip | undefined => cache().payslips[id]

/** The next three months a person's structure can change from (the staff profile's "Effective from"). */
export function cachedEffectiveMonths(): string[] {
  const first = cachedNextEffective()
  return first ? [0, 1, 2].map((n) => monthStart(addMonths(first.slice(0, 7), n))) : []
}
