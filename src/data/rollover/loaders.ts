// Loaders for the year rollover wizard (/admin/rollover, Prompt 34): where the school stands, and the dry run. The
// answers stay in the query cache as the API gave them (one screen reads them; there is no selector in '@/mock' and
// no zustand cache). In a mock session nothing is fetched: the wizard says it runs on a signed-in school.
//
// The fetch functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery } from '@tanstack/react-query'
import type { ApiRolloverPlan, ApiRolloverStatus } from '@shared/rollover'
import { ApiError } from '@/lib/api'
import { useDataSource } from '@/data/source'
import { fromQuery, READY, type Loader } from '@/data/loader'
import { rolloverApi, type RolloverApi } from './api'

export const rolloverKeys = {
  all: ['rollover'] as const,
  status: ['rollover', 'status'] as const,
  plan: ['rollover', 'plan'] as const,
}

/** Where the school stands. Null when the role may not see the rollover (403). */
export async function loadRolloverStatus(api: RolloverApi = rolloverApi): Promise<ApiRolloverStatus | null> {
  try {
    return await api.status()
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return null
    throw error
  }
}

/** The plan refused because the next year hasn't been made ready yet (409, `details.reason === 'not_prepared'`). */
export function isNotPrepared(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && (error.details as { reason?: unknown } | null | undefined)?.reason === 'not_prepared'
}

/** The dry run. Null until the next year has been made ready, and for a role that may not see it. */
export async function loadRolloverPlan(api: RolloverApi = rolloverApi): Promise<ApiRolloverPlan | null> {
  try {
    return await api.plan()
  } catch (error) {
    if (isNotPrepared(error) || (error instanceof ApiError && error.status === 403)) return null
    throw error
  }
}

/** Gates the wizard. `status` is null in a mock session and for a role the API refuses. */
export function useRolloverStatusLoader(): { loader: Loader; status: ApiRolloverStatus | null } {
  const source = useDataSource()
  const query = useQuery({ queryKey: rolloverKeys.status, queryFn: () => loadRolloverStatus(), enabled: source === 'api', staleTime: 0 })
  if (source !== 'api') return { loader: READY, status: null }
  return { loader: fromQuery(query), status: query.data ?? null }
}

export interface RolloverPlanView {
  /** Undefined until it answers; null when there is no plan yet (not prepared). */
  plan: ApiRolloverPlan | null | undefined
  loading: boolean
  /** A reload is running over the plan on screen. */
  refreshing: boolean
  failed: boolean
  reload: () => Promise<ApiRolloverPlan | null | undefined>
}

/**
 * The dry run, read again at every opening of the wizard (staleTime 0: other people's work changes it, and the
 * commit is refused when it has moved). `enabled`: once the next year has been made ready.
 */
export function useRolloverPlan(enabled: boolean): RolloverPlanView {
  const source = useDataSource()
  const on = source === 'api' && enabled
  const query = useQuery({ queryKey: rolloverKeys.plan, queryFn: () => loadRolloverPlan(), enabled: on, staleTime: 0 })
  return {
    plan: on ? query.data : undefined,
    loading: on && query.isPending,
    refreshing: on && query.isFetching && !query.isPending,
    failed: on && query.isError && query.data === undefined,
    reload: async () => (await query.refetch()).data,
  }
}
