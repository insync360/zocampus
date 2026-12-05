import { createContext, useContext, type ReactNode } from 'react'
import { roleAccent, colors, type AppRole } from '../theme'

const RoleContext = createContext<AppRole | null>(null)

/** Wrap a role's screens once; every component below picks up that role's accent. */
export function RoleProvider({ role, children }: { role: AppRole; children: ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>
}

/** The accent for the surrounding role, or the brand indigo before anyone has signed in. */
export function useRoleAccent(): string {
  const role = useContext(RoleContext)
  return role ? roleAccent[role] : colors.brand
}
