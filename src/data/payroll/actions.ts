// Prompt 29's writes, under the store actions' names where the call shapes agree (lockPayroll, markPayslipsGenerated,
// assignSalaryTemplate, scheduleSalaryChange), plus the ones only the API has: previewPayroll (start the month's run
// and work it out), discardPayroll, downloadBankSheet, saveBankAccount and revealBankAccount. In an API session each
// calls the API, puts the answer in the cache and invalidates the payroll queries; in a mock session it runs the store
// action, as the screens did before. They're async: screens await them and show the error on failure.
//
// A bank account NUMBER is never put in a store or a cache: it goes to the server in the save's body, and a revealed
// number is handed to the caller, which keeps it in component state until the panel closes.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { bankFileName, type BankAccountBody } from '@shared/payroll'
import { newIdempotencyKey } from '@/lib/api'
import type { PayrollRow, SalaryTemplateChange, SalaryTemplateId } from '@/mock/types'
import { useDataStore } from '@/store/data'
import { useSession } from '@/store/session'
import { usePayrollCache } from '@/store/payrollCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { hrStaffApiId } from '@/data/hr/read'
import { payrollApi, type PayrollApi } from './api'
import { ingestRunDetail, payrollKeys, structureFrom } from './loaders'
import { bankFrom, componentsToApi, runFrom } from './normalize'

export interface PayrollActions {
  /**
   * API sessions: starts the month's run (or takes the one already open) and works it out; the answer is the run as
   * stored, which the Preview dialog then shows. A mock session has nothing to do (its rows are worked out live).
   */
  previewPayroll: (month: string, key?: string) => Promise<void>
  /** "Approve and lock". API sessions lock exactly the totals the cache holds (what the dialog showed). */
  lockPayroll: (month: string, rows: PayrollRow[], by: string, key?: string) => Promise<void>
  /** "Generate payslips": the staff see their payslips; the month's claims are marked paid. */
  markPayslipsGenerated: (month: string, key?: string) => Promise<void>
  /** Throws an open run's figures away (API sessions only). */
  discardPayroll: (month: string, key?: string) => Promise<void>
  /** Downloads the bank transfer sheet of a locked run; returns the file's name ('' in a mock session: no file). */
  downloadBankSheet: (month: string) => Promise<string>
  assignSalaryTemplate: (staffId: string, templateId: SalaryTemplateId, effectiveFrom: string, key?: string) => Promise<void>
  scheduleSalaryChange: (templateId: SalaryTemplateId, change: Omit<SalaryTemplateChange, 'id' | 'on'>, key?: string) => Promise<void>
  saveBankAccount: (staffId: string, body: BankAccountBody, key?: string) => Promise<void>
  /** One person's full account number (the server audits the read). Never cached. */
  revealBankAccount: (staffId: string) => Promise<string>
}

const notInMock = () => Promise.reject(new Error('Sign in to a school to do this: the demo switcher has no bank accounts.'))

function mockActions(): PayrollActions {
  const store = () => useDataStore.getState()
  return {
    previewPayroll: async () => undefined,
    lockPayroll: async (month, rows, by) => store().lockPayroll(month, rows, by),
    markPayslipsGenerated: async (month) => store().markPayslipsGenerated(month),
    discardPayroll: async () => undefined,
    downloadBankSheet: async () => '',
    assignSalaryTemplate: async (staffId, templateId, effectiveFrom) => store().assignSalaryTemplate(staffId, templateId, effectiveFrom),
    scheduleSalaryChange: async (templateId, change) => store().scheduleSalaryChange(templateId, change),
    saveBankAccount: notInMock,
    revealBankAccount: notInMock,
  }
}

/** The cache as it is when a write starts: an answer that arrives after a sign-out or role switch is dropped. */
function guardedCache() {
  const generation = usePayrollCache.getState().generation
  return () => {
    const state = usePayrollCache.getState()
    if (state.generation !== generation) return null
    return state
  }
}

/** Saves a downloaded file under a name (the browser's own download). */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  // After the click has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function apiActions(api: PayrollApi = payrollApi, client: QueryClient = appQueryClient, save: (blob: Blob, name: string) => void = saveBlob): PayrollActions {
  const refresh = () => client.invalidateQueries({ queryKey: payrollKeys.all })
  // Publishing marks the month's claims paid; a structure with a new basic pay shows on the staff record.
  const refreshClaims = () => client.invalidateQueries({ queryKey: ['hr'] })
  const refreshPeople = () => client.invalidateQueries({ queryKey: ['people'] })
  /** A write the server refused (someone else got there first, something changed): read again before the error shows. */
  async function orRefresh<T>(call: Promise<T>): Promise<T> {
    try {
      return await call
    } catch (error) {
      await refresh().catch(() => undefined)
      throw error
    }
  }
  function runId(month: string): string {
    const id = usePayrollCache.getState().runs?.find((r) => r.month === month)?.apiId
    if (!id) throw new NotOnSchoolOsError("This month's payroll run isn't on School OS yet. Reload the page and try again.")
    return id
  }
  function staffApiId(staffId: string): string {
    const id = hrStaffApiId(staffId)
    if (!id) throw new NotOnSchoolOsError("This person isn't on School OS. Reload the page and try again.")
    return id
  }
  /** A cache writer the loaders' ingest can use: null (nothing written) once the session has changed. */
  const writer = (cache: ReturnType<typeof guardedCache>) => () => {
    const state = cache()
    if (!state) throw new Error('The session changed.')
    return state
  }

  return {
    async previewPayroll(month, key) {
      const cache = guardedCache()
      const run = await orRefresh(api.createRun(month, key ?? newIdempotencyKey()))
      const detail = await orRefresh(api.calculate(run.id!, newIdempotencyKey()))
      if (cache()) ingestRunDetail(writer(cache), detail)
      await refresh()
    },

    async lockPayroll(month, _rows, _by, key) {
      const id = runId(month)
      const shown = usePayrollCache.getState().runs!.find((r) => r.month === month)!
      const cache = guardedCache()
      const detail = await orRefresh(api.lock(id, { expectedNetPaise: shown.netPaise, expectedHeadcount: shown.headcount }, key ?? newIdempotencyKey()))
      if (cache()) ingestRunDetail(writer(cache), detail)
      await refresh()
    },

    async markPayslipsGenerated(month, key) {
      const id = runId(month)
      const cache = guardedCache()
      const run = await orRefresh(api.publish(id, key ?? newIdempotencyKey()))
      cache()?.ingestRun(runFrom(run))
      await Promise.all([refresh(), refreshClaims()])
    },

    async discardPayroll(month, key) {
      const id = runId(month)
      const cache = guardedCache()
      await orRefresh(api.discard(id, key ?? newIdempotencyKey()))
      cache()?.dropRun(month)
      await refresh()
    },

    async downloadBankSheet(month) {
      const blob = await api.bankFile(runId(month))
      const name = bankFileName(useSession.getState().school?.subdomain ?? 'school', month)
      save(blob, name)
      return name
    },

    async assignSalaryTemplate(staffId, templateId, effectiveFrom, key) {
      const apiId = staffApiId(staffId)
      const cache = guardedCache()
      const answer = await orRefresh(
        api.assignStructure(apiId, { templateKey: templateId || null, effectiveMonth: effectiveFrom.slice(0, 7) }, key ?? newIdempotencyKey()),
      )
      if (answer.structure) cache()?.ingestStructure(staffId, structureFrom(answer.structure), answer.earliestEffectiveMonth)
      await Promise.all([refresh(), refreshPeople()])
    },

    async scheduleSalaryChange(templateId, change, key) {
      const existing = usePayrollCache.getState().templates?.find((t) => t.id === templateId)
      if (!existing) throw new NotOnSchoolOsError("This salary structure isn't on School OS. Reload the page and try again.")
      await orRefresh(
        api.changeTemplate(
          templateId,
          { effectiveMonth: change.effectiveFrom.slice(0, 7), components: componentsToApi(change.components, existing.apiComponents), summary: change.summary },
          key ?? newIdempotencyKey(),
        ),
      )
      await refresh()
    },

    async saveBankAccount(staffId, body, key) {
      const apiId = staffApiId(staffId)
      const cache = guardedCache()
      // The answer carries the last four digits, never the number; only that goes in the cache.
      const saved = await api.saveBankAccount(apiId, body, key ?? newIdempotencyKey())
      cache()?.ingestBankAccount(staffId, bankFrom(saved))
      await refresh()
    },

    async revealBankAccount(staffId) {
      return (await api.revealBankAccount(staffApiId(staffId))).accountNumber
    },
  }
}

export function payrollActions(source: DataSource): PayrollActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** Prompt 29's writes for the current session (API or mock). */
export function usePayrollActions(): PayrollActions {
  const source = useDataSource()
  return useMemo(() => payrollActions(source), [source])
}
