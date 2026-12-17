// Who is signed in on the staff app, from GET /v1/me: the person, their staff record, the role the app shows and the
// role's permissions. Screens show an action only if these allow it (hiding is never the security: the API checks
// can() on every call).
import type { MeResponse } from '@shared/auth'
import type { MyPermissions } from '@shared/permissions'
import { usePrefs } from '../../store/prefs'
import { useMe } from '../me'
import type { StaffRole } from './tabs'

export interface StaffMe {
  user: MeResponse['user']
  /** The staff record's id (null when the person has none in this school). */
  staffId: string | null
  staff: MeResponse['staff']
  role: StaffRole
  permissions: MyPermissions
  school: MeResponse['school']
}

const isStaffRole = (role: unknown): role is StaffRole =>
  role === 'teacher' || role === 'principal' || role === 'staff' || role === 'sales_executive' || role === 'warden'

export function useStaffMe() {
  const me = useMe()
  const saved = usePrefs((s) => s.role)
  const data = me.data
  // The server's active role, when it is a staff role; else the role this session landed in.
  const role: StaffRole | null =
    data && isStaffRole(data.activeRole) ? data.activeRole : isStaffRole(saved) ? saved : null
  const value: StaffMe | null =
    data && role
      ? {
          user: data.user,
          staffId: data.staff?.id ?? null,
          staff: data.staff,
          role,
          permissions: data.permissions,
          school: data.school,
        }
      : null
  return { status: me.status, error: me.error, refetch: me.refetch, data: value }
}
