// The parent Inbox's messages with teachers, queries to the school, the school calendar and PTM booking.
// Family-wide answers are cached once (INBOX_KEYS) and each screen keeps the selected child's records (see inbox.ts).
// Every write goes through runWrite: one Idempotency-Key per write, reused by a retry.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { ApiError } from '@shared/api/client'
import type { ApiCalendarEntry } from '@shared/circulars'
import { academicYearStart } from '@shared/hr'
import {
  ptmSlotStatuses,
  type ApiFamilyPtm,
  type ApiParentQuery,
  type ApiThread,
  type PtmTeacher,
  type QueryCategory,
  type ThreadsPage,
} from '@shared/threads'
import { useAppActive } from './appActive'
import type { Child } from './children'
import { commsApi, threadsApi } from './client'
import { INBOX_KEYS, INBOX_REFRESH_MS, runWrite } from './inbox'

// ── Messages ───────────────────────────────────────────────────────────────────────────────────────────────────────

export function useThreads() {
  const active = useAppActive()
  return useQuery({
    queryKey: INBOX_KEYS.threads,
    queryFn: () => threadsApi.threads(),
    refetchInterval: active ? INBOX_REFRESH_MS : false,
    refetchIntervalInBackground: false,
  })
}

/** A thread's identity before it has an id: one per child per teacher. */
export const threadKey = (t: Pick<ApiThread, 'student' | 'staff'>) => `${t.student.id}:${t.staff.id}`

/** One child's threads, the latest conversation first (an empty one, ready for a first message, last). */
export function threadsFor(page: ThreadsPage | undefined, childId: string): ApiThread[] {
  return (page?.threads ?? [])
    .filter((t) => t.student.id === childId)
    .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))
}

function mergeThread(page: ThreadsPage, fresh: ApiThread): ThreadsPage {
  const key = threadKey(fresh)
  const known = page.threads.find((t) => threadKey(t) === key)
  if (!known) return { ...page, threads: [...page.threads, fresh] }
  // A write's answer carries only the message it wrote: add it to the conversation on the phone.
  const messages = [...known.messages.filter((m) => !fresh.messages.some((n) => n.id === m.id)), ...fresh.messages]
  const merged: ApiThread = { ...known, ...fresh, messages }
  return { ...page, threads: page.threads.map((t) => (threadKey(t) === key ? merged : t)) }
}

/** Sends a parent's message (an empty thread starts with it). Resolves with the thread as the server has it now. */
export function useSendMessage(): (thread: ApiThread, text: string, draft: string) => Promise<ApiThread> {
  const client = useQueryClient()
  return useCallback(
    async (thread, text, draft) => {
      const clean = text.trim()
      const fresh = await runWrite(`message ${threadKey(thread)} ${draft}`, (key) =>
        thread.id
          ? threadsApi.sendMessage(thread.id, clean, key)
          : threadsApi.startMessage({ studentId: thread.student.id, staffId: thread.staff.id, text: clean }, key),
      )
      client.setQueryData<ThreadsPage>(INBOX_KEYS.threads, (p) => (p ? mergeThread(p, fresh) : p))
      void client.invalidateQueries({ queryKey: INBOX_KEYS.threads })
      return fresh
    },
    [client],
  )
}

/**
 * Opening a thread reads it: the unread count goes to 0 on the phone, then on the server. A refused read puts the count
 * back on the phone (no refetch, so nothing re-opens it in a loop); the caller sends it once per opening.
 */
export function useMarkThreadRead(): (thread: ApiThread) => void {
  const client = useQueryClient()
  return useCallback(
    (thread) => {
      const id = thread.id
      if (!id || thread.unread === 0) return
      client.setQueryData<ThreadsPage>(INBOX_KEYS.threads, (p) =>
        p ? { ...p, threads: p.threads.map((t) => (t.id === id ? { ...t, unread: 0 } : t)) } : p,
      )
      const unread = thread.unread
      runWrite(`thread-read ${id}`, (key) => threadsApi.markThreadRead(id, key)).catch(() =>
        client.setQueryData<ThreadsPage>(INBOX_KEYS.threads, (p) =>
          p ? { ...p, threads: p.threads.map((t) => (t.id === id ? { ...t, unread } : t)) } : p,
        ),
      )
    },
    [client],
  )
}

// ── Queries ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function useParentQueries() {
  return useQuery({ queryKey: INBOX_KEYS.queries, queryFn: () => threadsApi.queries() })
}

/** One child's queries, most recently updated first. */
export function queriesFor(list: ApiParentQuery[] | undefined, childId: string): ApiParentQuery[] {
  return (list ?? []).filter((q) => q.student.id === childId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

function mergeQuery(list: ApiParentQuery[], fresh: ApiParentQuery): ApiParentQuery[] {
  const known = list.find((q) => q.id === fresh.id)
  if (!known) return [fresh, ...list]
  const messages = [...known.messages.filter((m) => !fresh.messages.some((n) => n.id === m.id)), ...fresh.messages]
  return list.map((q) => (q.id === fresh.id ? { ...known, ...fresh, messages } : q))
}

export function useRaiseQuery(): (body: {
  studentId: string
  category: QueryCategory
  text: string
  draft: string
}) => Promise<ApiParentQuery> {
  const client = useQueryClient()
  return useCallback(
    async ({ studentId, category, text, draft }) => {
      const clean = text.trim()
      const created = await runWrite(`query ${studentId} ${draft}`, (key) =>
        threadsApi.raiseQuery({ studentId, category, text: clean }, key),
      )
      client.setQueryData<ApiParentQuery[]>(INBOX_KEYS.queries, (list) => mergeQuery(list ?? [], created))
      void client.invalidateQueries({ queryKey: INBOX_KEYS.queries })
      return created
    },
    [client],
  )
}

export function useReplyToQuery(): (id: string, text: string, draft: string) => Promise<ApiParentQuery> {
  const client = useQueryClient()
  return useCallback(
    async (id, text, draft) => {
      const clean = text.trim()
      const answer = await runWrite(`query-message ${id} ${draft}`, (key) => threadsApi.addQueryMessage(id, clean, key))
      client.setQueryData<ApiParentQuery[]>(INBOX_KEYS.queries, (list) => mergeQuery(list ?? [], answer))
      void client.invalidateQueries({ queryKey: INBOX_KEYS.queries })
      return answer
    },
    [client],
  )
}

// ── Calendar and PTM ───────────────────────────────────────────────────────────────────────────────────────────────

/** The academic year around a day: 1 April to 31 March. */
export function yearRange(today: string): { from: string; to: string } {
  const from = academicYearStart(today)
  return { from, to: `${Number(from.slice(0, 4)) + 1}-03-31` }
}

export function useCalendar(today: string) {
  const { from, to } = yearRange(today)
  return useQuery({ queryKey: INBOX_KEYS.calendar(from), queryFn: () => commsApi.calendar(from, to) })
}

/** Each event once, on its first day in the month ("2026-09"), grouped by that day in date order. */
export function agendaByDay(
  entries: ApiCalendarEntry[] | undefined,
  month: string,
): { day: string; events: ApiCalendarEntry[] }[] {
  const first = `${month}-01`
  const last = `${month}-31`
  const byDay = new Map<string, ApiCalendarEntry[]>()
  for (const e of entries ?? []) {
    const end = e.endDate ?? e.date
    if (e.date > last || end < first) continue
    const day = e.date < first ? first : e.date
    byDay.set(day, [...(byDay.get(day) ?? []), e])
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, events]) => ({ day, events }))
}

export function useFamilyPtms() {
  return useQuery({ queryKey: INBOX_KEYS.ptms, queryFn: () => threadsApi.familyPtms() })
}

export interface ChildPtm {
  ptm: ApiFamilyPtm
  /** The child's class teacher in this PTM. */
  teacher: PtmTeacher
}

/** The PTMs a child can book: their section is in it and so is its class teacher (as the web's getPtmClassTeacher). */
export function ptmsFor(ptms: ApiFamilyPtm[] | undefined, child: Child): ChildPtm[] {
  if (!child.sectionId || !child.sectionLabel) return []
  const out: ChildPtm[] = []
  for (const ptm of ptms ?? []) {
    if (!ptm.sections.some((s) => s.id === child.sectionId)) continue
    const teacher = ptm.teachers.find((t) => t.classLabel === child.sectionLabel)
    if (teacher) out.push({ ptm, teacher })
  }
  return out
}

export const childBooking = (ptm: ApiFamilyPtm, childId: string) => ptm.bookings.find((b) => b.studentId === childId)

export const childSlots = ({ ptm, teacher }: ChildPtm, childId: string) => ptmSlotStatuses(ptm, teacher.id, childId)

/** The server refused because the slot went (or the child already has one): show "no longer free" and refetch. */
const isTaken = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && (error.code === 'slot_taken' || error.code === 'already_booked')

export function useBookPtm(): (entry: ChildPtm, childId: string, time: string) => Promise<'booked' | 'taken'> {
  const client = useQueryClient()
  return useCallback(
    async ({ ptm, teacher }, childId, time) => {
      const body = { studentId: childId, staffId: teacher.id, time }
      try {
        const fresh = await runWrite(`book ${ptm.eventId} ${childId} ${teacher.id} ${time}`, (key) =>
          threadsApi.book(ptm.eventId, body, key),
        )
        client.setQueryData<ApiFamilyPtm[]>(INBOX_KEYS.ptms, (list) =>
          list?.map((p) => (p.eventId === fresh.eventId ? fresh : p)),
        )
        return 'booked'
      } catch (error) {
        if (isTaken(error)) return 'taken'
        throw error
      } finally {
        void client.invalidateQueries({ queryKey: INBOX_KEYS.ptms })
      }
    },
    [client],
  )
}
