// Calls for Prompt 30's statutory API: a month's EPF, ESI, professional tax and TDS, the dated rules, the school's
// registrations, staff identifiers (masked; one audited call shows a value), TDS by hand, Form 16's list and the
// files. The contract is shared/statutory.ts; the server is server/src/routes/payroll-statutory.ts. Writes carry an
// Idempotency-Key and the CSRF header (src/lib/api.ts).
import type {
  ApiForm16,
  ApiStaffIdentifiers,
  ApiStatutoryMonth,
  ApiStatutoryRules,
  ApiStatutorySettings,
  ApiTdsMonth,
  IdentifierField,
  IdentifiersBody,
  RuleChangeBody,
  StatutoryExportBody,
  StatutorySettingsBody,
  TdsEntryBody,
} from '@shared/statutory'
import type { StatutoryKind } from '@shared/statutory-rules'
import { api, type ApiClient } from '@/lib/api'

const BASE = '/v1/payroll/statutory'
const enc = encodeURIComponent

export function createStatutoryApi(client: ApiClient = api) {
  return {
    month: (month: string) => client.get<ApiStatutoryMonth>(BASE, { query: { month } }),
    rules: () => client.get<ApiStatutoryRules>(`${BASE}/rules`),
    changeRule: <K extends StatutoryKind>(kind: K, body: RuleChangeBody<K>, idempotencyKey?: string) =>
      client.put<ApiStatutoryRules>(`${BASE}/rules/${enc(kind)}`, body, { idempotencyKey }),
    settings: () => client.get<ApiStatutorySettings>(`${BASE}/settings`),
    saveSettings: (body: StatutorySettingsBody, idempotencyKey?: string) => client.put<ApiStatutorySettings>(`${BASE}/settings`, body, { idempotencyKey }),
    identifiers: () => client.get<{ items: ApiStaffIdentifiers[] }>(`${BASE}/identifiers`),
    saveIdentifiers: (staffId: string, body: IdentifiersBody, idempotencyKey?: string) =>
      client.put<ApiStaffIdentifiers>(`${BASE}/identifiers/${enc(staffId)}`, body, { idempotencyKey }),
    /** One value in full (the server audits the read). Never cached. */
    revealIdentifier: (staffId: string, field: IdentifierField) =>
      client.post<{ staffId: string; field: IdentifierField; value: string }>(`${BASE}/identifiers/${enc(staffId)}/reveal`, { field }),
    tds: (month: string) => client.get<ApiTdsMonth>(`${BASE}/tds`, { query: { month } }),
    saveTds: (staffId: string, body: TdsEntryBody, idempotencyKey?: string) => client.put<ApiTdsMonth>(`${BASE}/tds/${enc(staffId)}`, body, { idempotencyKey }),
    form16: (fy?: string) => client.get<ApiForm16>(`${BASE}/form16`, { query: fy ? { fy } : {} }),
    /** A file of a locked run (audited on the server before the first byte). */
    file: (body: StatutoryExportBody) => client.postForFile('/v1/payroll/exports/statutory', body),
  }
}

export type StatutoryApi = ReturnType<typeof createStatutoryApi>

export const statutoryApi: StatutoryApi = createStatutoryApi()
