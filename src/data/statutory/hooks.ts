// Loaders and writes for HR → Statutory in an API session (Prompt 30). Each hook is one TanStack Query read of
// src/data/statutory/api.ts; the keys sit under the payroll keys, so locking or calculating a run (which invalidates
// ['payroll']) refreshes the statutory figures too. Nothing here is ever read in a mock (dev-switcher) session, and
// nothing falls back to the mock: what hasn't loaded, or what the role may not see, is honestly empty.
//
// A PAN, UAN or ESI IP number is never put in a cache: it goes to the server in a save's body, and a revealed value is
// handed to the caller, which keeps it in component state until the panel closes.
import { useMemo } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { statutoryFileName, type IdentifierField, type IdentifiersBody, type RuleChangeBody, type StatutoryExportBody, type StatutorySettingsBody, type TdsEntryBody } from '@shared/statutory'
import type { StatutoryKind } from '@shared/statutory-rules'
import { newIdempotencyKey } from '@/lib/api'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { saveBlob } from '@/data/payroll/actions'
import { statutoryApi, type StatutoryApi } from './api'

export const statutoryKeys = {
  all: ['payroll', 'statutory'] as const,
  month: (month: string) => ['payroll', 'statutory', 'month', month] as const,
  rules: ['payroll', 'statutory', 'rules'] as const,
  settings: ['payroll', 'statutory', 'settings'] as const,
  identifiers: ['payroll', 'statutory', 'identifiers'] as const,
  tds: (month: string) => ['payroll', 'statutory', 'tds', month] as const,
  form16: (fy: string) => ['payroll', 'statutory', 'form16', fy] as const,
}

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true) {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled })
}

export const useStatutoryMonth = (month: string | undefined) => useApiQuery(statutoryKeys.month(month ?? ''), () => statutoryApi.month(month!), Boolean(month))
export const useStatutoryRules = () => useApiQuery(statutoryKeys.rules, () => statutoryApi.rules())
export const useStatutorySettings = () => useApiQuery(statutoryKeys.settings, () => statutoryApi.settings())
/** The masked identifier list: the payroll office only (`enabled` false for a role that may not manage payroll). */
export const useStaffIdentifiers = (enabled: boolean) => useApiQuery(statutoryKeys.identifiers, () => statutoryApi.identifiers(), enabled)
export const useTdsMonth = (month: string | undefined) => useApiQuery(statutoryKeys.tds(month ?? ''), () => statutoryApi.tds(month!), Boolean(month))
export const useForm16 = (fy: string | undefined) => useApiQuery(statutoryKeys.form16(fy ?? 'latest'), () => statutoryApi.form16(fy))

export interface StatutoryActions {
  changeRule: <K extends StatutoryKind>(kind: K, body: RuleChangeBody<K>) => Promise<void>
  saveSettings: (body: StatutorySettingsBody) => Promise<void>
  saveIdentifiers: (staffId: string, body: IdentifiersBody) => Promise<void>
  /** One value in full (the server audits the read). Never cached. */
  revealIdentifier: (staffId: string, field: IdentifierField) => Promise<string>
  saveTds: (staffId: string, body: TdsEntryBody) => Promise<void>
  /**
   * Downloads a file of a locked run; returns the file's name. `month`: the run's month, for the name; `employeeId`:
   * whose, for one person's Form 16 data.
   */
  download: (body: StatutoryExportBody, month: string | null, employeeId?: string) => Promise<string>
}

export function statutoryActions(api: StatutoryApi, client: QueryClient, save: (blob: Blob, name: string) => void = saveBlob): StatutoryActions {
  // A rule or a TDS entry changes what a structure previews and what an open run would calculate.
  const refreshPayroll = () => client.invalidateQueries({ queryKey: ['payroll'] })
  const refresh = (key: readonly unknown[]) => client.invalidateQueries({ queryKey: key })
  return {
    async changeRule(kind, body) {
      await api.changeRule(kind, body, newIdempotencyKey())
      await refreshPayroll()
    },
    async saveSettings(body) {
      await api.saveSettings(body, newIdempotencyKey())
      await refresh(statutoryKeys.all)
    },
    async saveIdentifiers(staffId, body) {
      // The answer carries the last four characters, never a value; the lists are simply read again.
      await api.saveIdentifiers(staffId, body, newIdempotencyKey())
      await refresh(statutoryKeys.all)
    },
    async revealIdentifier(staffId, field) {
      return (await api.revealIdentifier(staffId, field)).value
    },
    async saveTds(staffId, body) {
      await api.saveTds(staffId, body, newIdempotencyKey())
      await refreshPayroll()
    },
    async download(body, month, employeeId) {
      const blob = await api.file(body)
      const name = statutoryFileName(useSession.getState().school?.subdomain ?? 'school', body, month, employeeId)
      save(blob, name)
      return name
    },
  }
}

export function useStatutoryActions(): StatutoryActions {
  const client = useQueryClient()
  return useMemo(() => statutoryActions(statutoryApi, client), [client])
}
