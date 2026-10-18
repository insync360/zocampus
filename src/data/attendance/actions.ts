// Attendance writes (Prompt 13): submitting a register and correcting one. In an API session a submission goes to the
// API, and when it can't (offline, the network drops, the server is down) it is saved on the phone and resent with the
// same Idempotency-Key later (./queue.ts); a correction needs the connection. In a mock session both run the store's
// saveAttendance and recordAttendanceCorrection, as the screen did before.
//
// The screen used saveAttendance for both a submission and a correction's marks, plus recordAttendanceCorrection; the
// API takes a correction as one call with its reason, so the actions are named for what they do.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiRegister, MarkStatus } from '@shared/attendance'
import { useDataStore } from '@/store/data'
import { useSession, userFromMe } from '@/store/session'
import { api, ApiError } from '@/lib/api'
import type { MeResponse } from '@shared/auth'
import { slotKey, useAttendanceCache } from '@/store/attendanceCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { bridgeFor } from '@/data/people/bridge'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { apiIdOf } from '@/data/people/read'
import { attendanceApi, type AttendanceApi } from './api'
import { attendanceKeys, sectionApiIdOf } from './loaders'
import { detailFrom, registerFrom } from './normalize'
import { createSubmissionQueue, defaultQueueStore, isRetryable, type ConfirmIdentity, type FlushOutcome, type Identity, type QueuedSubmission, type SubmissionQueue } from './queue'

export interface SubmitInput {
  sectionId: string
  date: string
  period?: number
  /** Every student on the register: app id → mark. */
  statuses: Record<string, MarkStatus>
  /** One key per opening of the register: every resend of this submission uses it. */
  key: string
  /** "13:10" and the staff id, for the mock store and while the submission waits on the phone. */
  markedAt: string
  markedBy: string
  /** "10-A · Period 6", for messages about a submission sent later. */
  label: string
}

export interface CorrectInput {
  sectionId: string
  date: string
  period?: number
  reason: string
  /** The marks that change: app id → new mark. */
  changed: Record<string, MarkStatus>
  /** Staff id (the mock store records it). */
  by: string
  key?: string
}

/** 'sent': the register is on School OS. 'queued': saved on this phone, to be sent when it is back online. */
export type SubmitOutcome = 'sent' | 'queued'

export interface AttendanceActions {
  submitAttendance: (input: SubmitInput) => Promise<SubmitOutcome>
  correctAttendance: (input: CorrectInput) => Promise<void>
}

function mockActions(): AttendanceActions {
  const store = () => useDataStore.getState()
  return {
    submitAttendance: async ({ sectionId: _section, date, period, statuses, markedAt, markedBy }) => {
      store().saveAttendance(Object.entries(statuses).map(([studentId, status]) => ({ studentId, date, status, period, markedAt, markedBy })))
      return 'sent'
    },
    correctAttendance: async ({ sectionId, date, period, reason, changed, by }) => {
      const before = new Map(store().attendance.filter((r) => r.date === date && r.period === period && r.studentId in changed).map((r) => [r.studentId, r]))
      store().saveAttendance(
        Object.entries(changed).map(([studentId, status]) => ({ studentId, date, status, period, markedAt: before.get(studentId)?.markedAt, markedBy: before.get(studentId)?.markedBy })),
      )
      store().recordAttendanceCorrection({ sectionId, date, period, by, reason, changes: Object.keys(changed).length })
    },
  }
}

const isOnline = () => globalThis.navigator?.onLine !== false

let sharedQueue: SubmissionQueue | null = null
/** The phone's queue (IndexedDB), made on first use. */
export function submissionQueue(): SubmissionQueue {
  sharedQueue ??= createSubmissionQueue({ store: defaultQueueStore(), send: (body, key) => attendanceApi.submit(body, key, { currentYear: true }) })
  return sharedQueue
}

/**
 * Whether the person the server sees for this browser's cookie is `who` (GET /me, mapped to the app's user id as the
 * session store maps it). Throws when the server can't be reached.
 */
export async function serverSeesSamePerson(item: Pick<QueuedSubmission, 'userId' | 'school' | 'role'>): Promise<boolean> {
  try {
    const me = await api.get<MeResponse>('/v1/me', { currentYear: true })
    return (
      me.school.subdomain === item.school &&
      userFromMe(me).user.id === item.userId &&
      (!item.role || me.activeRole === item.role)
    )
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return false
    throw error
  }
}

/** The signed-in person and school, whose saved submissions this session sends. */
export function queueIdentity(): Identity | null {
  const { source, currentUser, school } = useSession.getState()
  return source === 'server' && currentUser && school ? { userId: currentUser.id, school: school.subdomain } : null
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** A register the API returned, into the cache (with its marks and corrections). */
export function ingestRegister(register: ApiRegister): void {
  const cache = useAttendanceCache.getState()
  const b = bridge()
  const cached = registerFrom(register, b)
  const studentApp = (apiId: string) => cache.ids.studentApp[apiId] ?? apiId
  const slot = slotKey(cached.sectionId, cached.date, cached.period)
  cache.ingestDetail(slot, cached, detailFrom(register, b, studentApp))
  cache.mapIds({ section: { [cached.sectionId]: register.section.id } })
}

const studentApiId = (appId: string) => {
  const id = useAttendanceCache.getState().ids.student[appId] ?? apiIdOf(appId)
  if (!id) throw new NotOnSchoolOsError("A student on this register isn't on School OS. Reload the page and try again.")
  return id
}

export function apiActions(
  api: AttendanceApi = attendanceApi,
  client: QueryClient = appQueryClient,
  queue: SubmissionQueue = submissionQueue(),
  online: () => boolean = isOnline,
): AttendanceActions {
  const refresh = () => client.invalidateQueries({ queryKey: attendanceKeys.all })

  async function showPending() {
    const who = queueIdentity()
    useAttendanceCache.getState().setPending(who ? await queue.pending(who) : [])
  }

  return {
    async submitAttendance(input) {
      const who = queueIdentity()
      const sectionApiId = sectionApiIdOf(input.sectionId)
      if (!who || !sectionApiId) throw new NotOnSchoolOsError("This class isn't on School OS. Reload the page and try again.")
      const item: QueuedSubmission = {
        key: input.key,
        userId: who.userId,
        school: who.school,
        role: useSession.getState().serverRole ?? undefined,
        createdAt: new Date().toISOString(),
        attempts: 0,
        label: input.label,
        body: {
          sectionId: sectionApiId,
          date: input.date,
          period: input.period ?? null,
          marks: Object.entries(input.statuses).map(([appId, status]) => ({ studentId: studentApiId(appId), status })),
        },
        view: { key: input.key, sectionId: input.sectionId, date: input.date, period: input.period, statuses: input.statuses, markedAt: input.markedAt, markedBy: input.markedBy },
      }
      if (!online()) {
        await queue.save(item)
        await showPending()
        return 'queued'
      }
      let register: ApiRegister
      try {
        register = await api.submit(item.body, item.key)
      } catch (error) {
        if (!isRetryable(error)) throw error
        // No answer (or no good one): keep it on the phone and send it again with the same key.
        await queue.save(item)
        await showPending()
        return 'queued'
      }
      ingestRegister(register)
      await refresh()
      return 'sent'
    },

    async correctAttendance(input) {
      const register = useAttendanceCache.getState().registers[slotKey(input.sectionId, input.date, input.period)]
      if (!register) throw new NotOnSchoolOsError("This register isn't on School OS yet. Reload the page and try again.")
      const updated = await api.correct(
        register.apiId,
        { reason: input.reason, marks: Object.entries(input.changed).map(([appId, status]) => ({ studentId: studentApiId(appId), status })) },
        input.key,
      )
      ingestRegister(updated)
      await refresh()
    },
  }
}

/**
 * Sends this person's saved submissions (on reconnecting, on opening the app, and now and then while any wait), puts
 * what the API accepted into the cache, and shows what still waits. Returns what happened to each, for the toasts.
 */
export async function flushSavedSubmissions(
  queue: SubmissionQueue = submissionQueue(),
  client: QueryClient = appQueryClient,
  confirm: ConfirmIdentity = serverSeesSamePerson,
): Promise<FlushOutcome[]> {
  const who = queueIdentity()
  if (!who) return []
  const generation = useAttendanceCache.getState().generation
  const outcomes = await queue.flush(who, async (item) => {
    // This tab's session first (cheap), then the server's view of the browser's cookie (another tab may have
    // signed someone else in), in the role it was marked in.
    const here = queueIdentity()
    if (here?.userId !== item.userId || here.school !== item.school) return false
    if (item.role && useSession.getState().serverRole !== item.role) return false
    return confirm(item)
  })
  // A sign-out or switch during the send: the answers belong to the previous person's cache, which is gone.
  if (useAttendanceCache.getState().generation !== generation) return outcomes
  for (const o of outcomes) if (o.kind === 'sent') ingestRegister(o.register)
  // The session may have changed while sending: show only the current person's.
  const now = queueIdentity()
  useAttendanceCache.getState().setPending(now ? await queue.pending(now) : [])
  if (outcomes.some((o) => o.kind !== 'kept')) await client.invalidateQueries({ queryKey: attendanceKeys.all })
  return outcomes
}

export function attendanceActions(source: DataSource): AttendanceActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The attendance writes for the current session (API or mock). */
export function useAttendanceActions(): AttendanceActions {
  const source = useDataSource()
  return useMemo(() => attendanceActions(source), [source])
}
