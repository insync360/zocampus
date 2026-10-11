// The client cache for Prompt 29's payroll data from the API (docs/backend/ui-migration-pattern.md): payroll runs and
// each month's register, salary templates and everyone's structure, salary bank accounts (masked: the last four
// digits, never a number) and payslips. Loaders (src/data/payroll/loaders.ts) write here; the '@/mock' selectors
// (getPayrollRun, getPayrollRows, getPayslipsFor, getSalaryAssignment …) read it in a real (API) session, where the
// mock's payroll is never read (the demo school's is seeded on the server). A dev-switcher session never touches it.
// Staff ids are the app's (the mock's keys for the demo school; the API's UUIDs otherwise); the map back to the API's
// ids is the HR cache's (src/store/hrCache.ts), which the payroll loaders also fill.
import { create } from 'zustand'
import type { ApiResolvedStructure, LopDay, PayLine, PayrollException, PayrollRunStatus, SalaryComponent as ApiSalaryComponent } from '@shared/payroll'
import type { StatutoryRules } from '@shared/statutory-rules'
import type { PayrollRow, PayrollRun, PayslipView, SalaryTemplate } from '@/mock/types'

/** A run in the app's shape (open / processed), plus what the API adds. Amounts in rupees. */
export interface CachedRun extends PayrollRun {
  /** Null: the month has no run yet (it can be started). */
  apiId: string | null
  apiStatus: PayrollRunStatus | 'none'
  origin: 'run' | 'history'
  monthDays: number
  workingDays: number
  headcount: number
  gross: number
  deductions: number
  net: number
  /** The exact figures, and the server's fingerprint of them: what a lock sends back as what the approver was shown. */
  netPaise: number
  grossPaise: number
  deductionsPaise: number
  digest: string | null
  lockedByName?: string
  calculatedByName?: string
}

/** A register row in the app's shape, with the payslip's own lines and the reviewer's notes. */
export interface CachedPayrollRow extends PayrollRow {
  payslipId: string | null
  staffName: string
  employeeId: string
  designation: string
  department: string
  monthDays: number
  earningLines: PayLine[]
  deductionLines: PayLine[]
  lopDates: LopDay[]
  exceptionDetails: PayrollException[]
  hasBank: boolean
}

/** A payslip in the app's shape (`id` is the API's id), with the person as they were and the masked account. */
export interface CachedPayslip extends PayslipView {
  runStatus: PayrollRunStatus
  staffName: string
  employeeId: string
  designation: string
  department: string
  joiningDate: string
  monthDays: number
  daysPaid: number
  lopDays: number
  lopDates: LopDay[]
  bank: { bankName: string; accountLast4: string } | null
  /** False while the run is locked but salary day isn't known (never: a locked run has one). */
  hasPaidOn: boolean
}

/** A template in the app's shape, with the API's own components (their caps and thresholds are sent back as they are). */
export interface CachedTemplate extends SalaryTemplate {
  apiComponents: ApiSalaryComponent[]
  effectiveMonth: string
}

export interface CachedStructure {
  current: ApiResolvedStructure | null
  upcoming: ApiResolvedStructure | null
}

export interface CachedBank {
  holderName: string
  bankName: string
  ifsc: string
  accountLast4: string
  updatedOn: string
}

/** Someone a month's run does not pay, and why (amount in rupees for a recovery the office makes outside payroll). */
export interface CachedNotOnPayroll {
  name: string
  reason: 'no_structure' | 'recovery_due'
  amount?: number
}

export interface PayrollCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  /** Runs by month, oldest first; null until GET /payroll/runs answers. Empty when the role may not read payroll. */
  runs: CachedRun[] | null
  /** The role was refused (403): pay is not shown, never drawn as zero. */
  refused: boolean
  today: string | null
  currentMonth: string | null
  nextMonth: string | null
  /** Month → register rows (a stored run's, or the preview of a month not run yet). */
  rows: Record<string, CachedPayrollRow[]>
  /** Month → who the run does not pay (loaded with the month's rows). */
  notOnPayroll: Record<string, CachedNotOnPayroll[]>
  /** Null until GET /payroll/structures answers (or is refused: then `setupRefused`). */
  setup: { month: string; earliestEffectiveMonth: string | null; statutoryRules?: StatutoryRules } | null
  /** The structures were refused (403): nothing of them is kept or drawn. */
  setupRefused: boolean
  templates: CachedTemplate[] | null
  /** Staff app id → structure. */
  structures: Record<string, CachedStructure>
  /** Staff app id → masked account; null until GET /payroll/bank-accounts answers (or when the role may not read it). */
  bank: Record<string, CachedBank> | null
  /** Payslip id → payslip. */
  payslips: Record<string, CachedPayslip>
  /** Staff app ids whose payslip list has loaded. */
  payslipsLoaded: Record<string, true>
  /** Payslip ids asked for and not found or refused. */
  payslipsMissing: Record<string, true>
  ingestRuns: (list: CachedRun[], meta: { today: string; currentMonth: string; nextMonth: string | null }) => void
  ingestRun: (run: CachedRun, rows?: CachedPayrollRow[], notOnPayroll?: CachedNotOnPayroll[]) => void
  dropRun: (month: string) => void
  /** A 403 on the runs or a month: every run and register cached earlier in the session goes. */
  setRefused: () => void
  /** A 403 on the structures: templates and everyone's structure go. */
  refuseSetup: () => void
  ingestSetup: (
    setup: { month: string; earliestEffectiveMonth: string | null; statutoryRules?: StatutoryRules },
    templates: CachedTemplate[],
    structures: Record<string, CachedStructure>,
  ) => void
  ingestStructure: (staffId: string, structure: CachedStructure, earliestEffectiveMonth: string | null) => void
  ingestBank: (accounts: Record<string, CachedBank> | null) => void
  ingestBankAccount: (staffId: string, account: CachedBank) => void
  /** `loaded`: a staff id whose payslips are all here (those no longer listed drop out). */
  ingestPayslips: (list: CachedPayslip[], loaded?: string) => void
  /** Refused or not found: the payslip goes from the cache too (it may have been cached earlier in the session). */
  markPayslipMissing: (id: string) => void
  /** A 403 on a payslip list: every cached payslip goes (one person's, or all). */
  clearPayslips: (staffId?: string) => void
  reset: () => void
}

const empty = () => ({
  runs: null as CachedRun[] | null,
  refused: false,
  today: null as string | null,
  currentMonth: null as string | null,
  nextMonth: null as string | null,
  rows: {} as Record<string, CachedPayrollRow[]>,
  notOnPayroll: {} as Record<string, CachedNotOnPayroll[]>,
  setup: null as { month: string; earliestEffectiveMonth: string | null; statutoryRules?: StatutoryRules } | null,
  setupRefused: false,
  templates: null as CachedTemplate[] | null,
  structures: {} as Record<string, CachedStructure>,
  bank: null as Record<string, CachedBank> | null,
  payslips: {} as Record<string, CachedPayslip>,
  payslipsLoaded: {} as Record<string, true>,
  payslipsMissing: {} as Record<string, true>,
})

const byMonth = (a: CachedRun, b: CachedRun) => a.month.localeCompare(b.month)

export const usePayrollCache = create<PayrollCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestRuns: (list, meta) => set({ runs: [...list].sort(byMonth), refused: false, ...meta }),
  ingestRun: (run, rows, notOnPayroll) =>
    set((s) => ({
      // A month with no run yet (a preview) is not a run: the runs list stays the server's.
      runs: run.apiId ? [...(s.runs ?? []).filter((r) => r.month !== run.month), run].sort(byMonth) : s.runs,
      rows: rows ? { ...s.rows, [run.month]: rows } : s.rows,
      notOnPayroll: notOnPayroll ? { ...s.notOnPayroll, [run.month]: notOnPayroll } : s.notOnPayroll,
      refused: false,
    })),
  dropRun: (month) =>
    set((s) => {
      const rows = { ...s.rows }
      const notOnPayroll = { ...s.notOnPayroll }
      delete rows[month]
      delete notOnPayroll[month]
      return { runs: (s.runs ?? []).filter((r) => r.month !== month), rows, notOnPayroll }
    }),
  setRefused: () => set({ runs: [], rows: {}, notOnPayroll: {}, refused: true, nextMonth: null }),
  refuseSetup: () => set({ setup: null, setupRefused: true, templates: [], structures: {} }),
  ingestSetup: (setup, templates, structures) => set({ setup, setupRefused: false, templates, structures }),
  ingestStructure: (staffId, structure, earliestEffectiveMonth) =>
    set((s) => ({
      structures: { ...s.structures, [staffId]: structure },
      setup: s.setup ? { ...s.setup, earliestEffectiveMonth } : s.setup,
    })),
  ingestBank: (accounts) => set({ bank: accounts }),
  ingestBankAccount: (staffId, account) => set((s) => ({ bank: { ...s.bank, [staffId]: account } })),
  ingestPayslips: (list, loaded) =>
    set((s) => {
      const payslips = loaded ? Object.fromEntries(Object.entries(s.payslips).filter(([, p]) => p.staffId !== loaded)) : { ...s.payslips }
      const missing = { ...s.payslipsMissing }
      for (const p of list) {
        payslips[p.id] = p
        delete missing[p.id]
      }
      return { payslips, payslipsMissing: missing, payslipsLoaded: loaded ? { ...s.payslipsLoaded, [loaded]: true } : s.payslipsLoaded }
    }),
  markPayslipMissing: (id) =>
    set((s) => {
      const payslips = { ...s.payslips }
      delete payslips[id]
      return { payslips, payslipsMissing: { ...s.payslipsMissing, [id]: true } }
    }),
  clearPayslips: (staffId) =>
    set((s) => ({
      payslips: staffId ? Object.fromEntries(Object.entries(s.payslips).filter(([, p]) => p.staffId !== staffId)) : {},
      payslipsLoaded: staffId ? { ...s.payslipsLoaded, [staffId]: true } : {},
    })),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
