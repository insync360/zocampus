// Loaders for the counter's screens (Prompt 17): Fees → Counter (the students, the chosen student's account and the
// counter's day), Day-end (the day and past closings), the print page (one receipt) and the parent's fee screens (the
// child's account). Each screen calls one hook; it fetches through TanStack Query, writes the answer into the fees
// cache (src/store/feesCache.ts) and reports a Loader for <LoadGate>. In a mock session nothing is fetched and the
// loader is ready at once (the selectors read the mock store).
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { loadStudents, peopleKeys } from '@/data/people/loaders'
import { apiIdOf } from '@/data/people/read'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { feesApi, type FeesApi } from './api'
import { feesKeys, loadCache } from './loaders'

export const counterKeys = {
  account: (studentAppId: string) => [...feesKeys.all, 'account', studentAppId] as const,
  dayEnd: [...feesKeys.all, 'day-end'] as const,
  closings: [...feesKeys.all, 'closings'] as const,
  receipt: (id: string) => [...feesKeys.all, 'receipt', id] as const,
}

const isNotFound = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 403)

/**
 * A student's fee account (by the app's id). A student the API has no account for (or won't show: someone else's
 * child) loads as missing, so the screen shows its own "no fee account" state.
 */
export async function loadFeeAccount(studentAppId: string, api: FeesApi = feesApi): Promise<boolean> {
  const cache = loadCache()
  const apiId = apiIdOf(studentAppId)
  if (!apiId) throw new NotOnSchoolOsError("This student isn't on School OS. Reload the page and try again.")
  try {
    cache().putAccount(studentAppId, await api.account(apiId))
    return true
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

/** Today's counter: its receipts, totals and closing. */
export async function loadDayEnd(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const day = await api.dayEnd()
  cache().putDayEnd(day)
  return day.receipts.length
}

/** Past closings with their deposits. */
export async function loadClosings(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const page = await api.closings()
  cache().putClosings(page.closings)
  return page.closings.length
}

/** One receipt (the print page); missing when the API has none the caller may see. */
export async function loadReceipt(id: string, api: FeesApi = feesApi): Promise<boolean> {
  const cache = loadCache()
  try {
    cache().putReceipt(await api.receipt(id))
    return true
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled })
}

/** Fees → Counter: the students (search, and their API ids), the counter's day, and the chosen student's account. */
export function useCounterLoader(studentAppId: string | undefined): Loader {
  const source = useDataSource()
  const list = useApiQuery(peopleKeys.students, () => loadStudents())
  const day = useApiQuery(counterKeys.dayEnd, () => loadDayEnd())
  const account = useApiQuery(
    counterKeys.account(studentAppId ?? ''),
    () => loadFeeAccount(studentAppId!),
    list.isSuccess && Boolean(studentAppId),
  )
  if (source !== 'api') return READY
  return combineLoaders(fromQuery(list), fromQuery(day), studentAppId && list.isSuccess ? fromQuery(account) : READY)
}

/** Fees → Day-end: the counter's day and past closings (and the students, for names on the receipts). */
export function useDayEndLoader(): Loader {
  const source = useDataSource()
  const list = useApiQuery(peopleKeys.students, () => loadStudents())
  const day = useApiQuery(counterKeys.dayEnd, () => loadDayEnd())
  const closings = useApiQuery(counterKeys.closings, () => loadClosings())
  return source === 'api' ? combineLoaders(fromQuery(list), fromQuery(day), fromQuery(closings)) : READY
}

/** /print/receipt/:id. */
export function useReceiptLoader(id: string): Loader {
  const source = useDataSource()
  const receipt = useApiQuery(counterKeys.receipt(id), () => loadReceipt(id), Boolean(id))
  return source === 'api' && id ? fromQuery(receipt) : READY
}

/** The parent's Home and Fees: the selected child's account (the children are loaded by the shell). */
export function useChildFeeAccountLoader(childId: string | undefined): Loader {
  const source = useDataSource()
  const account = useApiQuery(counterKeys.account(childId ?? ''), () => loadFeeAccount(childId!), Boolean(childId))
  return source === 'api' && childId ? fromQuery(account) : READY
}

/** The fees page header's "Counter open / Day closed": today's counter, without holding the page for it. */
export function useCounterDayStatus(): void {
  useApiQuery(counterKeys.dayEnd, () => loadDayEnd())
}
