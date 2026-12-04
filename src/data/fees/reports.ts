// Loaders and actions for Prompt 20's fee screens: the dashboards' fee summary, Fees → Defaulters (the list, the
// reminder estimate and send) and Fees → Reports (collections, dues, cheques, and the exports). Each loader fetches
// through TanStack Query, writes the answer into the fees cache (src/store/feesCache.ts) and reports a Loader for
// <LoadGate>; in a mock session nothing is fetched and the loader is ready at once (the selectors read the mock store).
// How the selectors read the answers is ./reports-read.ts.
import { useMemo } from 'react'
import { useQuery, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import {
  emptyAgeing,
  exportFileName,
  RANGED_EXPORTS,
  type ApiDefaulter,
  type ApiDefaultersPage,
  type ApiFeeSummary,
  type ApiOutstandingReport,
  type ApiReminderChannels,
  type ApiReminderEstimate,
  type ApiReminderRun,
  type ExportBody,
  type ReminderBody,
  type ReminderSendChannel,
} from '@shared/fee-reports'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { loadStudents, peopleKeys } from '@/data/people/loaders'
import { useFeesCache } from '@/store/feesCache'
import { feesApi, type FeesApi } from './api'
import { feesKeys, loadCache } from './loaders'

export const reportKeys = {
  all: feesKeys.reports,
  summary: [...feesKeys.reports, 'summary'] as const,
  defaulters: [...feesKeys.reports, 'defaulters'] as const,
  collections: [...feesKeys.reports, 'collections'] as const,
  outstanding: [...feesKeys.reports, 'outstanding'] as const,
  cheques: [...feesKeys.reports, 'cheques'] as const,
  reminderChannels: [...feesKeys.reports, 'reminder-channels'] as const,
}

/**
 * A load this role may not make (403: Finance view or the fee_dues rule is off for it) answers as "nothing", so a
 * screen held for it still opens, with no fee figures rather than the demo's.
 */
async function orNothing<T>(load: () => Promise<T>, nothing: T): Promise<{ answer: T; refused: boolean }> {
  try {
    return { answer: await load(), refused: false }
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return { answer: nothing, refused: true }
    throw error
  }
}

const NO_SUMMARY: ApiFeeSummary = {
  today: '',
  yearLabel: '',
  collectedTodayPaise: 0,
  receiptsToday: 0,
  collectedThisMonthPaise: 0,
  collectedThisYearPaise: 0,
  daily: [],
  monthly: [],
}

/** The dashboards' fee tiles and daily series. */
export async function loadFeeSummary(api: FeesApi = feesApi): Promise<string> {
  const cache = loadCache()
  const { answer: summary, refused } = await orNothing(() => api.summary(), NO_SUMMARY)
  cache().putSummary(summary)
  cache().setRefused('summary', refused)
  return summary.today
}

const NO_DEFAULTERS: ApiDefaultersPage = {
  today: '',
  items: [],
  nextCursor: null,
  totals: { students: 0, overduePaise: 0, duePaise: 0, ageing: emptyAgeing() },
}

/**
 * The whole defaulters list (the screen filters and sorts it): asked for in one page, so the server reads the ledgers
 * once and the list is one moment's; more pages only for a school larger than a page holds.
 */
export async function loadDefaulters(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const items: ApiDefaulter[] = []
  const first = await orNothing(() => api.defaulters(), NO_DEFAULTERS)
  let page = first.answer
  items.push(...page.items)
  // Bounded: the list is the school's students at most.
  for (let guard = 0; page.nextCursor && guard < 500; guard++) {
    page = await api.defaulters(page.nextCursor)
    items.push(...page.items)
  }
  cache().putDefaulters({ today: page.today, items, totals: page.totals })
  cache().setRefused('defaulters', first.refused)
  return items.length
}

export async function loadCollections(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const report = await api.collections()
  cache().putCollections(report)
  return report.count
}

const NO_OUTSTANDING: ApiOutstandingReport = {
  today: '',
  rows: [],
  totals: { students: 0, dueStudents: 0, overdueStudents: 0, duePaise: 0, overduePaise: 0, creditPaise: 0, ageing: emptyAgeing() },
  unreadable: 0,
}

export async function loadOutstanding(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const { answer: report, refused } = await orNothing(() => api.outstanding(), NO_OUTSTANDING)
  cache().putOutstanding(report)
  cache().setRefused('outstanding', refused)
  return report.rows.length
}

export async function loadCheques(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const report = await api.cheques()
  cache().putCheques(report.rows, report.truncated)
  return report.rows.length
}

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' })
}

/** The principal's Money: the tiles, the top defaulters and what each class owes. */
export function usePrincipalMoneyLoader(): Loader {
  const source = useDataSource()
  const summary = useApiQuery(reportKeys.summary, () => loadFeeSummary())
  const list = useApiQuery(reportKeys.defaulters, () => loadDefaulters())
  const outstanding = useApiQuery(reportKeys.outstanding, () => loadOutstanding())
  return source === 'api' ? combineLoaders(fromQuery(summary), fromQuery(list), fromQuery(outstanding)) : READY
}

/** The admin dashboard: held until the fee figures are the server's. */
export function useFeeSummaryLoader(): Loader {
  const source = useDataSource()
  const summary = useApiQuery(reportKeys.summary, () => loadFeeSummary())
  return source === 'api' ? fromQuery(summary) : READY
}

/** The fee tiles on a screen that isn't held for them (the principal's Today, the reports library). */
export function useFeeSummaryStatus(): void {
  useApiQuery(reportKeys.summary, () => loadFeeSummary())
}

/** Fees → Defaulters: the students (the app's ids and names) and the list. */
export function useDefaultersLoader(): Loader {
  const source = useDataSource()
  const students = useApiQuery(peopleKeys.students, () => loadStudents())
  const list = useApiQuery(reportKeys.defaulters, () => loadDefaulters())
  return source === 'api' ? combineLoaders(fromQuery(students), fromQuery(list)) : READY
}

/** The fees page's Defaulters count (and the principal's lists), without holding the page for it. */
export function useDefaultersStatus(): void {
  useApiQuery(reportKeys.defaulters, () => loadDefaulters())
}

/** Fees → Reports: the summary, this year's collections, what each section owes and the cheque register. */
export function useFeeReportsLoader(): Loader {
  const source = useDataSource()
  const summary = useApiQuery(reportKeys.summary, () => loadFeeSummary())
  const collections = useApiQuery(reportKeys.collections, () => loadCollections())
  const outstanding = useApiQuery(reportKeys.outstanding, () => loadOutstanding())
  const cheques = useApiQuery(reportKeys.cheques, () => loadCheques())
  if (source !== 'api') return READY
  return combineLoaders(fromQuery(summary), fromQuery(collections), fromQuery(outstanding), fromQuery(cheques))
}

/** What each section owes, on a screen that isn't held for it (the principal's Money chart, the dues report). */
export function useOutstandingStatus(): void {
  useApiQuery(reportKeys.outstanding, () => loadOutstanding())
}

/** The cheque register for Day-end's deposit slip, without holding the tab for it. */
export function useChequesStatus(): void {
  useApiQuery(reportKeys.cheques, () => loadCheques())
}

// ── Actions ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * How a reminder goes: `true` / `false` is the console's "also by WhatsApp or SMS" switch; 'app' or 'whatsapp' is the
 * channel the principal picked (Money's "Send in app" / "Send on WhatsApp").
 */
export type ReminderHow = boolean | ReminderSendChannel

const reminderBodyOf = (studentIds: string[], how: ReminderHow): ReminderBody =>
  typeof how === 'boolean' ? { studentIds: [...studentIds], paid: how } : { studentIds: [...studentIds], channel: how }

export interface ReminderActions {
  /** Who a send would remind now, and what its paid messages would cost. The API's student ids (FeeDefaulter.apiStudentId). */
  estimateReminders: (studentIds: string[], how: ReminderHow) => Promise<ApiReminderEstimate>
  /** Sends the reminders (one Idempotency-Key per opening of the dialog). */
  sendReminders: (studentIds: string[], how: ReminderHow, idempotencyKey?: string) => Promise<ApiReminderRun>
}

export function reminderActions(api: FeesApi = feesApi, client: QueryClient = appQueryClient): ReminderActions {
  return {
    estimateReminders: (studentIds, how) => api.estimateReminders(reminderBodyOf(studentIds, how)),
    sendReminders: async (studentIds, how, idempotencyKey = newIdempotencyKey()) => {
      const run = await api.sendReminders(reminderBodyOf(studentIds, how), idempotencyKey)
      // The list's "Last reminder" column.
      await client.invalidateQueries({ queryKey: reportKeys.defaulters })
      return run
    },
  }
}

/** API sessions only: the Defaulters tab and the principal's Money send through the API; the mock keeps its store action. */
export function useReminderActions(): ReminderActions {
  return useMemo(() => reminderActions(), [])
}

/**
 * Which reminder channels can be used now (GET /v1/fees/reminders/channels): WhatsApp is `not_connected` until the
 * platform wires a provider. Only asked for when `enabled` (an API session whose role may remind).
 */
export function useReminderChannels(enabled: boolean, api: FeesApi = feesApi): UseQueryResult<ApiReminderChannels> {
  return useQuery({ queryKey: reportKeys.reminderChannels, queryFn: () => api.reminderChannels(), enabled, staleTime: 60_000 })
}

/** The period Fees → Reports' downloads cover by default: this academic year to the server's day. */
export function defaultExportRange(): { from: string; to: string } | null {
  const report = useFeesCache.getState().collections
  return report ? { from: report.from, to: report.to } : null
}

/**
 * Downloads an export (POST /v1/fees/exports: audited on the server) and saves it under the report's file name.
 * Returns the file's name for the toast.
 */
export async function downloadFeeExport(body: ExportBody, api: FeesApi = feesApi): Promise<string> {
  const blob = await api.exportFile(body)
  const today = useFeesCache.getState().summary?.today ?? new Date().toISOString().slice(0, 10)
  const ranged = RANGED_EXPORTS.includes(body.kind)
  const range = ranged ? (body.from && body.to ? { from: body.from, to: body.to } : defaultExportRange()) : null
  // Without a known period the server's own default applied: name the file by the day instead.
  const name = ranged && !range ? `fee-${body.kind.replace(/_/g, '-')}-${today}.${body.kind === 'tally' ? 'xml' : 'csv'}` : exportFileName(body.kind, range, today)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  // After the click has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return name
}
