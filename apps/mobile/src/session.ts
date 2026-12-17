// Signing in and out, and where each role lands.
import type { Href } from 'expo-router'
import { AppTokens, type AppRole } from '@shared/app-auth'
import { appApi, type AppApi } from './api/client'
import { clearQueryCache } from './api/queryClient'
import { readTokens, saveTokens } from './api/tokens'
import { config, type Variant } from './config'
import { registerPush, unregisterPush } from './push'
import { usePrefs, type PrefsStore, type SavedSchool } from './store/prefs'

/** Parents land on the parent home; teachers, principals and non-teaching staff on the staff home. */
export function homeFor(role: AppRole): Href {
  if (role === 'parent') return '/(parent)'
  // A sales executive has no Today: their app opens on Admissions (src/data/staff/tabs.ts).
  if (role === 'sales_executive') return '/(staff)/admissions'
  // A warden's app is the night roll call: Hostel and Me, no Today.
  if (role === 'warden') return '/(staff)/hostel'
  return '/(staff)'
}

/**
 * The school's web address for this build: where desk roles (and, for now, staff) use ZoCampus, and where the
 * simulated gateway's pay page lives. Staging builds talk to staging, so their schools are on <school>.staging.zocampus.in.
 */
export function schoolWebAddress(subdomain: string, variant: Variant = config.variant): string {
  return variant === 'staging' ? `https://${subdomain}.staging.zocampus.in` : `https://${subdomain}.zocampus.in`
}

/**
 * Keeps the tokens of a successful sign-in (secure store) and the role (prefs), then starts push registration in the
 * background. Returns where to go.
 */
export async function completeSignIn(
  body: unknown,
  { app = appApi, prefs = usePrefs }: { app?: AppApi; prefs?: PrefsStore } = {},
): Promise<Href> {
  const tokens = AppTokens.parse(body)
  await saveTokens(tokens)
  prefs.getState().setSession(tokens.role, tokens.roles)
  void registerPush({ api: app.api, prefs, variant: config.variant })
  return homeFor(tokens.role)
}

/**
 * Sign out: unregister this phone's push token, end the session on the server, then forget the tokens. The school
 * and device id are kept, so the next sign-in is one step. The server calls are best effort: being offline must not
 * stop anyone signing out of their phone.
 */
export async function signOut({ app = appApi }: { app?: AppApi } = {}): Promise<void> {
  await unregisterPush(app.api)
  try {
    await app.api.post('/v1/auth/app/sign-out')
  } catch {
    // Already ended, or offline: the tokens are forgotten below either way.
  }
  await app.endSession()
}

/**
 * Ends whatever session is on the phone without going to sign-in (the caller navigates): tells the server (best
 * effort, while the token and its school still go together), then forgets the tokens, the role and the cached data.
 */
export async function discardSession({ app = appApi }: { app?: AppApi } = {}): Promise<void> {
  if (await readTokens()) {
    await unregisterPush(app.api)
    try {
      await app.api.post('/v1/auth/app/sign-out')
    } catch {
      // Offline or already ended: forgotten here either way.
    }
  }
  await app.endSession({ silent: true })
  await clearQueryCache()
}

/**
 * Chooses (or clears) the school. A session belongs to one school, so moving to another ends it first: school A's
 * token must never be sent with X-School: b.
 */
export async function changeSchool(
  next: SavedSchool | null,
  { app = appApi, prefs = usePrefs }: { app?: AppApi; prefs?: PrefsStore } = {},
): Promise<void> {
  const current = prefs.getState().school
  if (current?.subdomain !== next?.subdomain) await discardSession({ app })
  prefs.getState().setSchool(next)
}
