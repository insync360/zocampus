// Where the app opens: the update screen, the school finder, sign-in, or the role's home, in that order.
import type { Href } from 'expo-router'
import { AppConfig, type AppRole } from '@shared/app-auth'
import type { ApiCore } from '@shared/api/client'
import { homeFor } from './session'

export interface LaunchState {
  /** null when /app/config couldn't be read (offline): the app opens anyway. */
  minVersionCode: number | null
  versionCode: number
  hasSchool: boolean
  hasTokens: boolean
  role: AppRole | null
}

export function launchRoute(s: LaunchState): Href {
  if (s.minVersionCode !== null && s.minVersionCode > s.versionCode) return '/update-required'
  if (!s.hasSchool) return '/school'
  if (!s.hasTokens || !s.role) return '/sign-in'
  return homeFor(s.role)
}

/** Tokens are on the phone but prefs no longer say whose (prefs cleared, Keystore kept): they can't be routed. */
export const orphanedTokens = (s: Pick<LaunchState, 'hasTokens' | 'role'>) => s.hasTokens && !s.role

/** The lowest build the server still serves, or null when it can't be asked right now. */
export async function fetchMinVersion(api: ApiCore): Promise<number | null> {
  try {
    return AppConfig.parse(await api.get('/v1/app/config')).minVersionCode
  } catch {
    return null
  }
}
