// The app session's tokens. They live in expo-secure-store (the Android Keystore) and nowhere else: never in
// AsyncStorage, the query cache, logs or prefs. Role and roles, which aren't secret, go in prefs.
//
// Only the two tokens are kept. accessExpiresAt is not: every expiry is the server's decision, and the app refreshes
// on a 401 only, never by comparing a time with the phone's clock.
import * as SecureStore from 'expo-secure-store'
import type { AppTokens } from '@shared/app-auth'

const ACCESS_KEY = 'zocampus.access'
const REFRESH_KEY = 'zocampus.refresh'

export interface StoredTokens {
  access: string
  refresh: string
}

// Read once per launch; every request needs the access token, and the Keystore is slow to ask each time.
let cache: StoredTokens | null | undefined

export async function saveTokens(t: Pick<AppTokens, 'accessToken' | 'refreshToken'>): Promise<void> {
  await SecureStore.setItemAsync(ACCESS_KEY, t.accessToken)
  await SecureStore.setItemAsync(REFRESH_KEY, t.refreshToken)
  cache = { access: t.accessToken, refresh: t.refreshToken }
}

export async function readTokens(): Promise<StoredTokens | null> {
  if (cache !== undefined) return cache
  const [access, refresh] = await Promise.all([
    SecureStore.getItemAsync(ACCESS_KEY),
    SecureStore.getItemAsync(REFRESH_KEY),
  ])
  cache = access && refresh ? { access, refresh } : null
  return cache
}

export async function clearTokens(): Promise<void> {
  cache = null
  await Promise.all([SecureStore.deleteItemAsync(ACCESS_KEY), SecureStore.deleteItemAsync(REFRESH_KEY)])
}
