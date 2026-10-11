// The year rollover's writes (Prompt 34): make the next year ready, copy fee structures, save the office's decisions,
// commit. API sessions only: there is no mock rollover, and in a dev-switcher session these refuse.
//
// A commit changes every "this year" answer in the app at once, so it ends like a session change: the year in view
// goes back to the current one, both caches are emptied and what is on screen loads again.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiRolloverCommit, CommitRolloverBody, RolloverDecisionsBody } from '@shared/rollover'
import { newIdempotencyKey } from '@/lib/api'
import { useSession } from '@/store/session'
import { queryClient as appQueryClient, reloadAllData } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import type { WriteOptions } from '@/data/people/actions'
import { yearsKeys } from '@/data/years/loaders'
import { selectYear } from '@/data/years/select'
import { rolloverApi, type PrepareResult, type RolloverApi } from './api'
import { rolloverKeys } from './loaders'
import { chunk, commitRefusal, DECISIONS_PER_CALL } from './read'

export type Decision = RolloverDecisionsBody['decisions'][number]

export interface RolloverActions {
  /** Safe to run again: it adds only what is missing. */
  prepare: (copyTimetable: boolean, options?: WriteOptions) => Promise<PrepareResult>
  /** The class names whose fee structure was copied. */
  copyFeeStructures: (options?: WriteOptions) => Promise<string[]>
  /** How many students' decisions changed. */
  saveDecisions: (decisions: Decision[], options?: WriteOptions) => Promise<number>
  /** `options.idempotencyKey`: one per attempt of the confirm dialog, sent again on a retry after a lost answer. */
  commit: (body: CommitRolloverBody, options?: WriteOptions) => Promise<ApiRolloverCommit>
}

/** Back to the current year with nothing cached: every screen's "this year" is the new year now. */
function afterCommit(): void {
  if (useSession.getState().viewYear) selectYear(null)
  else reloadAllData()
}

export function apiActions(api: RolloverApi = rolloverApi, client: QueryClient = appQueryClient, reload: () => void = afterCommit): RolloverActions {
  const refreshPlan = () => Promise.all([client.invalidateQueries({ queryKey: rolloverKeys.plan }), client.invalidateQueries({ queryKey: rolloverKeys.status })])

  return {
    async prepare(copyTimetable, options = {}) {
      const result = await api.prepare({ copyTimetable }, options.idempotencyKey ?? newIdempotencyKey())
      client.setQueryData(rolloverKeys.status, result.status)
      // The new year is one of the school's years now (the year select offers it), and there is a plan to load.
      await Promise.all([client.invalidateQueries({ queryKey: rolloverKeys.plan }), client.invalidateQueries({ queryKey: yearsKeys.all })])
      return result
    },

    async copyFeeStructures(options = {}) {
      const { copied } = await api.copyFeeStructures(options.idempotencyKey ?? newIdempotencyKey())
      await refreshPlan()
      return copied
    },

    async saveDecisions(decisions, options = {}) {
      if (!decisions.length) return 0
      const parts = chunk(decisions, DECISIONS_PER_CALL)
      let changed = 0
      try {
        for (const [i, part] of parts.entries()) {
          // The form's key for a single call; several calls each need their own.
          const key = i === 0 && options.idempotencyKey ? options.idempotencyKey : newIdempotencyKey()
          changed += (await api.saveDecisions({ decisions: part }, key)).changed
        }
      } finally {
        // Also after a failure part of the way: the plan on screen must show what was saved.
        await client.invalidateQueries({ queryKey: rolloverKeys.plan })
      }
      return changed
    },

    async commit(body, options = {}) {
      let result: ApiRolloverCommit
      try {
        result = await api.commit(body, options.idempotencyKey ?? newIdempotencyKey())
      } catch (error) {
        // The plan moved, or a check came up: what is on screen is out of date.
        const refusal = commitRefusal(error)
        if (refusal?.kind === 'plan_changed' || refusal?.kind === 'blocked') await refreshPlan()
        throw error
      }
      // Committed now, or found already rolled over: either way the school is in its new year.
      reload()
      await Promise.all([client.invalidateQueries({ queryKey: yearsKeys.all }), client.invalidateQueries({ queryKey: rolloverKeys.all })])
      return result
    },
  }
}

function mockActions(): RolloverActions {
  const refuse = async (): Promise<never> => {
    throw new Error('The year rollover runs on a signed-in school.')
  }
  return { prepare: refuse, copyFeeStructures: refuse, saveDecisions: refuse, commit: refuse }
}

export function rolloverActions(source: DataSource): RolloverActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The rollover actions for the current session's data source. */
export function useRolloverActions(): RolloverActions {
  const source = useDataSource()
  return useMemo(() => rolloverActions(source), [source])
}
