// The app's API client: the shared request core (shared/api/client.ts) with the app's auth adapter.
//
// - Every call carries Authorization: Bearer <access token>, X-School, X-Device-Id and X-App-Version.
// - A 401 starts one refresh shared by every caller waiting on one (single flight): two screens waking together must
//   not both present the same refresh token, because the server treats the second as reuse and revokes the session.
//   On success the new tokens are saved and each waiting call is sent once more; on refresh_invalid or
//   refresh_reused the tokens are cleared and the app goes back to sign-in. A refresh that fails for any other
//   reason (offline, the server busy) keeps the tokens: the call fails, and the next one tries again.
// - The phone's clock is never consulted: a token is expired when the server says so (a 401), not before.
import { randomUUID } from 'expo-crypto'
import { createApiCore, type AuthAdapter, type FetchLike, type ResponseLike } from '@shared/api/client'
import { APP_HEADERS, AppTokens } from '@shared/app-auth'
import { config } from '../config'
import { traceFetch } from '../reporting'
import { prefsReady, usePrefs, type PrefsStore } from '../store/prefs'
import { clearTokens, readTokens, saveTokens } from './tokens'

export interface AppApiOptions {
  /** The API host, e.g. https://api.staging.zocampus.in (routes live under /api). */
  baseUrl: string
  fetch: FetchLike
  versionCode: number
  prefs?: PrefsStore
}

/** Refresh answers after which the session is over (anything else is worth trying again later). */
const SESSION_ENDED = new Set(['refresh_invalid', 'refresh_reused'])

async function errorCode(response: ResponseLike): Promise<string | null> {
  try {
    const body = (await response.json()) as { error?: { code?: unknown } } | null
    return typeof body?.error?.code === 'string' ? body.error.code : null
  } catch {
    return null
  }
}

export function createAppApi({ baseUrl, fetch: fetchImpl, versionCode, prefs = usePrefs }: AppApiOptions) {
  const apiBase = `${baseUrl}/api`
  const listeners = new Set<() => void>()
  const okListeners = new Set<() => void>()
  let inflight: Promise<boolean> | null = null

  async function deviceHeaders(): Promise<Record<string, string>> {
    await prefsReady(prefs)
    return { [APP_HEADERS.deviceId]: prefs.getState().deviceId, 'x-app-version': String(versionCode) }
  }

  /**
   * The session is over: forget it here (tokens, role) and tell the app's listeners, once per ending, keeping the
   * school and device id. A second call with nothing left to forget does nothing. `silent` skips the listeners, for
   * an ending the caller navigates from itself (changing school).
   */
  async function endSession({ silent = false }: { silent?: boolean } = {}): Promise<void> {
    const hadSession = (await readTokens()) !== null || prefs.getState().role !== null
    if (!hadSession) return
    await clearTokens()
    prefs.getState().clearSession()
    if (silent) return
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // One listener's failure must not stop the others.
      }
    }
  }

  async function refreshOnce(): Promise<boolean> {
    const tokens = await readTokens()
    if (!tokens) return false
    let response: ResponseLike
    try {
      response = await fetchImpl(`${apiBase}/v1/auth/app/refresh`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', ...(await deviceHeaders()) },
        body: JSON.stringify({ refreshToken: tokens.refresh }),
        credentials: 'omit',
      })
    } catch {
      return false // Offline: keep the session and try again on the next call.
    }
    if (response.status >= 200 && response.status < 300) {
      let parsed: AppTokens
      try {
        parsed = AppTokens.parse(await response.json())
      } catch {
        return false
      }
      await saveTokens(parsed)
      prefs.getState().setSession(parsed.role, parsed.roles)
      return true
    }
    const code = await errorCode(response)
    // A refresh token the server no longer takes (used, unknown, expired, or not even well formed) ends the session.
    if ((code && SESSION_ENDED.has(code)) || response.status === 401 || code === 'validation_failed') {
      await endSession()
    }
    return false
  }

  async function baseHeaders(): Promise<Record<string, string>> {
    const headers = await deviceHeaders()
    const school = prefs.getState().school
    if (school) headers[APP_HEADERS.school] = school.subdomain
    return headers
  }

  const auth: AuthAdapter = {
    credentials: 'omit',
    async headers() {
      const headers = await baseHeaders()
      const tokens = await readTokens()
      if (tokens) headers.authorization = `Bearer ${tokens.access}`
      return headers
    },
    async onUnauthorized({ headers }) {
      // A call sent without a token has nothing to refresh.
      const refused = headers.authorization
      if (!refused) return false
      const tokens = await readTokens()
      if (!tokens) return false
      // Another caller already refreshed since this call was sent: send it again with the new token.
      if (refused !== `Bearer ${tokens.access}`) return true
      inflight ??= refreshOnce().finally(() => {
        inflight = null
      })
      return inflight
    },
  }

  // A signed-in call that got a 2xx answer: the API is reachable again (the offline outbox flushes on it).
  const observedFetch: FetchLike = async (url, init) => {
    const response = await fetchImpl(url, init)
    if (response.status >= 200 && response.status < 300) {
      for (const listener of okListeners) {
        try {
          listener()
        } catch {
          // A listener's failure must not fail the call.
        }
      }
    }
    return response
  }

  const api = createApiCore({ baseUrl: apiBase, fetch: observedFetch, auth, newKey: randomUUID })

  // The calls made before anyone is signed in (find a school, the minimum version, sign-in itself) never carry a
  // token: a session left over from another school must not travel with them.
  const publicAuth: AuthAdapter = { credentials: 'omit', headers: baseHeaders }
  const publicApi = createApiCore({ baseUrl: apiBase, fetch: fetchImpl, auth: publicAuth, newKey: randomUUID })

  return {
    api,
    /** For /v1/schools/lookup, /v1/app/config and /v1/auth/app/{otp,password}/*: no Authorization, ever. */
    publicApi,
    /** Called when the session ends on its own (a refused refresh). Returns the unsubscribe. */
    onSignedOut(listener: () => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Called after every signed-in call the server answered with a 2xx. Returns the unsubscribe. */
    onResponseOk(listener: () => void): () => void {
      okListeners.add(listener)
      return () => okListeners.delete(listener)
    },
    /** Forget the session locally (sign-out has already told the server, or couldn't). */
    endSession,
  }
}

export type AppApi = ReturnType<typeof createAppApi>

/** The app's one client, on this build's API host. */
export const appApi: AppApi = createAppApi({
  baseUrl: config.apiBase,
  // React Native's fetch, wrapped so the shared core's narrower types fit (its signal is typed loosely), and traced
  // by route pattern while reporting is on (src/reporting.ts).
  fetch: traceFetch((url, init) => fetch(url, init as RequestInit)),
  versionCode: config.versionCode,
})

export const api = appApi.api
export const publicApi = appApi.publicApi
