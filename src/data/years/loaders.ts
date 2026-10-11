// The school's academic years for the top bar's year select and the "you are looking at another year" banner
// (Prompt 34). In a mock session nothing is fetched: the dev switcher keeps the mock's list.
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ApiAcademicYears, ApiYear } from '@shared/rollover'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { yearsApi, type YearsApi } from './api'
import { selectYear } from './select'

export const yearsKeys = {
  all: ['years'] as const,
  list: ['years', 'list'] as const,
}

export function loadYears(api: YearsApi = yearsApi): Promise<ApiAcademicYears> {
  return api.list()
}

/**
 * The year a stored choice stands for: one of the school's years that isn't the current one. Anything else (a label
 * the school doesn't have, a year that has since become the current one, nothing stored) is the current year: null.
 */
export function resolveViewYear(years: ApiAcademicYears, stored: string | null): ApiYear | null {
  if (!stored || stored === years.current) return null
  const year = years.years.find((y) => y.label === stored)
  return year && year.state !== 'current' ? year : null
}

export interface AcademicYearsView {
  /** False in a mock session, and until the school's years have answered. */
  loaded: boolean
  /** Newest first. */
  years: ApiYear[]
  /** The school's current year ("2026-27"), or null for a school with none yet. */
  current: string | null
  /** The other year being looked at, or null for the current one. */
  viewing: ApiYear | null
  /** The stored choice before the years have loaded (the banner already says which year the screen is for). */
  pendingLabel: string | null
}

const NONE: AcademicYearsView = { loaded: false, years: [], current: null, viewing: null, pendingLabel: null }

/**
 * The school's years and the one in view. Once the list has answered, a stored choice that no longer stands (the
 * school has no such year, or it is now the current one) falls back to the current year.
 */
export function useAcademicYears(): AcademicYearsView {
  const source = useDataSource()
  const stored = useSession((s) => s.viewYear)
  const query = useQuery({ queryKey: yearsKeys.list, queryFn: () => loadYears(), enabled: source === 'api', staleTime: 5 * 60_000 })
  const data = source === 'api' ? query.data : undefined
  const viewing = data ? resolveViewYear(data, stored) : null
  const stale = Boolean(data && stored && !viewing)
  useEffect(() => {
    if (stale) selectYear(null)
  }, [stale])
  if (source !== 'api') return NONE
  if (!data) return { ...NONE, pendingLabel: stored }
  return { loaded: true, years: data.years, current: data.current, viewing, pendingLabel: null }
}
