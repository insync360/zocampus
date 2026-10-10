// The app's side of permissions (Prompt 6): the same can() the API runs (shared/permissions.ts), so a control the
// person may not use is hidden or disabled. Hiding is never the protection: the API refuses the request anyway.
//
// A real session (signed in) reads its permissions from GET /api/v1/me, fetched on every load, so a change in
// Settings reaches the person after a refresh. A dev-switcher session (mock) reads the mock store's table, as the
// screens did before.
import { useMemo } from 'react'
import { DEFAULT_SCOPE } from '@shared/auth'
import {
  can,
  DEFAULT_FIELD_PERMISSIONS,
  FIELD_FLAGS,
  principalFor,
  supportPrincipal,
  type Action,
  type FieldKey,
  type FieldPermissions,
  type PermissionMatrix,
  type PermissionRecord,
  type Principal,
} from '@shared/permissions'
import { useDataStore, useSession } from '@/store'

/** Who the app is showing things to, for can(). Null when signed out. */
export function usePrincipal(): Principal | null {
  const source = useSession((s) => s.source)
  const serverRole = useSession((s) => s.serverRole)
  const permissions = useSession((s) => s.permissions)
  const support = useSession((s) => s.support)
  const role = useSession((s) => s.currentRole)
  const userId = useSession((s) => s.currentUser?.id ?? '')
  const matrix = useDataStore((s) => s.permissions)
  const flags = useDataStore((s) => s.fieldPermissions)
  return useMemo(() => {
    if (source === 'server' && serverRole && permissions) {
      // A support view (Prompt 33): can() answers from what a support view may do (look), never from the role its
      // screens are drawn as, so edit controls hide themselves. The API refuses them anyway.
      if (support) {
        return supportPrincipal({ grantId: support.grantId, platformUserId: userId, name: support.name })
      }
      return {
        userId,
        role: serverRole,
        scope: permissions.scope,
        staffId: null,
        sectionIds: [],
        childIds: [],
        modules: permissions.modules,
        fields: permissions.fields,
      }
    }
    if (source === 'mock' && role) {
      const fields = structuredClone(DEFAULT_FIELD_PERMISSIONS) as FieldPermissions
      for (const [flag, { field, roles }] of Object.entries(FIELD_FLAGS)) {
        for (const r of roles) fields[field][r] = flags[flag as keyof typeof flags]
      }
      return principalFor(role, DEFAULT_SCOPE[role], matrix as PermissionMatrix, fields, {
        userId,
        staffId: null,
        sectionIds: [],
        childIds: [],
      })
    }
    return null
  }, [source, serverRole, permissions, support, role, userId, matrix, flags])
}

/**
 * Whether the person may do this (to this record). The app's principal has no sections or children (/me doesn't send
 * them), so a record check for a teacher or parent fails closed (false): hide controls with role-level checks and
 * leave records to the API, which knows the scope.
 */
export function useCan(action: Action, record?: PermissionRecord): boolean {
  const principal = usePrincipal()
  return principal ? can(principal, action, record) : false
}

/**
 * A field rule for the signed-in person: true or false for a real session, undefined for a dev-switcher session
 * (callers then keep the mock's own rule).
 */
export function useServerFieldRule(field: FieldKey): boolean | undefined {
  const source = useSession((s) => s.source)
  const allowed = useSession((s) => s.permissions?.fields[field])
  return source === 'server' ? allowed === true : undefined
}
