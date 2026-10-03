// The client cache for Prompt 23's messages, queries and PTMs from the API (docs/backend/ui-migration-pattern.md).
// Loaders (src/data/threads/loaders.ts) write here; the '@/mock' selectors (getThreadsForGuardian, canMessageNow,
// getWaitingMessages, getQueriesFor, getQueryTickets, getPtmSetups, getPtmSlots, getPtmBooking, getPtmGrid) read it
// in a real (API) session. A dev-switcher session never touches it. Records are in the app's shapes (src/mock/types.ts)
// with the app's ids (the demo school's are the mock's, through the people bridge), plus the API ids the calls need.
import { create } from 'zustand'
import type { ResponsePill } from '@shared/threads'
import type { MessageThread, ParentQuery, PtmBooking } from '@/mock/types'

export interface CachedThread extends MessageThread {
  /** The API's id; null until somebody writes (a parent's thread with a class teacher, ready for a first message). */
  apiId: string | null
  studentApiId: string
  staffApiId: string
  waiting: boolean
}

export interface CachedQuery extends ParentQuery {
  apiId: string
  studentName: string
  classLabel: string
  guardianName: string
  guardianPhone?: string
  assigneeId?: string
  assigneeName?: string
  /** Open time so far, or time to resolve (the server's figure, from its clock). */
  ageHours: number
  pill: ResponsePill
}

export interface CachedPtmTeacher {
  id: string
  apiId: string
  name: string
  designation?: string
  classLabel?: string
}

export interface CachedGridBooking {
  staffId: string
  time: string
  studentId: string
  student: string
  parent: string
  inApp: boolean
}

export interface CachedPtm {
  /** The PTM's calendar event, by its app id (the calendar's: the demo's seeded PTM keeps the mock's "ev-ptm"). */
  eventId: string
  apiEventId: string
  title: string
  date: string
  start: string
  end: string
  slotMinutes: number
  teacherIds: string[]
  sectionIds: string[]
  teachers: CachedPtmTeacher[]
  /** "10-A" per section id. */
  sectionLabels: Record<string, string>
  invitedAt?: string
  /** A parent's view: the times other families took, by teacher. */
  taken: Record<string, string[]>
  /** A parent's children's bookings, or (the console) every booking. */
  bookings: PtmBooking[]
  /** The console's view: each booking with the family. */
  grid: CachedGridBooking[]
}

export interface ThreadsCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  threads: CachedThread[]
  canMessageNow: boolean
  queries: CachedQuery[]
  ptms: CachedPtm[]
  loaded: { threads: boolean; queries: boolean; ptms: boolean }
  ingestThreads: (threads: CachedThread[], canMessageNow: boolean) => void
  /** One thread's fresh state (after a message); `replacesId` is the empty thread it was written into. */
  ingestThread: (thread: CachedThread, replacesId?: string) => void
  markThreadRead: (id: string) => void
  ingestQueries: (queries: CachedQuery[]) => void
  ingestQuery: (query: CachedQuery) => void
  ingestPtms: (ptms: CachedPtm[]) => void
  ingestPtm: (ptm: CachedPtm) => void
  reset: () => void
}

const empty = () => ({
  threads: [] as CachedThread[],
  canMessageNow: false,
  queries: [] as CachedQuery[],
  ptms: [] as CachedPtm[],
  loaded: { threads: false, queries: false, ptms: false },
})

export const useThreadsCache = create<ThreadsCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestThreads: (threads, canMessageNow) => set((s) => ({ threads, canMessageNow, loaded: { ...s.loaded, threads: true } })),
  ingestThread: (thread, replacesId) =>
    set((s) => {
      const gone = new Set([thread.id, replacesId].filter(Boolean))
      const at = s.threads.findIndex((t) => gone.has(t.id))
      const rest = s.threads.filter((t) => !gone.has(t.id))
      // Keep its place in the list.
      return { threads: at < 0 ? [...rest, thread] : [...rest.slice(0, at), thread, ...rest.slice(at)] }
    }),
  markThreadRead: (id) => set((s) => ({ threads: s.threads.map((t) => (t.id === id ? { ...t, unread: 0 } : t)) })),
  ingestQueries: (queries) => set((s) => ({ queries, loaded: { ...s.loaded, queries: true } })),
  ingestQuery: (query) => set((s) => ({ queries: [query, ...s.queries.filter((q) => q.apiId !== query.apiId)] })),
  ingestPtms: (ptms) => set((s) => ({ ptms, loaded: { ...s.loaded, ptms: true } })),
  ingestPtm: (ptm) =>
    set((s) => {
      const at = s.ptms.findIndex((p) => p.apiEventId === ptm.apiEventId)
      return { ptms: at < 0 ? [...s.ptms, ptm] : s.ptms.map((p, i) => (i === at ? ptm : p)) }
    }),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
