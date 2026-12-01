import { useMemo } from 'react'
import type { SchoolRole } from '@shared/auth'
import { useSession, type AppRole } from '@/store'
import { visibleNav, type NavGroup } from './nav'

/** The signed-in person's role as the school knows it (the mock's app roles have the same names). */
export function useSchoolRole(): SchoolRole | null {
  const source = useSession((s) => s.source)
  const serverRole = useSession((s) => s.serverRole)
  const role = useSession((s) => s.currentRole)
  return source === 'server' ? (serverRole ?? role) : role
}

/** The role's menu for the signed-in person, after the school's modules and menu choices. Empty when signed out. */
export function useVisibleNav(role: AppRole | null): NavGroup[] {
  const activeModules = useSession((s) => s.activeModules)
  const menuRoles = useSession((s) => s.menuRoles)
  const schoolRole = useSchoolRole()
  return useMemo(
    () => (role && schoolRole ? visibleNav(role, { activeModules, menuRoles, schoolRole }) : []),
    [role, schoolRole, activeModules, menuRoles],
  )
}
