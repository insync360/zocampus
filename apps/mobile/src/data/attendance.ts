// A child's attendance: the days of the academic year so far, the leave requests, and applying for leave. Every key
// starts with childKey(childId), so one child's days never show under another.
//
// The rules (year start, status bands, what an approved leave does to an absence, the date limits) are
// shared/attendance-office.ts, the same ones the web uses. The calendar grid and month summary are pure functions
// below, so they are tested without React.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef } from 'react'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import {
  attendancePercent,
  dayKindOf,
  leaveCoveringDay,
  yearStartOf,
  type ApiLeaveRequest,
  type ApiStudentDay,
  type DayKind,
} from '@shared/attendance-office'
import { childKey } from './children'
import { officeApi } from './client'
import { addDays } from './today'

/** Stored in English (teachers and the office read them); the screen labels them in the app's language. */
export const LEAVE_REASONS = [
  { value: 'Sick', labelKey: 'leave.reason.sick' },
  { value: 'Family function', labelKey: 'leave.reason.family' },
  { value: 'Travel', labelKey: 'leave.reason.travel' },
  { value: 'Other', labelKey: 'leave.reason.other' },
] as const

/** A leave reason in the active language; anything the parent didn't choose from the four prints as stored. */
export function leaveReasonKey(reason: string): string | null {
  return LEAVE_REASONS.find((r) => r.value === reason)?.labelKey ?? null
}

export const daysKey = (childId: string, from: string, to: string) => childKey(childId, 'attendance', 'days', from, to)
export const leaveKey = (childId: string) => childKey(childId, 'attendance', 'leave')

/** GET /v1/attendance/students/:id/days: from 1 April to today. */
export function useStudentDays(childId: string | undefined, today: string) {
  const from = yearStartOf(today)
  return useQuery({
    queryKey: daysKey(childId ?? '', from, today),
    queryFn: () => officeApi.studentDays(childId!, from, today),
    enabled: Boolean(childId),
  })
}

/** GET /v1/attendance/leave?studentId=, every page, newest first. */
export function useLeaveRequests(childId: string | undefined) {
  return useQuery({
    queryKey: leaveKey(childId ?? ''),
    queryFn: () => officeApi.leave({ studentId: childId! }),
    enabled: Boolean(childId),
  })
}

export type LeaveFailure = 'offline' | 'overlap' | 'invalid' | 'other'

/** What went wrong with a leave request, by the API's error code: 409 an overlapping request, 422 dates or reason refused. */
export function leaveFailureKind(error: unknown): LeaveFailure {
  if (!(error instanceof ApiError)) return 'other'
  if (error.code === 'network_error' || error.code === 'timeout') return 'offline'
  if (error.code === 'conflict' || error.status === 409) return 'overlap'
  if (error.code === 'validation_failed' || error.status === 422) return 'invalid'
  return 'other'
}

export interface LeaveForm {
  from: string
  to: string
  reason: string
  note: string
}

/**
 * POST /v1/attendance/leave. One Idempotency-Key belongs to one opening of the sheet (`renew()` makes the next): a
 * second tap while the request is out is ignored, and a retry after a failure sends the same key, so the server
 * records one request.
 */
export function useApplyLeave(childId: string) {
  const client = useQueryClient()
  const key = useRef(newIdempotencyKey())
  const inFlight = useRef(false)
  const mutation = useMutation({
    mutationFn: (form: LeaveForm) =>
      officeApi.applyLeave(
        {
          studentId: childId,
          from: form.from,
          to: form.to,
          reason: form.reason,
          ...(form.note.trim() ? { note: form.note.trim() } : {}),
        },
        key.current,
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: leaveKey(childId) }),
  })
  const { mutateAsync, reset } = mutation
  const renew = useCallback(() => {
    key.current = newIdempotencyKey()
    inFlight.current = false
    reset()
  }, [reset])
  return {
    isPending: mutation.isPending,
    renew,
    /** Resolves true when the request was recorded; false when it failed or a send was already under way. */
    async submit(form: LeaveForm): Promise<{ ok: true } | { ok: false; kind: LeaveFailure } | null> {
      if (inFlight.current) return null
      inFlight.current = true
      try {
        await mutateAsync(form)
        return { ok: true }
      } catch (error) {
        return { ok: false, kind: leaveFailureKind(error) }
      } finally {
        inFlight.current = false
      }
    },
  }
}

// ── Pure rules ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** "2026-09" shifted by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}

/** April to the current month, as "YYYY-MM". */
export function monthsOfYear(today: string): string[] {
  const first = yearStartOf(today).slice(0, 7)
  const last = today.slice(0, 7)
  const months: string[] = []
  for (let m = first; m <= last; m = shiftMonth(m, 1)) months.push(m)
  return months
}

/** The month grid, Monday first: leading nulls for the days before the 1st, then every date. */
export function monthCells(month: string): (string | null)[] {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7
  return [
    ...Array<null>(offset).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ]
}

/** What one calendar day is, from its register (if any), the leave that covers it and the school's holidays. */
export function dayKindFor(
  iso: string,
  day: ApiStudentDay | undefined,
  leaves: readonly ApiLeaveRequest[],
  holiday: boolean,
  today: string,
): DayKind | null {
  if (iso > today) return null
  if (day) return dayKindOf(day.status, leaveCoveringDay(leaves, iso))
  return holiday ? 'holiday' : null
}

export interface MonthSummary {
  working: number
  present: number
  halfDays: number
  absent: number
  onLeave: number
  late: number
  /** Null when no register was taken that month. */
  pct: number | null
}

export function summariseMonth(
  days: readonly ApiStudentDay[],
  leaves: readonly ApiLeaveRequest[],
  month: string,
): MonthSummary {
  const records = days.filter((d) => d.date.startsWith(month))
  const kinds = records.map((d) => dayKindOf(d.status, leaveCoveringDay(leaves, d.date)))
  const count = (k: DayKind) => kinds.filter((x) => x === k).length
  return {
    working: records.length,
    present: count('present'),
    halfDays: count('halfday'),
    absent: count('absent'),
    onLeave: count('leave'),
    late: count('late'),
    pct: attendancePercent(records.map((d) => d.status)),
  }
}

/** The five latest days a child was absent, on leave or half-day, newest first. */
export function recentAbsences(days: readonly ApiStudentDay[]): ApiStudentDay[] {
  return days
    .filter((d) => d.status === 'absent' || d.status === 'leave' || d.status === 'halfday')
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5)
}

/** Whether a string is a real calendar date written YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

/** School days (Monday to Saturday) from `from` to `to`, inclusive. */
export function schoolDaysBetween(from: string, to: string): number {
  if (to < from) return 0
  let n = 0
  for (let d = from; d <= to; d = addDays(d, 1)) if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0) n += 1
  return n
}
