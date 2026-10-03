// The Inbox, Teacher Today and console store actions for messages, queries and PTMs, async, for Prompt 23
// (docs/backend/ui-migration-pattern.md). The names stay the store's (sendMessage, bookPtmSlot, raiseQuery,
// replyToQuery, replyToQueryAsSchool, setQueryStatus, assignQuery, createPtm); new ones are named for what they do:
// replyToThread (the teacher's answer), markThreadRead, and sendPtmInvites (the PTM tab's circulars plus
// markPtmInvited, which the API does in one call). In an API session each calls the API, puts the answer in the cache
// and invalidates the affected queries; in a mock session it runs the store action.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { formatDate, formatTime, parseISODate } from '@/lib/format'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { commsKeys } from '@/data/comms/loaders'
import { apiIdOf as peopleApiIdOf } from '@/data/people/read'
import { getAudienceReach, getPtmSetups, sectionLabel } from '@/mock'
import type { ChatMessage, ConsolePtm, ParentQuery, PtmBooking, QueryCategory, QueryStatus } from '@/mock/types'
import { useDataStore } from '@/store'
import { useThreadsCache } from '@/store/threadsCache'
import { calendarIdOf } from '@/data/comms/loaders'
import { useSession } from '@/store/session'
import { threadsApi, type ThreadsApi } from './api'
import { bridge, childIdOf, threadsKeys } from './loaders'
import { ptmFrom, queryFrom, threadFrom } from './normalize'

export interface ThreadActions {
  /** A parent's message in a child's thread (an empty one starts it). */
  sendMessage(threadId: string, text: string, authorId: string): Promise<ChatMessage | undefined>
  /** The teacher's answer in her own thread. */
  replyToThread(threadId: string, text: string, staffId: string): Promise<ChatMessage | undefined>
  /** The caller opened the thread: their side's unread count goes to 0. */
  markThreadRead(threadId: string): Promise<void>
  /** False when the slot was taken (by another family, maybe a moment ago) or the child already has one. */
  bookPtmSlot(booking: Omit<PtmBooking, 'bookedAt'>): Promise<boolean>
  raiseQuery(q: { studentId: string; guardianId: string; category: QueryCategory; text: string; author: string }): Promise<ParentQuery>
  replyToQuery(id: string, text: string, author: string): Promise<void>
  replyToQueryAsSchool(id: string, text: string, author: string): Promise<void>
  setQueryStatus(id: string, status: QueryStatus): Promise<void>
  assignQuery(id: string, staffId: string): Promise<void>
  createPtm(ptm: Omit<ConsolePtm, 'eventId'>, audience: string): Promise<ConsolePtm>
  /** "Send invites": a circular to the PTM's parents. Returns how many it reached and the audiences. */
  sendPtmInvites(eventId: string): Promise<{ recipients: number; audiences: string[] }>
}

/** The PTM tab's invites as the mock sent them: one circular per audience, then the PTM marked invited. */
function mockInvites(eventId: string) {
  const store = useDataStore.getState()
  const setup = getPtmSetups().find((p) => p.eventId === eventId)
  if (!setup) return { recipients: 0, audiences: [] }
  const audiences = setup.fixture ? ['All parents'] : setup.sectionIds.map((id) => `Class ${sectionLabel(id)} parents`)
  const when = `${formatDate(parseISODate(setup.date))}, ${formatTime(setup.start)} to ${formatTime(setup.end)}`
  let recipients = 0
  for (const audience of audiences) {
    const label = audience.match(/^Class (.+) parents$/)?.[1]
    const reach = getAudienceReach(audience)
    recipients += reach.recipients
    store.sendCircular({
      title: `Parent-teacher meeting: ${formatDate(parseISODate(setup.date))}`,
      body: `Dear parent, the parent-teacher meeting${label ? ` for Class ${label}` : ''} is on ${when}. Book a ${setup.slotMinutes}-minute slot with the class teacher from Inbox → Calendar in the app.`,
      audience,
      channels: ['push', 'whatsapp'],
      sentBy: 'Office',
      reach: { recipients: reach.recipients, whatsapp: reach.whatsapp, sms: reach.sms },
    })
  }
  store.markPtmInvited(setup.eventId)
  return { recipients, audiences }
}

function mockActions(): ThreadActions {
  const store = () => useDataStore.getState()
  return {
    sendMessage: async (threadId, text, authorId) => store().sendMessage(threadId, text, authorId),
    replyToThread: async (threadId, text, staffId) => store().replyToThread(threadId, text, staffId),
    markThreadRead: async () => undefined,
    bookPtmSlot: async (booking) => store().bookPtmSlot(booking),
    raiseQuery: async (q) => store().raiseQuery(q),
    replyToQuery: async (id, text, author) => store().replyToQuery(id, text, author),
    replyToQueryAsSchool: async (id, text, author) => store().replyToQueryAsSchool(id, text, author),
    setQueryStatus: async (id, status) => store().setQueryStatus(id, status),
    assignQuery: async (id, staffId) => store().assignQuery(id, staffId),
    createPtm: async (ptm, audience) => store().createPtm(ptm, audience),
    sendPtmInvites: async (eventId) => mockInvites(eventId),
  }
}

const isConflict = (error: unknown) =>
  error instanceof ApiError && (error.code === 'slot_taken' || error.code === 'already_booked')

export function apiActions(api: ThreadsApi = threadsApi, client: QueryClient = appQueryClient): ThreadActions {
  const cache = () => useThreadsCache.getState()
  const queryOf = (id: string) => {
    const q = cache().queries.find((x) => x.id === id || x.apiId === id)
    if (!q) throw new Error('That query isn’t loaded. Refresh and try again.')
    return q
  }
  const threadOf = (id: string) => {
    const t = cache().threads.find((x) => x.id === id)
    if (!t) throw new Error('That conversation isn’t loaded. Refresh and try again.')
    return t
  }
  const ptmOf = (eventId: string) => {
    const p = cache().ptms.find((x) => x.eventId === eventId || x.apiEventId === eventId)
    if (!p) throw new Error('That PTM isn’t loaded. Refresh and try again.')
    return p
  }
  /** An app id the API knows (bridged demo ids map back through the people cache), or an error. */
  const apiIdOf = (appId: string, what: string) => {
    const id = peopleApiIdOf(appId)
    if (!id) throw new Error(`That ${what} isn’t loaded. Refresh and try again.`)
    return id
  }

  async function ingestQuery(generation: number, q: Awaited<ReturnType<ThreadsApi['raiseQuery']>>) {
    const query = queryFrom(q, bridge())
    if (cache().generation === generation) cache().ingestQuery(query)
    await client.invalidateQueries({ queryKey: threadsKeys.queries })
    return query
  }

  return {
    async sendMessage(threadId, text) {
      const generation = cache().generation
      const thread = threadOf(threadId)
      const fresh = thread.apiId
        ? await api.sendMessage(thread.apiId, text.trim(), newIdempotencyKey())
        : await api.startMessage({ studentId: thread.studentApiId, staffId: thread.staffApiId, text: text.trim() }, newIdempotencyKey())
      const next = threadFrom(fresh, bridge())
      if (cache().generation === generation) cache().ingestThread(next, thread.id)
      await client.invalidateQueries({ queryKey: threadsKeys.threads })
      return next.messages.at(-1)
    },

    async replyToThread(threadId, text) {
      const generation = cache().generation
      const thread = threadOf(threadId)
      if (!thread.apiId) throw new Error('That conversation isn’t loaded. Refresh and try again.')
      const fresh = await api.sendMessage(thread.apiId, text.trim(), newIdempotencyKey())
      const next = threadFrom(fresh, bridge())
      if (cache().generation === generation) cache().ingestThread(next, thread.id)
      await client.invalidateQueries({ queryKey: threadsKeys.threads })
      return next.messages.at(-1)
    },

    async markThreadRead(threadId) {
      const thread = cache().threads.find((x) => x.id === threadId)
      if (!thread?.apiId || !thread.unread) return
      cache().markThreadRead(threadId)
      await api.markThreadRead(thread.apiId, newIdempotencyKey())
    },

    async bookPtmSlot(booking) {
      const generation = cache().generation
      const ptm = ptmOf(booking.eventId)
      const teacher = ptm.teachers.find((t) => t.id === booking.staffId)
      try {
        const fresh = await api.book(
          ptm.apiEventId,
          { studentId: apiIdOf(booking.studentId, 'child'), staffId: teacher?.apiId ?? apiIdOf(booking.staffId, 'teacher'), time: booking.time },
          newIdempotencyKey(),
        )
        if (cache().generation === generation) {
          cache().ingestPtm(ptmFrom(fresh, bridge(), calendarIdOf(useSession.getState().school?.subdomain), childIdOf))
        }
        return true
      } catch (error) {
        if (!isConflict(error)) throw error
        // Someone took it first (or the child has a slot): the refresh below shows the PTM as it is now.
        return false
      } finally {
        await client.invalidateQueries({ queryKey: threadsKeys.ptms('family') })
      }
    },

    async raiseQuery({ studentId, category, text }) {
      const generation = cache().generation
      const created = await api.raiseQuery({ studentId: apiIdOf(studentId, 'child'), category, text: text.trim() }, newIdempotencyKey())
      return ingestQuery(generation, created)
    },

    async replyToQuery(id, text) {
      const generation = cache().generation
      await ingestQuery(generation, await api.addQueryMessage(queryOf(id).apiId, text.trim(), newIdempotencyKey()))
    },

    // The author is the server's (the team's name, or the assigned teacher's for an academic query).
    async replyToQueryAsSchool(id, text) {
      const generation = cache().generation
      await ingestQuery(generation, await api.replyAsSchool(queryOf(id).apiId, text.trim(), newIdempotencyKey()))
    },

    async setQueryStatus(id, status) {
      const generation = cache().generation
      await ingestQuery(generation, await api.updateQuery(queryOf(id).apiId, { status }, newIdempotencyKey()))
    },

    async assignQuery(id, staffId) {
      const generation = cache().generation
      const assigneeStaffId = apiIdOf(staffId, 'staff member')
      await ingestQuery(generation, await api.updateQuery(queryOf(id).apiId, { assigneeStaffId }, newIdempotencyKey()))
    },

    async createPtm(ptm) {
      const generation = cache().generation
      const created = await api.createPtm(
        {
          date: ptm.date,
          start: ptm.start,
          end: ptm.end,
          slotMinutes: ptm.slotMinutes,
          teacherIds: ptm.teacherIds.map((id) => apiIdOf(id, 'teacher')),
          sectionIds: ptm.sectionIds.map((id) => apiIdOf(id, 'class')),
        },
        newIdempotencyKey(),
      )
      const next = ptmFrom(created, bridge(), calendarIdOf(useSession.getState().school?.subdomain))
      if (cache().generation === generation) cache().ingestPtm(next)
      // It is on the school calendar too.
      await Promise.all([client.invalidateQueries({ queryKey: threadsKeys.ptms('console') }), client.invalidateQueries({ queryKey: ['comms', 'calendar'] })])
      return { eventId: next.eventId, date: next.date, start: next.start, end: next.end, slotMinutes: next.slotMinutes, teacherIds: next.teacherIds, sectionIds: next.sectionIds }
    },

    async sendPtmInvites(eventId) {
      const ptm = ptmOf(eventId)
      const result = await api.sendInvites(ptm.apiEventId, newIdempotencyKey())
      await Promise.all([client.invalidateQueries({ queryKey: threadsKeys.ptms('console') }), client.invalidateQueries({ queryKey: commsKeys.console })])
      return { recipients: result.recipients, audiences: result.audiences }
    },
  }
}

export function threadActions(source: DataSource): ThreadActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The messages, queries and PTM actions for the current session's data source. */
export function useThreadActions(): ThreadActions {
  const source = useDataSource()
  return useMemo(() => threadActions(source), [source])
}
