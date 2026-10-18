// The app's one TanStack Query client (Prompt 9). Loaders use it to fetch; mutations invalidate its queries so the
// screens refresh. When the person, role or school changes (sign-in, sign-out, a role switch), the query cache, the
// people cache and the attendance cache are cleared, so nobody sees the previous session's records.
import { QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { clearPersonalData } from '@/lib/personalData'
import { usePeopleCache } from '@/store/peopleCache'
import { useAttendanceCache } from '@/store/attendanceCache'
import { useAttendanceOfficeCache } from '@/store/attendanceOfficeCache'
import { useTimetableCache } from '@/store/timetableCache'
import { useCommsCache } from '@/store/commsCache'
import { useLearningCache } from '@/store/learningCache'
import { useThreadsCache } from '@/store/threadsCache'
import { useFeesCache } from '@/store/feesCache'
import { useExamsCache } from '@/store/examsCache'
import { useDashboardsCache } from '@/store/dashboardsCache'
import { useResultsCache } from '@/store/resultsCache'
import { useHrCache } from '@/store/hrCache'
import { usePayrollCache } from '@/store/payrollCache'
import { useSession } from '@/store/session'

/** Retry a failed load once, but never a refusal (4xx): asking again gets the same answer. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false
  return failureCount < 1
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Screens share loads within half a minute; a mutation invalidates what it changed straight away.
      staleTime: 30_000,
      retry: shouldRetry,
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  },
})

/** Who the cached data belongs to. */
export function sessionIdentity(
  s: Pick<ReturnType<typeof useSession.getState>, 'source' | 'currentUser' | 'serverRole' | 'school'> & {
    support?: { grantId: string } | null
  },
): string {
  // A support view (Prompt 33) is its own identity: what it loaded never outlives it, nor does a person's data enter it.
  return [s.source ?? '', s.currentUser?.id ?? '', s.serverRole ?? '', s.school?.subdomain ?? '', s.support?.grantId ?? ''].join('|')
}

let installed = false

/** Clears both caches whenever the session's identity changes. Called once from main.tsx. */
export function clearCachesOnSessionChange(): void {
  if (installed) return
  installed = true
  let identity = sessionIdentity(useSession.getState())
  useSession.subscribe((state) => {
    const next = sessionIdentity(state)
    if (next === identity) return
    identity = next
    // Loads still in flight are cancelled; one that answers anyway can't write (the cache's generation moved on).
    void queryClient.cancelQueries()
    queryClient.clear()
    // Prompt 38: and what the device itself holds of that person (shown notifications, the icon's count, any cache
    // entry that isn't a static build file).
    void clearPersonalData()
    usePeopleCache.getState().reset()
    useAttendanceCache.getState().reset()
    useAttendanceOfficeCache.getState().reset()
    useTimetableCache.getState().reset()
    useCommsCache.getState().reset()
    useLearningCache.getState().reset()
    useThreadsCache.getState().reset()
    useFeesCache.getState().reset()
    useExamsCache.getState().reset()
    useDashboardsCache.getState().reset()
    useResultsCache.getState().reset()
    useHrCache.getState().reset()
    usePayrollCache.getState().reset()
  })
}
