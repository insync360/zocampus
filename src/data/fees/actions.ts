// The fee-setup store actions as API mutations (Prompt 16). Same names as the mock store's actions (updateFeeHead,
// setFeeHeads, updateRouteFee), but async: in an API session each one saves through the API (a new version of the
// class's structure, or the route's fee; both apply to new accounts only), puts the answer in the fees cache and
// invalidates the fee queries; in a mock session it runs the store action, as before.
//
// A structure save names the version it was made on (baseVersion). If someone saved the class in the meantime the API
// answers 409; the setup is loaded again so the screen shows the newer version, and the error reaches the screen.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiFeeHead, ApiInstalmentPlan, GenerateAccountsResult } from '@shared/fee-setup'
import type { FeeHeadSetting } from '@/mock/types'
import { ApiError } from '@/lib/api'
import { useDataStore } from '@/store/data'
import { useFeesCache } from '@/store/feesCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { feesApi, type FeesApi } from './api'
import { feesKeys, loadCache } from './loaders'
import { categoryByName, toPaise } from './normalize'
import { cachedClassFees, routeAppId } from './read'

export interface FeeActions {
  /** Changes one head of a class (a new version of its structure; new accounts only). */
  updateFeeHead: (className: string, index: number, patch: Partial<FeeHeadSetting>) => Promise<void>
  /** Replaces a class's heads ("Copy from previous year" passes the year it copied). */
  setFeeHeads: (className: string, heads: FeeHeadSetting[], options?: { copiedFrom?: string }) => Promise<void>
  /** A route's annual transport fee (new accounts only). */
  updateRouteFee: (routeId: string, amount: number) => Promise<void>
  /**
   * A class's instalment plan (API sessions). For a class with a structure it is saved as a new version; for a class
   * with none yet it is kept until the first head is saved with it ('draft').
   */
  setInstalmentPlan: (className: string, plan: { name: string; dueDate: string }[]) => Promise<'saved' | 'draft'>
  /** An account for every enrolled student without one this year (API sessions; null in a mock session). */
  generateFeeAccounts: () => Promise<GenerateAccountsResult | null>
}

function mockActions(): FeeActions {
  const store = () => useDataStore.getState()
  return {
    updateFeeHead: async (className, index, patch) => store().updateFeeHead(className, index, patch),
    setFeeHeads: async (className, heads) => store().setFeeHeads(className, heads),
    updateRouteFee: async (routeId, amount) => store().updateRouteFee(routeId, amount),
    // The mock's term dates are fixed and its accounts already exist.
    setInstalmentPlan: async () => 'saved',
    generateFeeAccounts: async () => null,
  }
}

export function apiActions(api: FeesApi = feesApi, client: QueryClient = appQueryClient): FeeActions {
  const refresh = () => client.invalidateQueries({ queryKey: feesKeys.all })
  const classOf = (className: string) => {
    const cls = cachedClassFees(className)
    if (!cls) throw new NotOnSchoolOsError(`Class ${className} isn't on School OS. Reload the page and try again.`)
    return cls
  }
  /** Saves a class's heads as a new version; a 409 (someone saved first) reloads the setup before it is thrown. */
  async function save(className: string, heads: ApiFeeHead[], copiedFrom?: string) {
    const live = loadCache()
    const cls = classOf(className)
    // A class's first structure needs a plan: the one set for it on the tab, else another class's (schools usually share
    // their term dates).
    const instalments: ApiInstalmentPlan[] | undefined = cls.structure
      ? undefined
      : (live().draftPlans[cls.classId] ?? live().setup?.classes.find((c) => c.structure)?.structure?.instalments)
    try {
      const saved = await api.saveStructure(cls.classId, {
        baseVersion: cls.structure?.version ?? null,
        heads,
        ...(instalments ? { instalments } : {}),
        ...(copiedFrom ? { copiedFrom } : {}),
      })
      live().putClass(saved)
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) await refresh()
      throw error
    }
    await refresh()
  }
  return {
    updateFeeHead: async (className, index, patch) => {
      const current = classOf(className).structure?.heads ?? []
      if (!current[index]) throw new NotOnSchoolOsError('This fee head has changed. Reload the page and try again.')
      const heads = current.map((h, i) =>
        i !== index
          ? h
          : {
              ...h,
              ...(patch.name !== undefined ? { name: patch.name } : {}),
              ...(patch.amount !== undefined ? { amountPaise: toPaise(patch.amount) } : {}),
              ...(patch.frequency !== undefined ? { frequency: patch.frequency } : {}),
            },
      )
      await save(className, heads)
    },
    setFeeHeads: async (className, heads, options) => {
      const cls = classOf(className)
      const setup = useFeesCache.getState().setup
      const previous = setup?.previous.find((p) => p.classId === cls.classId)?.heads ?? []
      const known = [...(cls.structure?.heads ?? []), ...previous]
      const body: ApiFeeHead[] = heads.map((h) => ({
        name: h.name,
        category: known.find((k) => k.name.toLowerCase() === h.name.toLowerCase())?.category ?? (h.busOnly ? 'transport' : categoryByName(h.name)),
        amountPaise: toPaise(h.amount),
        frequency: h.frequency,
      }))
      await save(className, body, options?.copiedFrom)
    },
    updateRouteFee: async (routeId, amount) => {
      const live = loadCache()
      const row = live().setup?.routeFees.find((r) => routeAppId(r) === routeId)
      if (!row) throw new NotOnSchoolOsError("This route isn't on School OS. Reload the page and try again.")
      const saved = await api.saveRouteFee(row.id, { amountPaise: toPaise(amount) })
      live().putRoute(saved)
      await refresh()
    },
    setInstalmentPlan: async (className, plan) => {
      const live = loadCache()
      const cls = classOf(className)
      const instalments = plan.map((p, i) => ({ seq: i + 1, name: p.name.trim(), dueDate: p.dueDate }))
      if (!cls.structure) {
        live().setDraftPlan(cls.classId, instalments)
        return 'draft'
      }
      try {
        const saved = await api.saveStructure(cls.classId, {
          baseVersion: cls.structure.version,
          heads: cls.structure.heads,
          instalments,
        })
        live().putClass(saved)
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) await refresh()
        throw error
      }
      await refresh()
      return 'saved'
    },
    generateFeeAccounts: async () => {
      const result = await api.generateAccounts({})
      await refresh()
      return result
    },
  }
}

export function feeActions(source: DataSource): FeeActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The fee-setup actions for the current session's data source. */
export function useFeeActions(): FeeActions {
  const source = useDataSource()
  return useMemo(() => feeActions(source), [source])
}
