// What a screen's loader reports to <LoadGate> (src/data/LoadGate.tsx): still loading for the first time, failed (with
// a retry), or ready. Module-agnostic: every module's loaders return one (docs/backend/ui-migration-pattern.md).
import type { UseQueryResult } from '@tanstack/react-query'

export interface Loader {
  status: 'pending' | 'error' | 'success'
  error: unknown
  retry: () => void
}

export const READY: Loader = { status: 'success', error: null, retry: () => undefined }

/**
 * A query as a Loader. Only the first load shows as pending; a background refetch keeps the data on screen, and a
 * failed refetch after a good load keeps it too (the next load tries again).
 */
export function fromQuery(query: Pick<UseQueryResult, 'isPending' | 'isError' | 'error' | 'data' | 'refetch'>): Loader {
  if (query.isError && query.data === undefined) return { status: 'error', error: query.error, retry: () => void query.refetch() }
  if (query.isPending) return { status: 'pending', error: null, retry: () => void query.refetch() }
  return { status: 'success', error: null, retry: () => void query.refetch() }
}

/**
 * A loader whose refusal (403: the school's permission table hides it from this role) doesn't fail the page: the
 * screen opens and says "Not shown for your role" where the data would be. Any other failure still shows.
 */
export function allowRefused(loader: Loader): Loader {
  const refused = loader.status === 'error' && (loader.error as { status?: number } | null)?.status === 403
  return refused ? READY : loader
}

/** Several loaders as one: an error wins (retry re-runs the failed ones), then pending, then ready. */
export function combineLoaders(...loaders: Loader[]): Loader {
  const failed = loaders.filter((l) => l.status === 'error')
  if (failed.length) return { status: 'error', error: failed[0]!.error, retry: () => failed.forEach((l) => l.retry()) }
  if (loaders.some((l) => l.status === 'pending')) return { status: 'pending', error: null, retry: () => loaders.forEach((l) => l.retry()) }
  return READY
}
