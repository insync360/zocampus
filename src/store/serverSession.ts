// The real session (Prompt 5): the session store learns who is signed in from GET /api/v1/me, through the plain
// fetch client (TanStack Query arrives in Prompt 9). Signing out ends the server session too.
import type { MeResponse } from '@shared/auth'
import { api, ApiError } from '@/lib/api'
import { authApi } from '@/lib/authApi'
import { supportApi } from '@/lib/supportApi'
import { disableDevicePush } from '@/data/notifications/device'
import { ROLE_PROFILES, useSession } from './session'

/**
 * Asks the API who is signed in and updates the store. Returns the person, or null when signed out. A network
 * failure (no API running, offline) leaves the store as it was.
 */
export async function refreshServerSession(): Promise<MeResponse | null> {
  try {
    const me = await api.get<MeResponse>('/v1/me', { currentYear: true })
    useSession.getState().applyServerSession(me)
    return me
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      // A support view whose access ended (support_ended) is handled by the app-wide listener (endSupportView): it
      // signs out here and shows why. A stored support view the server no longer knows ends the same way.
      // The server session ended (expired, signed out elsewhere, password reset): so does this one.
      if (useSession.getState().support) endSupportView()
      else if (useSession.getState().source === 'server') useSession.getState().signOut()
      return null
    }
    return null
  }
}

/**
 * A support view is over (Prompt 33): the school revoked it, its time ran out, or the team member left. The session
 * here is dropped at once, so nothing of the school stays on screen, and the page says what happened.
 */
export function endSupportView(): void {
  useSession.getState().signOut()
  // A full navigation: every screen's loaded data goes with the page.
  if (globalThis.location && globalThis.location.pathname !== '/support/ended') globalThis.location.replace('/support/ended')
}

/** Leaves a support view: the server ends that session, then this browser forgets it. */
export async function leaveSupportView(): Promise<void> {
  await supportApi.exit().catch(() => undefined)
  endSupportView()
}

/** Signs out here and, for a real session, on the server. */
export async function signOutEverywhere(): Promise<void> {
  // A support view has no school session to sign out of: "Sign out" leaves the view.
  if (useSession.getState().support) return leaveSupportView()
  if (useSession.getState().source === 'server') {
    // Prompt 15: this device stops getting the person's pushes (bounded, so sign-out never hangs on it).
    await Promise.race([disableDevicePush(), new Promise((resolve) => setTimeout(resolve, 2_000))])
    await authApi.signOut().catch(() => undefined)
  }
  useSession.getState().signOut()
}

/** Where the signed-in role lands. */
export function homeForCurrentRole(): string {
  const role = useSession.getState().currentRole
  return role ? ROLE_PROFILES[role].home : '/sign-in'
}
