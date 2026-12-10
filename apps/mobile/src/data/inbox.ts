// The parent Inbox's circulars, plus what every Inbox write shares: the query keys and the idempotency keys.
//
// - GET /v1/circulars/inbox, /v1/threads, /v1/queries and /v1/ptm/family each answer for the whole family (every
//   child of the signed-in parent), so each is cached once under a family key and every screen keeps only the selected
//   child's records (circularsFor, threadsFor, queriesFor, ptmsFor). A record is shown under a child only when the
//   server says it is that child's (studentIds / student.id), so child A's data never shows under child B.
// - Circulars are polled every 60 s while the app is in the foreground (useCirculars is mounted by the tab bar's badge).
// - Opening a circular marks it read at once in the cache (the dot and the badge clear), then tells the server; if the
//   server refuses, it is unread again.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { ApiError, isRetryableWrite, newIdempotencyKey } from '@shared/api/client'
import type { ApiInboxCircular, InboxPage } from '@shared/circulars'
import { fillCircularTranslation } from '@shared/circulars'
import { formatDate, formatRupeesFromPaise, parseISODate } from '@shared/format'
import { istParts } from '@shared/threads'
import { useAppActive } from './appActive'
import { childKey, type Child } from './children'
import { commsApi, feesApi } from './client'
import { useMe } from './me'

/** Every Inbox query starts with ['inbox']; the family-wide answers sit under it. */
export const INBOX_KEYS = {
  all: ['inbox'] as const,
  circulars: ['inbox', 'circulars'] as const,
  threads: ['inbox', 'threads'] as const,
  queries: ['inbox', 'queries'] as const,
  ptms: ['inbox', 'ptm'] as const,
  calendar: (from: string) => ['inbox', 'calendar', from] as const,
  /** A child's fee account, read only to fill a translated fee circular ({due_amount}, {due_date}). */
  feeDue: (childId: string) => childKey(childId, 'inbox', 'feeDue'),
}

export const INBOX_REFRESH_MS = 60_000

// ── Idempotency keys ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One key per write until it succeeds (or the server answers it for good): a retry after a timeout reuses the key, so
 * a first attempt that did reach the server is answered again, never written twice. The same text to the same place
 * is the same write.
 */
const pendingKeys = new Map<string, string>()

export function writeKey(write: string): string {
  let key = pendingKeys.get(write)
  if (!key) {
    key = newIdempotencyKey()
    pendingKeys.set(write, key)
  }
  return key
}

/**
 * A composer's session: the identity of what the person is sending from one box. It changes when the text (or the
 * category) changes, after a send, and when the box closes, so a retry of the same unchanged draft reuses its key while
 * the same words sent again on purpose later are a new write.
 */
let drafts = 0
export const newDraft = (): string => `draft-${++drafts}`

export function settleWrite(write: string): void {
  pendingKeys.delete(write)
}

/**
 * Sends one write with its key. The key is dropped once the server has answered for good (success, or a refusal that
 * a retry wouldn't change); after no answer, a 5xx or "still working", it is kept for the retry.
 */
export async function runWrite<T>(write: string, send: (idempotencyKey: string) => Promise<T>): Promise<T> {
  try {
    const result = await send(writeKey(write))
    settleWrite(write)
    return result
  } catch (error) {
    if (!isRetryableWrite(error)) settleWrite(write)
    throw error
  }
}

/** A write's failure for the person: offline in their language, else the server's own message (as on the web). */
export function writeErrorKind(error: unknown): 'network' | 'message' | 'generic' {
  if (error instanceof ApiError && (error.code === 'network_error' || error.code === 'timeout')) return 'network'
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.code !== 'http_error' &&
    error.message
  ) {
    return 'message'
  }
  return 'generic'
}

// ── Time ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** An ISO instant as India's wall clock, "2026-09-09T17:30", the shape the format helpers take. */
export function istLocal(iso: string): string {
  const p = istParts(new Date(iso))
  return `${p.date}T${p.time}`
}

/** The school's today: the server's (GET /v1/me `today`), else India's date on this phone. */
export function useToday(): string {
  const me = useMe()
  return me.data?.today ?? istParts(new Date()).date
}

// ── Circulars ──────────────────────────────────────────────────────────────────────────────────────────────────────

export function useCirculars() {
  const active = useAppActive()
  return useQuery({
    queryKey: INBOX_KEYS.circulars,
    queryFn: () => commsApi.inbox(),
    refetchInterval: active ? INBOX_REFRESH_MS : false,
    refetchIntervalInBackground: false,
  })
}

/** One child's circulars, newest first. */
export function circularsFor(page: InboxPage | undefined, childId: string): ApiInboxCircular[] {
  return (page?.entries ?? [])
    .filter((c) => c.studentIds.includes(childId))
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))
}

function withRead(page: InboxPage, id: string, unread: boolean): InboxPage {
  let delta = 0
  const entries = page.entries.map((c) => {
    if (c.id !== id || c.unread === unread) return c
    delta += unread ? 1 : -1
    return { ...c, unread }
  })
  return { entries, unread: Math.max(0, page.unread + delta) }
}

const readsInFlight = new Set<string>()

/** Marks a circular read: at once on the phone, then on the server. Rejects (and restores the dot) if it failed. */
export function useMarkCircularRead(): (id: string) => Promise<void> {
  const client = useQueryClient()
  return useCallback(
    async (id: string) => {
      const page = client.getQueryData<InboxPage>(INBOX_KEYS.circulars)
      if (!page?.entries.some((c) => c.id === id && c.unread) || readsInFlight.has(id)) return
      readsInFlight.add(id)
      client.setQueryData<InboxPage>(INBOX_KEYS.circulars, (p) => (p ? withRead(p, id, false) : p))
      try {
        await runWrite(`read ${id}`, (key) => commsApi.markRead(id, key))
      } catch (error) {
        client.setQueryData<InboxPage>(INBOX_KEYS.circulars, (p) => (p ? withRead(p, id, true) : p))
        throw error
      } finally {
        readsInFlight.delete(id)
      }
    },
    [client],
  )
}

export type TranslateLang = 'hi' | 'kn' | 'te'
export const TRANSLATE_LANGS: readonly TranslateLang[] = ['hi', 'kn', 'te']

/** Whether a circular can be read in Hindi, Kannada or Telugu (it was written from a message template). */
export const canTranslate = (c: ApiInboxCircular) => Boolean(c.templateId && c.translations)

/** The languages a circular can be read in: no Telugu from a server before Dec 2026, which sends only hi and kn. */
export const translateLangs = (c: ApiInboxCircular): TranslateLang[] =>
  canTranslate(c) ? TRANSLATE_LANGS.filter((l) => Boolean(c.translations?.[l])) : []

const FEE_VARS = /\{(due_amount|due_date)\}/

/**
 * The circular in Hindi, Kannada or Telugu, filled for this child's family (as the web's getCircularTranslation): the child's
 * name and class, the next fee due (read from their fee account only when the text needs it) and the circular's own
 * values, dates in the translation's language. Undefined while there is nothing to show.
 */
export function useCircularTranslation(
  circular: ApiInboxCircular | undefined,
  child: Child | undefined,
  lang: TranslateLang | null,
): string | undefined {
  const text = circular && lang && canTranslate(circular) ? circular.translations?.[lang] : undefined
  // A staff notice (no child) has no fee to fill.
  const needsFee = Boolean(child && text && FEE_VARS.test(text))
  const account = useQuery({
    queryKey: INBOX_KEYS.feeDue(child?.id ?? ''),
    queryFn: () => feesApi.account(child!.id),
    enabled: needsFee,
  })
  if (!text || !lang || !circular) return undefined
  if (needsFee && account.isPending) return undefined
  const day = (iso: string) => formatDate(parseISODate(iso), { lang })
  const next = account.data?.instalments.find((i) => i.status !== 'paid')
  return fillCircularTranslation(
    text,
    {
      studentName: child?.name ?? '',
      classLabel: child?.sectionLabel ?? '',
      dueAmount: next ? formatRupeesFromPaise(next.remainingPaise) : '',
      dueDate: next ? day(next.dueDate) : '',
    },
    circular.templateVars,
    day,
  )
}

/** A circular's file: a short-lived link from the server. */
export const circularFileLink = (id: string) => commsApi.attachmentLink(id)
