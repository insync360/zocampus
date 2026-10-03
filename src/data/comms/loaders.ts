// Loaders for Prompt 22's screens: the console's Communication (Sent, Compose, Templates, Calendar), the parent's Inbox
// (Circulars and Calendar), the shell's unread counts, and the school calendar every screen's holidays and events come
// from. Each screen calls one hook; it fetches through TanStack Query, writes the normalized records into the cache
// (src/store/commsCache.ts) and reports a Loader for <LoadGate>. In a mock session nothing is fetched and the loader is
// ready at once (the selectors read the mock store).
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { useCommsCache } from '@/store/commsCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { loadSections, peopleKeys, StaleLoadError } from '@/data/people/loaders'
import { attendanceToday } from '@/data/attendance/today'
import { yearStartOf } from '@/data/attendance/office-loaders'
import { commsApi, type CommsApi } from './api'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { calendarEvents as fixtureEvents } from '@/mock/data/school'
import type { ApiCalendarEntry } from '@shared/circulars'
import { calendarFrom, inboxFrom, recipientFrom, scheduledFrom, sentFrom, templateFrom } from './normalize'

export const commsKeys = {
  all: ['comms'] as const,
  console: ['comms', 'console'] as const,
  inbox: ['comms', 'inbox'] as const,
  templates: ['comms', 'templates'] as const,
  calendar: (from: string) => ['comms', 'calendar', from] as const,
  recipients: (id: string) => ['comms', 'recipients', id] as const,
}

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
function commsLoadCache() {
  const generation = useCommsCache.getState().generation
  return () => {
    const state = useCommsCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

/** The academic year the calendar loads: April to March around today (the demo's fixed day, or the real date). */
export function calendarRange(today: string = attendanceToday()): { from: string; to: string } {
  const from = yearStartOf(today)
  return { from, to: `${Number(from.slice(0, 4)) + 1}-03-31` }
}

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** The console's circulars: sent (with their figures) and scheduled. */
export async function loadConsoleCirculars(api: CommsApi = commsApi): Promise<number> {
  const cache = commsLoadCache()
  let list
  try {
    list = await api.list()
  } catch (error) {
    // A role that may not read the school's circulars (the accountant's dashboard) sees none, never the demo's.
    if (error instanceof ApiError && error.status === 403) {
      cache().ingestConsole([], {}, [])
      return 0
    }
    throw error
  }
  const sent = list.filter((c) => c.status === 'sent').map(sentFrom)
  cache().ingestConsole(
    sent.map((s) => s.sent),
    Object.fromEntries(sent.map((s) => [s.sent.id, s.stats])),
    list.filter((c) => c.status === 'scheduled').map(scheduledFrom),
  )
  return list.length
}

/** Who one sent circular went to (the Sent panel). A circular the API refuses or doesn't have loads as empty. */
export async function loadRecipients(id: string, api: CommsApi = commsApi): Promise<number> {
  const cache = commsLoadCache()
  try {
    const list = await api.recipients(id)
    cache().ingestRecipients(id, list.map(recipientFrom))
    return list.length
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      cache().ingestRecipients(id, [])
      return 0
    }
    throw error
  }
}

/** The caller's own circulars (a parent's, or a staff member's notices). A role without an inbox loads it empty. */
export async function loadInbox(api: CommsApi = commsApi): Promise<number> {
  const cache = commsLoadCache()
  try {
    const page = await api.inbox()
    cache().ingestInbox(page.entries.map(inboxFrom))
    return page.entries.length
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      cache().ingestInbox([])
      return 0
    }
    throw error
  }
}

export async function loadTemplates(api: CommsApi = commsApi): Promise<number> {
  const cache = commsLoadCache()
  const list = await api.templates()
  cache().ingestTemplates(list.map(templateFrom))
  return list.length
}

/**
 * The demo bridge for calendar events (src/data/people/bridge.ts): the demo school's seeded events keep the mock's ids
 * (same date, type and title), because the PTM booking, still on the mock until Prompt 23, keys its PTM by them.
 */
export function calendarIdOf(subdomain: string | null | undefined): (e: ApiCalendarEntry) => string {
  if (subdomain !== DEMO_SCHOOL) return (e) => e.id
  return (e) => fixtureEvents.find((f) => f.date === e.date && f.type === e.type && f.title === e.title)?.id ?? e.id
}

/** The school calendar for the academic year: its events and the school's holidays (the one holiday list). */
export async function loadCalendar(range = calendarRange(), api: CommsApi = commsApi): Promise<number> {
  const cache = commsLoadCache()
  const entries = await api.calendar(range.from, range.to)
  const { events, meta, holidays } = calendarFrom(entries, calendarIdOf(useSession.getState().school?.subdomain))
  cache().ingestCalendar(events, meta, holidays)
  return entries.length
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true, refetchInterval?: number): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled, refetchInterval })
}

/** The school calendar (holidays and events) for every screen that shows them. Mounted once in the shell. */
export function useCalendarLoader(): Loader {
  const source = useDataSource()
  const range = calendarRange()
  const calendar = useApiQuery(commsKeys.calendar(range.from), () => loadCalendar(range))
  return source === 'api' ? fromQuery(calendar) : READY
}

/**
 * The caller's inbox, refreshed every minute (a new circular arrives without a reload): a parent's circulars (the Inbox,
 * and the unread counts on the tab, the sidebar and the bottom tabs), or a staff member's notices. The console's roles
 * read the school's sent circulars instead.
 */
export function useInboxLoader(enabled = true): Loader {
  const source = useDataSource()
  const role = useSession((s) => s.currentRole)
  const has = enabled && role !== null && role !== 'admin' && role !== 'accountant'
  const inbox = useApiQuery(commsKeys.inbox, () => loadInbox(), has, 60_000)
  return source === 'api' && has ? fromQuery(inbox) : READY
}

/** /admin/communication: the circulars, the templates, the classes and sections to send to, and the calendar. */
export function useConsoleCommsLoader(): Loader {
  const source = useDataSource()
  const circulars = useApiQuery(commsKeys.console, () => loadConsoleCirculars())
  const templates = useApiQuery(commsKeys.templates, () => loadTemplates())
  const sections = useApiQuery(peopleKeys.sections, () => loadSections())
  const calendar = useCalendarLoader()
  return source === 'api' ? combineLoaders(fromQuery(circulars), fromQuery(templates), fromQuery(sections), calendar) : READY
}

/** The dashboard's recent circulars, without holding up the dashboard. */
export function useRecentCircularsLoader(): void {
  useApiQuery(commsKeys.console, () => loadConsoleCirculars())
}

/** The principal's Send circular panel: the classes and sections to send to. */
export function useSendCircularLoader(enabled = true): Loader {
  const source = useDataSource()
  const sections = useApiQuery(peopleKeys.sections, () => loadSections(), enabled)
  return source === 'api' && enabled ? fromQuery(sections) : READY
}

/** The Sent panel's recipient list (it shows the figures while the list loads). */
export function useRecipientsLoader(id: string | undefined): Loader {
  const source = useDataSource()
  const list = useApiQuery(commsKeys.recipients(id ?? ''), () => loadRecipients(id!), Boolean(id))
  return source === 'api' && id ? fromQuery(list) : READY
}
