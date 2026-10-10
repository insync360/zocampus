// Loaders for the fee screens (Prompt 16). Fees → Structure calls useFeeSetupLoader(): it fetches GET /v1/fees/setup
// through TanStack Query, writes the answer into the fees cache (src/store/feesCache.ts) and reports a Loader for
// <LoadGate>. In a mock session nothing is fetched and the loader is ready at once (the selectors read the store).
// The other fee tabs stay on the mock until Prompts 17–20.
import { useQuery } from '@tanstack/react-query'
import { useFeesCache } from '@/store/feesCache'
import { useDataSource } from '@/data/source'
import { fromQuery, READY, type Loader } from '@/data/loader'
import { StaleLoadError } from '@/data/people/loaders'
import { feesApi, type FeesApi } from './api'

export const feesKeys = {
  all: ['fees'] as const,
  setup: ['fees', 'setup'] as const,
  /** Prompt 20: the summary, defaulters and reports (src/data/fees/reports.ts). */
  reports: ['fees', 'reports'] as const,
}

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
export function loadCache() {
  const generation = useFeesCache.getState().generation
  return () => {
    const state = useFeesCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

/** The current year's fee setup: every class's structure, last year's heads, route fees and one-time heads. */
export async function loadFeeSetup(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const setup = await api.setup()
  cache().ingestSetup(setup)
  return setup.classes.length
}

/** /admin/fees?tab=structure. */
export function useFeeSetupLoader(): Loader {
  const source = useDataSource()
  const setup = useQuery({ queryKey: feesKeys.setup, queryFn: () => loadFeeSetup(), enabled: source === 'api' })
  return source === 'api' ? fromQuery(setup) : READY
}
