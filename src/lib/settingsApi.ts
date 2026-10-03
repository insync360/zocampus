// Settings → Roles & permissions and Settings → Audit log on the API (Prompt 6). The contract is shared/permissions.ts;
// the server is server/src/routes/settings.ts and routes/audit.ts. Plain fetch through src/lib/api.ts (TanStack Query
// arrives in Prompt 9). Writes carry an Idempotency-Key and the CSRF header (api.ts).
import type { AuditPage, FieldKey, MatrixRole, PermissionLevel, PermissionModule, PermissionSettings } from '@shared/permissions'
import { api } from './api'

export interface PermissionChanges {
  matrix?: Partial<Record<MatrixRole, Partial<Record<PermissionModule, PermissionLevel[]>>>>
  fields?: Partial<Record<FieldKey, Partial<Record<MatrixRole, boolean>>>>
}

export interface AuditQuery {
  actor?: string
  entity?: string
  action?: string
  from?: string
  to?: string
  limit?: number
  cursor?: string
}

/** The most entries the Audit log section loads (newest first), a few pages at a time. */
export const AUDIT_LOAD_LIMIT = 1000

export const settingsApi = {
  permissions: () => api.get<PermissionSettings>('/v1/settings/permissions'),
  savePermissions: (changes: PermissionChanges) => api.put<PermissionSettings>('/v1/settings/permissions', changes),
  audit: (query: AuditQuery = {}) => api.get<AuditPage>('/v1/audit', { query: { ...query } }),
  /** The newest entries, following the cursor up to `max`. */
  async recentAudit(max = AUDIT_LOAD_LIMIT): Promise<{ entries: AuditPage['entries']; more: boolean }> {
    const entries: AuditPage['entries'] = []
    let cursor: string | undefined
    do {
      const page = await settingsApi.audit({ limit: 200, cursor })
      entries.push(...page.entries)
      cursor = page.nextCursor ?? undefined
    } while (cursor && entries.length < max)
    return { entries, more: Boolean(cursor) }
  },
}
