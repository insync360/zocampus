// TanStack Query for the app, persisted to AsyncStorage so screens open with the last data offline.
// The cache holds API answers only, never tokens (those are in the secure store: src/api/tokens.ts).
// It is dropped after 7 days, and on every new build (the buster is the versionCode), since a new build may read
// answers differently.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import type { PersistQueryClientOptions } from '@tanstack/react-query-persist-client'
import { ApiError } from '@shared/api/client'
import { config } from '../config'
import { isUnexpectedError, reportError } from '../reporting'

const DAY_MS = 24 * 3600 * 1000
export const CACHE_MAX_AGE_MS = 7 * DAY_MS
export const CACHE_KEY = 'zocampus.query-cache'

// Unexpected failures reach Crashlytics (scrubbed: src/reporting.ts). A 4xx refusal is the screen's to show, and being
// offline is normal on a school phone: neither is reported.
const reportUnexpected = (where: string) => (error: unknown) => {
  if (isUnexpectedError(error)) reportError(error, where)
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: reportUnexpected('query') }),
  mutationCache: new MutationCache({ onError: reportUnexpected('mutation') }),
  defaultOptions: {
    queries: {
      // Kept at least as long as the persisted copy, or persisting would save nothing.
      gcTime: CACHE_MAX_AGE_MS,
      staleTime: 30_000,
      // A refusal (4xx) won't change on its own; network trouble and 5xx are worth two more tries.
      retry: (failures, error) =>
        failures < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
})

export function createQueryPersister({ throttleTime = 1000 }: { throttleTime?: number } = {}) {
  return createAsyncStoragePersister({ storage: AsyncStorage, key: CACHE_KEY, throttleTime })
}

export const queryPersister = createQueryPersister()

export const persistOptions: Omit<PersistQueryClientOptions, 'queryClient'> = {
  persister: queryPersister,
  maxAge: CACHE_MAX_AGE_MS,
  buster: String(config.versionCode),
}

/** Sign-out: nothing of the last person's stays on the phone. */
export async function clearQueryCache(): Promise<void> {
  queryClient.clear()
  await queryPersister.removeClient()
}
