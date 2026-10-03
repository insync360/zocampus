// Loaders for Prompt 23's screens: the parent's Inbox (Messages, My queries, PTM booking on the Calendar), Teacher
// Today's waiting messages (and the Students list's message icons), and the console's PTM and Queries tabs. Each screen
// calls one hook; it fetches through TanStack Query, writes the normalized records into the cache
// (src/store/threadsCache.ts) and reports a Loader for <LoadGate>. In a mock session nothing is fetched and the loader is
// ready at once (the selectors read the mock store).
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { useThreadsCache } from '@/store/threadsCache'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { bridgeFor } from '@/data/people/bridge'
import { loadSections, loadStaff, peopleKeys, StaleLoadError } from '@/data/people/loaders'
import { calendarIdOf } from '@/data/comms/loaders'
import { threadsApi, type ThreadsApi } from './api'
import { ptmFrom, queryFrom, threadFrom } from './normalize'

export const threadsKeys = {
  all: ['threads'] as const,
  threads: ['threads', 'list'] as const,
  queries: ['threads', 'queries'] as const,
  ptms: (view: 'family' | 'console') => ['threads', 'ptms', view] as const,
}

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
function threadsLoadCache() {
  const generation = useThreadsCache.getState().generation
  return () => {
    const state = useThreadsCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

const subdomain = () => useSession.getState().school?.subdomain
export const bridge = () => bridgeFor(subdomain())
/** A parent's own child by its API id (the people cache knows the children: the shell loads them first). */
export const childIdOf = (apiId: string) => usePeopleCache.getState().appId[apiId] ?? apiId

const refused = (error: unknown) => error instanceof ApiError && error.status === 403

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** The caller's threads (a parent's children's, or a teacher's own) and whether messaging is open now. */
export async function loadThreads(api: ThreadsApi = threadsApi): Promise<number> {
  const cache = threadsLoadCache()
  try {
    const page = await api.threads()
    const b = bridge()
    cache().ingestThreads(
      page.threads.map((t) => threadFrom(t, b)),
      page.canMessageNow,
    )
    return page.threads.length
  } catch (error) {
    if (refused(error)) {
      cache().ingestThreads([], false)
      return 0
    }
    throw error
  }
}

/** Queries: a parent's own, or every query (the console). A role without any loads none. */
export async function loadQueries(api: ThreadsApi = threadsApi): Promise<number> {
  const cache = threadsLoadCache()
  try {
    const list = await api.queries()
    const b = bridge()
    cache().ingestQueries(list.map((q) => queryFrom(q, b)))
    return list.length
  } catch (error) {
    if (refused(error)) {
      cache().ingestQueries([])
      return 0
    }
    throw error
  }
}

/** PTMs: a parent's children's (taken times, own bookings), or every PTM with its families (the console). */
export async function loadPtms(view: 'family' | 'console', api: ThreadsApi = threadsApi): Promise<number> {
  const cache = threadsLoadCache()
  try {
    const list = view === 'family' ? await api.familyPtms() : await api.ptms()
    const b = bridge()
    const eventIdOf = calendarIdOf(subdomain())
    cache().ingestPtms(list.map((p) => ptmFrom(p, b, eventIdOf, childIdOf)))
    return list.length
  } catch (error) {
    if (refused(error)) {
      cache().ingestPtms([])
      return 0
    }
    throw error
  }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true, refetchInterval?: number): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled, refetchInterval })
}

/** The caller's threads, refreshed every minute (a new message arrives without a reload). */
export function useThreadsLoader(enabled = true): Loader {
  const source = useDataSource()
  const threads = useApiQuery(threadsKeys.threads, () => loadThreads(), enabled, 60_000)
  return source === 'api' && enabled ? fromQuery(threads) : READY
}

/** The parent's Inbox: their threads, their queries and their children's PTMs. */
export function useParentThreadsLoader(): Loader {
  const source = useDataSource()
  const threads = useThreadsLoader()
  const queries = useApiQuery(threadsKeys.queries, () => loadQueries(), true, 60_000)
  const ptms = useApiQuery(threadsKeys.ptms('family'), () => loadPtms('family'))
  return source === 'api' ? combineLoaders(threads, fromQuery(queries), fromQuery(ptms)) : READY
}

/** The console's PTM and Queries tabs: every PTM and query, the staff (assignees, PTM teachers) and the sections. */
export function useConsoleThreadsLoader(): Loader {
  const source = useDataSource()
  const queries = useApiQuery(threadsKeys.queries, () => loadQueries(), true, 60_000)
  const ptms = useApiQuery(threadsKeys.ptms('console'), () => loadPtms('console'))
  const staff = useApiQuery(peopleKeys.staffList, () => loadStaff())
  const sections = useApiQuery(peopleKeys.sections, () => loadSections())
  return source === 'api' ? combineLoaders(fromQuery(queries), fromQuery(ptms), fromQuery(staff), fromQuery(sections)) : READY
}
