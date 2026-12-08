// The signed-in school's status (Prompt 7): GET /api/v1/school. The shell reads it for the read-only banner of a
// suspended school, and Settings → Modules for which modules exist ("Coming in v1.1" outside the demo school). For a
// real (server) session it also sets the session's activeModules from the server, so the menus follow the school's
// modules. A dev-switcher (mock) session is the demo school: nothing to load, every module available.
import { useEffect } from 'react'
import { create } from 'zustand'
import { MODULE_KEYS } from '@shared/modules'
import type { SchoolStatus } from '@shared/platform'
import { useSession } from '@/store'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { api } from './api'

interface SchoolStatusState {
  status: SchoolStatus | null
  /** Whose status it is: shown only to that person. */
  userId: string | null
  set: (status: SchoolStatus | null, userId: string | null) => void
  /** The last load failed, for this person (cleared when a load starts or succeeds): a screen that can't go on
   * without the status shows an error with a retry instead of loading for ever. */
  failed: { userId: string; error: unknown } | null
}

export const useSchoolStatusStore = create<SchoolStatusState>()((set) => ({
  status: null,
  userId: null,
  set: (status, userId) => set({ status, userId, failed: null }),
  failed: null,
}))

/** Applies a status from the server (also after Settings → Modules saves one), for the signed-in person. */
export function applySchoolStatus(status: SchoolStatus): void {
  const session = useSession.getState()
  if (session.source !== 'server' || !session.currentUser) return
  useSchoolStatusStore.getState().set(status, session.currentUser.id)
  session.setMenuRoles(status.menus ?? {})
  for (const key of MODULE_KEYS) {
    if (session.activeModules[key] !== status.modules[key]) session.setModuleActive(key, status.modules[key])
  }
}

let inFlight: { userId: string; promise: Promise<void> } | null = null

const currentUserId = () => {
  const s = useSession.getState()
  return s.source === 'server' ? (s.currentUser?.id ?? null) : null
}

/**
 * Loads the status again (a failure keeps the last one for the same person: the banner is a convenience, the API
 * enforces). A response that arrives after the person changed (signed out, signed in elsewhere) is dropped.
 */
export function refreshSchoolStatus(): Promise<void> {
  const userId = currentUserId()
  if (!userId) return Promise.resolve()
  if (inFlight?.userId === userId) return inFlight.promise
  if (useSchoolStatusStore.getState().failed) useSchoolStatusStore.setState({ failed: null })
  const promise = api
    .get<SchoolStatus>('/v1/school', { currentYear: true })
    .then((status) => {
      if (currentUserId() === userId) applySchoolStatus(status)
    })
    .catch((error: unknown) => {
      if (currentUserId() === userId) useSchoolStatusStore.setState({ failed: { userId, error } })
    })
    .finally(() => {
      if (inFlight?.promise === promise) inFlight = null
    })
  inFlight = { userId, promise }
  return promise
}

/** The school's status for a server session (null for the dev switcher or until loaded); reloads on window focus. */
export function useSchoolStatus(): SchoolStatus | null {
  const source = useSession((s) => s.source)
  const userId = useSession((s) => s.currentUser?.id)
  const status = useSchoolStatusStore((s) => s.status)
  const owner = useSchoolStatusStore((s) => s.userId)
  useEffect(() => {
    if (source !== 'server') return
    void refreshSchoolStatus()
    const onFocus = () => void refreshSchoolStatus()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [source, userId])
  // Another person's (or no server session): never show the previous one's school.
  return source === 'server' && userId && owner === userId ? status : null
}

/** Why the last status load failed, for the signed-in person (null: it didn't, or one is loading again). */
export function useSchoolStatusError(): unknown {
  const source = useSession((s) => s.source)
  const userId = useSession((s) => s.currentUser?.id)
  const failed = useSchoolStatusStore((s) => s.failed)
  return source === 'server' && failed && failed.userId === userId ? failed.error : null
}

/**
 * A signed-in session at a real (non-demo) school (Prompt 8): screens backed only by the demo school's mock data must
 * not show its numbers there. The demo school (is_demo) and the dev switcher keep the mock. Until the status loads, the
 * session's school address decides (the demo school is aarambh).
 */
export function useIsRealSchool(): boolean {
  const source = useSession((s) => s.source)
  const subdomain = useSession((s) => s.school?.subdomain)
  const status = useSchoolStatus()
  if (source !== 'server') return false
  // Nothing known yet (no status, no school in the session): keep the default view rather than guess.
  if (!status && !subdomain) return false
  return !(status?.isDemo ?? subdomain === DEMO_SCHOOL)
}

/** The school's name for the shell: the server's in a signed-in session (fresh from /school once loaded), else null. */
export function useServerSchoolName(): string | null {
  const source = useSession((s) => s.source)
  const sessionName = useSession((s) => s.school?.name)
  const status = useSchoolStatus()
  if (source !== 'server') return null
  return status?.name ?? sessionName ?? null
}

/** After the school's profile is saved: its name everywhere the shell reads it, without waiting for /school. */
export function applySchoolName(name: string): void {
  useSchoolStatusStore.setState((s) => (s.status ? { status: { ...s.status, name } } : s))
  useSession.setState((s) => (s.school ? { school: { ...s.school, name } } : s))
}
