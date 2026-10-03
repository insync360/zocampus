// Loaders for the attendance screens (Prompt 13). Each screen calls one hook; it fetches through TanStack Query,
// writes the normalized registers into the attendance cache (src/store/attendanceCache.ts) and reports a Loader for
// <LoadGate>. In a mock session nothing is fetched and the loader is ready at once (the selectors read the mock store).
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useEffect } from 'react'
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { useAttendanceCache, slotKey } from '@/store/attendanceCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { bridgeFor } from '@/data/people/bridge'
import { loadRoster, peopleKeys, StaleLoadError } from '@/data/people/loaders'
import { apiIdOf, cachedScopedSectionIds } from '@/data/people/read'
import { attendanceApi, type AttendanceApi } from './api'
import { openFrom, registerFrom, sectionIdsOf } from './normalize'
import { attendanceToday, historyFrom } from './today'

export const attendanceKeys = {
  all: ['attendance'] as const,
  day: (date: string) => ['attendance', 'registers', 'day', date] as const,
  range: (from: string, to: string) => ['attendance', 'registers', 'range', from, to] as const,
  open: (sectionId: string, date: string, period?: number) => ['attendance', 'open', sectionId, date, period ?? 0] as const,
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
export function attendanceLoadCache() {
  const generation = useAttendanceCache.getState().generation
  return () => {
    const state = useAttendanceCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

/** Every register in the caller's scope on one date (Teacher Today's pills and reminders). */
export async function loadRegistersOn(date: string, api: AttendanceApi = attendanceApi): Promise<number> {
  const cache = attendanceLoadCache()
  const list = await api.registers({ from: date, to: date })
  const b = bridge()
  cache().ingestRegisters(
    list.map((r) => registerFrom(r, b)),
    { days: [date], ids: { section: sectionIdsOf(list, b) } },
  )
  return list.length
}

/** Every register in the caller's scope between two dates (the history table). */
export async function loadRegisterRange(from: string, to: string, api: AttendanceApi = attendanceApi): Promise<number> {
  const cache = attendanceLoadCache()
  const list = await api.registers({ from, to })
  const b = bridge()
  cache().ingestRegisters(
    list.map((r) => registerFrom(r, b)),
    { range: { from, to }, ids: { section: sectionIdsOf(list, b) } },
  )
  return list.length
}

/** A section's API id: from registers seen, or the caller's sections (people). */
export function sectionApiIdOf(sectionId: string): string | undefined {
  return useAttendanceCache.getState().ids.section[sectionId] ?? apiIdOf(sectionId)
}

/**
 * One register to mark or show (MarkAttendance): the roster, the register if submitted, the morning's marks and
 * approved leave. A register the API refuses or doesn't have (403, 404), or a section it can't place, loads as
 * missing, so the screen shows its own "not found" state.
 */
export async function loadOpenRegister(sectionId: string, date: string, period?: number, api: AttendanceApi = attendanceApi): Promise<boolean> {
  const cache = attendanceLoadCache()
  const slot = slotKey(sectionId, date, period)
  const apiId = sectionApiIdOf(sectionId)
  if (!apiId) {
    cache().setOpened(slot, 'missing')
    return false
  }
  try {
    const opened = await api.open({ sectionId: apiId, date, ...(period ? { period } : {}) })
    cache().ingestOpen(openFrom(opened, bridge(), cache().ids.studentApp))
    return true
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      cache().setOpened(slot, 'missing')
      return false
    }
    throw error
  }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A load that can't start until another has finished. */
const WAITING: Loader = { status: 'pending', error: null, retry: () => undefined }

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled })
}

/** Teacher Today: today's registers in the teacher's scope. */
export function useTodayRegistersLoader(): Loader {
  const source = useDataSource()
  const date = attendanceToday()
  const today = useApiQuery(attendanceKeys.day(date), () => loadRegistersOn(date))
  return source === 'api' ? fromQuery(today) : READY
}

/** /staff/attendance: the last 30 school days of registers. */
export function useAttendanceHistoryLoader(): Loader {
  const source = useDataSource()
  const [from, to] = [historyFrom(), attendanceToday()]
  const history = useApiQuery(attendanceKeys.range(from, to), () => loadRegisterRange(from, to))
  return source === 'api' ? fromQuery(history) : READY
}

/**
 * /staff/attendance/mark/:sectionId: the teacher's sections and students (the roster the screen lists), the day's
 * registers (which place sections she marked outside her own), then the register itself.
 */
export function useMarkRegisterLoader(sectionId: string, date: string, period?: number): Loader {
  const source = useDataSource()
  // The roster load also loads her sections (people), which places her own sections' API ids.
  const roster = useApiQuery(peopleKeys.roster, () => loadRoster())
  const day = useApiQuery(attendanceKeys.day(date), () => loadRegistersOn(date))
  const ready = roster.isSuccess && day.isSuccess
  const open = useApiQuery(attendanceKeys.open(sectionId, date, period), () => loadOpenRegister(sectionId, date, period), ready)
  if (source !== 'api') return READY
  return combineLoaders(fromQuery(roster), fromQuery(day), ready ? fromQuery(open) : WAITING)
}

/** Whether the opened register loaded as missing (refused, or not on School OS). */
export function useRegisterMissing(sectionId: string, date: string, period?: number): boolean {
  const source = useDataSource()
  const state = useAttendanceCache((s) => s.opened[slotKey(sectionId, date, period)])
  return source === 'api' && state === 'missing'
}

/**
 * Teacher Today: opens today's period registers (and the roster) in the background once the day has loaded, so a
 * teacher whose phone loses the network after opening Today can still open a register and mark it; the submission then
 * waits on the phone. A register the API refuses loads as missing, quietly.
 */
export function usePrefetchRegisters(date: string, slots: { sectionId: string; period?: number }[], enabled: boolean): void {
  const source = useDataSource()
  const client = useQueryClient()
  const key = slots.map((s) => `${s.sectionId}:${s.period ?? 0}`).join(',')
  useEffect(() => {
    if (source !== 'api' || !enabled) return
    void (async () => {
      try {
        // Kept for the school day (nothing on Today watches them, and the default is 5 minutes).
        await client.fetchQuery({ queryKey: peopleKeys.roster, queryFn: () => loadRoster(), gcTime: PREFETCH_GC_MS })
      } catch {
        return // Without the roster the students can't be placed: MarkAttendance loads it when opened.
      }
      // Her periods, and the morning register of each section she is class teacher of.
      const morning = (cachedScopedSectionIds() ?? []).map((sectionId) => ({ sectionId, period: undefined }))
      for (const s of [...slots, ...morning]) {
        void client.prefetchQuery({
          queryKey: attendanceKeys.open(s.sectionId, date, s.period),
          queryFn: () => loadOpenRegister(s.sectionId, date, s.period),
          gcTime: PREFETCH_GC_MS,
        })
      }
    })()
    // The slots are listed by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, enabled, date, key, client])
}

/** How long a prefetched register stays in memory: a school day. */
const PREFETCH_GC_MS = 10 * 60 * 60 * 1000
