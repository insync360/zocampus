// The staff app's Today and attendance data (lane T1): the school's clock, the teacher's timetable and registers,
// her own check-in days, leave, waiting parent messages and the school calendar, all through the shared endpoint
// factories. Writes (check-in, check-out, a register, a correction) go through the offline outbox
// (src/data/staff/outbox.ts): saved on the phone with their Idempotency-Key first, then sent at once if the phone is
// online, and resent with the same key later if not. The rules are shared with the web: shared/attendance.ts,
// shared/attendance-office.ts and shared/staff-today.ts.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type { ApiError } from '@shared/api/client'
import type { OpenRegisterQuery } from '@shared/attendance'
import type { ApiStaffDay } from '@shared/attendance-office'
import { weekRange } from '@shared/timetable'
import { attendanceApi, commsApi, hrApi, officeApi, peopleApi, threadsApi, timetableApi } from '../client'
import { useMe } from '../me'
import { addDays, useSchoolToday } from '../today'
import { enqueueOutbox, flushOutbox, useOutboxState, type OutboxDraft, type OutboxItem } from './outbox'

/**
 * Whether the role may mark and correct registers (the permission table's Attendance edit, from GET /v1/me). Hiding
 * is never the security: the API checks can() on every write.
 */
export function canMarkAttendance(
  permissions: { modules?: Partial<Record<string, readonly string[]>> } | null | undefined,
): boolean {
  return Boolean(permissions?.modules?.att?.includes('edit'))
}

/** Every staff query key starts here; signing out clears the whole cache (app/_layout.tsx). */
export const staffKey = (...parts: unknown[]) => ['staff', ...parts] as const

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000
/** Calendar days back that hold about 30 school days (as the web's history). */
export const HISTORY_SPAN_DAYS = 36

/** "HH:MM" in IST for an instant. */
export function istTime(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(11, 16)
}

/**
 * The school's clock: today's date (from GET /v1/me) and the time now in IST, "HH:MM", by the server's clock (`now`
 * on /me, kept as a skew from the phone's), so a phone with the wrong time still shows the right period as "Now".
 * Re-renders every 30 seconds.
 */
export function useSchoolClock(): { today: string | undefined; now: string; at: (ms: number) => string } {
  const me = useMe()
  const today = useSchoolToday()
  const serverNow = me.data?.now ? Date.parse(me.data.now) : NaN
  const skew = Number.isFinite(serverNow) && me.dataUpdatedAt ? serverNow - me.dataUpdatedAt : 0
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const at = (ms: number) => istTime(ms + skew)
  return { today, now: at(Math.max(tick, Date.now())), at }
}

/** GET /v1/timetable/me for this week and the next. */
export function useMyTimetable(today: string | undefined, enabled = true) {
  const range = today ? weekRange(today) : null
  return useQuery({
    queryKey: staffKey('timetable', range?.from, range?.to),
    queryFn: () => timetableApi.mine(range!),
    enabled: enabled && Boolean(range),
  })
}

/** GET /v1/sections: a teacher's own sections (her class), whose morning register she marks. */
export function useMySections(enabled = true) {
  return useQuery({ queryKey: staffKey('sections'), queryFn: () => peopleApi.sections(), enabled })
}

/** GET /v1/attendance/registers between two dates (every page), newest first. */
export function useRegisters(from: string | undefined, to: string | undefined, enabled = true) {
  return useQuery({
    queryKey: staffKey('registers', from, to),
    queryFn: () => attendanceApi.registers({ from: from!, to: to! }),
    enabled: enabled && Boolean(from && to),
  })
}

/** GET /v1/attendance/staff-days/me: the person's own check-in days. */
export function useMyStaffDays(from: string | undefined, to: string | undefined, enabled = true) {
  return useQuery({
    queryKey: staffKey('staff-days', from, to),
    queryFn: () => officeApi.myStaffDays(from!, to!),
    enabled: enabled && Boolean(from && to),
  })
}

/** GET /v1/calendar for the seven days from today (Ruling S-R4: the API's calendar, not mock selectors). */
export function useUpcomingEvents(today: string | undefined, days = 7) {
  const to = today ? addDays(today, days - 1) : undefined
  return useQuery({
    queryKey: staffKey('calendar', today, to),
    queryFn: () => commsApi.calendar(today!, to!),
    enabled: Boolean(today),
  })
}

/** GET /v1/hr/leave/me: the person's own leave (balances, requests). */
export function useMyLeave(enabled = true) {
  return useQuery({ queryKey: staffKey('leave', 'me'), queryFn: () => hrApi.myLeave(), enabled })
}

/** GET /v1/threads: a teacher's parent threads (the waiting count on Today). */
export function useMyThreads(enabled = true) {
  return useQuery({ queryKey: staffKey('threads'), queryFn: () => threadsApi.threads(), enabled })
}

/** GET /v1/attendance/registers/open: the roster, the register if submitted, the morning register, leave and prefill. */
export function useOpenRegister(query: OpenRegisterQuery | null) {
  return useQuery({
    queryKey: staffKey('register-open', query?.sectionId, query?.date, query?.period ?? 'morning'),
    queryFn: () => attendanceApi.open(query!),
    enabled: Boolean(query),
  })
}

/** The outbox's `target` for a register: "sectionId:date:period|morning". */
export const registerTarget = (sectionId: string, date: string, period: number | null | undefined) =>
  `${sectionId}:${date}:${period ?? 'morning'}`

/** The signed-in person's writes still waiting on this phone. */
export function usePendingWrites(): OutboxItem[] {
  return useOutboxState((s) => s.pending)
}

/** What happened to one write sent through the outbox. */
export type OutboxSend =
  /** The server took it (or already had it: a replayed key). */
  | { kind: 'sent'; result: unknown }
  /** No connection (or the server is down): saved on the phone, sent later with the same key. */
  | { kind: 'queued' }
  /** 409 already_submitted: someone else's register stands. */
  | { kind: 'taken'; markedBy: string | null; markedAt: string | null }
  /** Refused for good (a 4xx): dropped, with the reason. */
  | { kind: 'refused'; error: unknown }

/**
 * Saves a write in the outbox, then tries to send it now. A flush already running when it was saved may not include
 * it, so a second flush runs; if it still hasn't gone (an older write is stuck offline ahead of it), it is queued.
 */
const answeredOnScreen = new Set<string>()

/**
 * Whether the screen that saved this write is waiting on its answer right now (it tells the person itself), so the
 * background report (src/components/staff/outboxReports.tsx) leaves that outcome alone.
 */
export const isAnsweredOnScreen = (id: string) => answeredOnScreen.has(id)

export async function sendThroughOutbox(draft: OutboxDraft): Promise<OutboxSend> {
  const id = draft.id ?? draft.idempotencyKey
  await enqueueOutbox(draft)
  answeredOnScreen.add(id)
  try {
    return await sendNow(id)
  } finally {
    answeredOnScreen.delete(id)
  }
}

async function sendNow(id: string): Promise<OutboxSend> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await flushOutbox()
    if (!result) return { kind: 'queued' }
    const outcome = result.outcomes.find((o) => o.item.id === id)
    if (!outcome) {
      // The flush stopped at an older write that is still waiting: this one waits behind it.
      if (result.outcomes.some((o) => o.kind === 'kept')) return { kind: 'queued' }
      continue
    }
    switch (outcome.kind) {
      case 'sent':
        return { kind: 'sent', result: outcome.result }
      case 'resolved':
        return { kind: 'sent', result: null }
      case 'taken': {
        const details = ((outcome.error as ApiError).details ?? {}) as {
          markedBy?: string | null
          markedAt?: string | null
        }
        return { kind: 'taken', markedBy: details.markedBy ?? null, markedAt: details.markedAt ?? null }
      }
      case 'refused':
        return { kind: 'refused', error: outcome.error }
      case 'expired':
        return { kind: 'refused', error: new Error('expired') }
      case 'kept':
        return { kind: 'queued' }
    }
  }
  return { kind: 'queued' }
}

export type CheckInView =
  | { state: 'out' }
  /** `pending`: saved on this phone, not sent. Its time is the server's when it arrives (never the phone's), so none yet. */
  | { state: 'in'; time: string; status: ApiStaffDay['status']; pending: false }
  | { state: 'in'; time: null; status: null; pending: true }
  | { state: 'done'; checkIn: string | null; checkOut: string | null; pending: boolean }

/**
 * Today's check-in as the person should see it: the server's record, with anything still waiting on this phone on
 * top (a check-in saved offline shows as checked in, waiting to send, with no time: the server stamps it on arrival).
 */
export function checkInView(
  record: ApiStaffDay | undefined,
  pending: readonly OutboxItem[],
  today: string,
): CheckInView {
  const waitingIn = pending.some((i) => i.kind === 'checkIn' && i.target === today)
  const waitingOut = pending.some((i) => i.kind === 'checkOut' && i.target === today)
  if (record?.checkOut || waitingOut) {
    return {
      state: 'done',
      checkIn: record?.checkIn ?? null,
      checkOut: record?.checkOut ?? null,
      pending: !record?.checkOut,
    }
  }
  if (record?.checkIn) return { state: 'in', time: record.checkIn, status: record.status, pending: false }
  if (waitingIn) return { state: 'in', time: null, status: null, pending: true }
  return { state: 'out' }
}

/** Today's own staff day (the check-in card) and the writes for it. */
export function useCheckIn(today: string | undefined) {
  const queryClient = useQueryClient()
  const days = useMyStaffDays(today, today)
  const record = days.data?.items.find((d) => d.date === today)
  async function write(kind: 'checkIn' | 'checkOut', idempotencyKey: string): Promise<OutboxSend> {
    if (!today) return { kind: 'refused', error: new Error('No school day yet') }
    const sent = await sendThroughOutbox({ kind, idempotencyKey, body: { date: today }, target: today })
    if (sent.kind === 'sent') await queryClient.invalidateQueries({ queryKey: staffKey('staff-days') })
    return sent
  }
  return { days, record, write }
}
