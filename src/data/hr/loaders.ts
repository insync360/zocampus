// Loaders for Prompt 28's screens: the staff member's own leave and claims (/staff/me, Teacher Today's reminder), HR's
// leave, claims and holidays (/admin/hr, the admin staff profile), the principal's "Waiting for you" and People, and
// the timetable's who-is-away list. Each screen calls one hook; it fetches through TanStack Query, writes the
// normalized records into the cache (src/store/hrCache.ts) and reports a Loader for <LoadGate>. In a mock session
// nothing is fetched and the loader is ready at once (the selectors read the mock store).
//
// A refusal (403: a person without a staff record, a role that may not read HR) loads as empty, so the screen shows its
// own empty state rather than an error, and never the demo's data.
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { ApiLeaveContext } from '@shared/hr'
import { ApiError } from '@/lib/api'
import { useHrCache } from '@/store/hrCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { bridgeFor } from '@/data/people/bridge'
import { loadStaff, peopleKeys, StaleLoadError } from '@/data/people/loaders'
import { hrApi, type HrApi } from './api'
import { awayFrom, balancesFrom, claimFrom, holidayFrom, leaveRequestFrom, staffRefsFrom } from './normalize'

export const hrKeys = {
  all: ['hr'] as const,
  myLeave: ['hr', 'leave', 'me'] as const,
  balances: ['hr', 'leave', 'balances'] as const,
  requests: ['hr', 'leave', 'requests'] as const,
  away: (from: string, to: string) => ['hr', 'leave', 'away', from, to] as const,
  holidays: ['hr', 'holidays'] as const,
  myClaims: ['hr', 'claims', 'me'] as const,
  claims: ['hr', 'claims', 'all'] as const,
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
function hrLoadCache() {
  const generation = useHrCache.getState().generation
  return () => {
    const state = useHrCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

const refused = (error: unknown) => error instanceof ApiError && error.status === 403

function ingestContext(cache: ReturnType<typeof hrLoadCache>, context: ApiLeaveContext) {
  cache().ingestContext(
    { year: context.year, today: context.today, types: context.types, workingDays: context.calendar.workingDays },
    context.calendar.holidays.map(holidayFrom),
  )
}

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** The signed-in staff member's own leave: types, calendar, balances and requests. False when they have no staff record. */
export async function loadMyLeave(api: HrApi = hrApi): Promise<boolean> {
  const cache = hrLoadCache()
  try {
    const mine = await api.myLeave()
    const { refs, apiIds } = staffRefsFrom([mine.staff], bridge())
    const staffId = refs[0]!.id
    cache().ingestStaff(refs, apiIds)
    cache().setMyStaff(staffId)
    ingestContext(cache, mine)
    cache().ingestBalances({ [staffId]: balancesFrom(mine.balances, () => staffId)[staffId] ?? [] }, staffId)
    cache().ingestRequests(
      mine.requests.map((r) => leaveRequestFrom(r, bridge())),
      staffId,
    )
    return true
  } catch (error) {
    if (refused(error)) return false
    throw error
  }
}

/** Every current staff member's balances, with the types and the calendar (HR's table). */
export async function loadLeaveBalances(api: HrApi = hrApi): Promise<boolean> {
  const cache = hrLoadCache()
  try {
    const all = await api.leaveBalances()
    const { refs, apiIds } = staffRefsFrom(all.staff, bridge())
    cache().ingestStaff(
      refs,
      apiIds,
      refs.map((r) => r.id),
    )
    ingestContext(cache, all)
    const appIdOf = new Map(all.staff.map((s, i) => [s.id, refs[i]!.id]))
    const balances = balancesFrom(all.balances, (id) => appIdOf.get(id) ?? id)
    // Everyone listed has an entry, so "loaded with no balance" reads as zero rather than unknown.
    for (const r of refs) balances[r.id] ??= []
    cache().ingestBalances(balances, '*')
    return true
  } catch (error) {
    if (refused(error)) return false
    throw error
  }
}

/** Every staff leave request in the school. */
export async function loadLeaveRequests(api: HrApi = hrApi): Promise<number> {
  const cache = hrLoadCache()
  try {
    const list = await api.leaveRequests()
    const { refs, apiIds } = staffRefsFrom(
      list.map((r) => r.staff),
      bridge(),
    )
    cache().ingestStaff(refs, apiIds)
    cache().ingestRequests(
      list.map((r) => leaveRequestFrom(r, bridge())),
      '*',
    )
    return list.length
  } catch (error) {
    if (refused(error)) return 0
    throw error
  }
}

/** Who is on approved leave between two dates (at most 62 days). */
export async function loadAway(from: string, to: string, api: HrApi = hrApi): Promise<number> {
  const cache = hrLoadCache()
  try {
    const { items } = await api.away(from, to)
    const { refs, apiIds } = staffRefsFrom(
      items.map((a) => a.staff),
      bridge(),
    )
    cache().ingestStaff(refs, apiIds)
    cache().ingestAway(
      { from, to },
      items.map((a) => awayFrom(a, bridge())),
    )
    return items.length
  } catch (error) {
    if (refused(error)) {
      cache().ingestAway({ from, to }, [])
      return 0
    }
    throw error
  }
}

/**
 * The school's holiday list for the current academic year, and its working weekdays. A school that hasn't set up its
 * academic year yet (409) loads as an empty list with no year: the tab says so, the page doesn't fail.
 */
export async function loadHolidays(api: HrApi = hrApi): Promise<number> {
  const cache = hrLoadCache()
  try {
    const list = await api.holidays()
    cache().ingestHolidays(list.holidays.map(holidayFrom), { year: list.year, workingDays: list.workingDays })
    return list.holidays.length
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      cache().ingestHolidays([], { year: null, workingDays: [1, 2, 3, 4, 5, 6] })
      return 0
    }
    throw error
  }
}

/** The signed-in staff member's own claims. False when they have no staff record. */
export async function loadMyClaims(api: HrApi = hrApi): Promise<boolean> {
  const cache = hrLoadCache()
  try {
    const mine = await api.myClaims()
    const { refs, apiIds } = staffRefsFrom([mine.staff], bridge())
    const staffId = refs[0]!.id
    cache().ingestStaff(refs, apiIds)
    cache().setMyStaff(staffId)
    cache().ingestClaims(
      mine.items.map((c) => claimFrom(c, bridge())),
      staffId,
    )
    return true
  } catch (error) {
    if (refused(error)) return false
    throw error
  }
}

/** Every claim in the school. */
export async function loadClaims(api: HrApi = hrApi): Promise<number> {
  const cache = hrLoadCache()
  try {
    const list = await api.claims()
    const { refs, apiIds } = staffRefsFrom(
      list.map((c) => c.staff),
      bridge(),
    )
    cache().ingestStaff(refs, apiIds)
    cache().ingestClaims(
      list.map((c) => claimFrom(c, bridge())),
      '*',
    )
    return list.length
  } catch (error) {
    if (refused(error)) return 0
    throw error
  }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The queues other people change (requests, claims, balances) are asked for again every minute, like the inbox. */
export const HR_OFFICE_REFRESH_MS = 60_000

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true, refetchInterval?: number): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled, ...(refetchInterval ? { refetchInterval } : {}) })
}

/** /staff/me: the person's own leave (balances, requests, the calendar) and claims. */
export function useMyHrLoader(): Loader {
  const source = useDataSource()
  const leave = useApiQuery(hrKeys.myLeave, () => loadMyLeave())
  const claims = useApiQuery(hrKeys.myClaims, () => loadMyClaims())
  return source === 'api' ? combineLoaders(fromQuery(leave), fromQuery(claims)) : READY
}

/** The person's own leave without holding the page (Teacher Today's "leave approved" reminder). */
export function useMyLeaveStatus(enabled = true): HrStatus {
  return statusOf([useApiQuery(hrKeys.myLeave, () => loadMyLeave(), enabled)])
}

function useOfficeQueries(enabled: boolean) {
  // Balances move only with a decision, which invalidates them; the two queues are what other people add to.
  const balances = useApiQuery(hrKeys.balances, () => loadLeaveBalances(), enabled)
  const requests = useApiQuery(hrKeys.requests, () => loadLeaveRequests(), enabled, HR_OFFICE_REFRESH_MS)
  const claims = useApiQuery(hrKeys.claims, () => loadClaims(), enabled, HR_OFFICE_REFRESH_MS)
  return [balances, requests, claims] as const
}

/** /admin/hr: the staff directory, everyone's balances, every leave request and claim, and the holiday list. */
export function useHrConsoleLoader(): Loader {
  const source = useDataSource()
  const staff = useApiQuery(peopleKeys.staffList, () => loadStaff())
  const office = useOfficeQueries(true)
  const holidays = useApiQuery(hrKeys.holidays, () => loadHolidays())
  return source === 'api' ? combineLoaders(fromQuery(staff), ...office.map(fromQuery), fromQuery(holidays)) : READY
}

/**
 * The school's leave requests, balances and claims without holding the page: the principal's "Waiting for you" and
 * People, the admin staff profile's Leave tab, and the console's pending counts.
 */
export function useHrOfficeStatus(enabled = true): HrStatus {
  return statusOf(useOfficeQueries(enabled))
}

/** What an ungated HR load tells its screen: whether it failed with nothing to show, and how to ask again. */
export interface HrStatus {
  failed: boolean
  retry: () => void
}

function statusOf(queries: readonly Pick<UseQueryResult, 'isError' | 'data' | 'refetch'>[]): HrStatus {
  const failed = queries.filter((q) => q.isError && q.data === undefined)
  return { failed: failed.length > 0, retry: () => failed.forEach((q) => void q.refetch()) }
}

/** Who is on approved leave in a range, without holding the page (the timetable's away list). */
export function useStaffAwayStatus(from: string, to: string, enabled = true): void {
  useApiQuery(hrKeys.away(from, to), () => loadAway(from, to), enabled)
}
