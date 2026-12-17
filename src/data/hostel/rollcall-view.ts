// The night roll call as the website shows it (Hostel, Task 12): each building taken or not by the school's
// "roll call expected by" time, and the words for each mark. Pure, so it is tested without a screen.
import {
  nightOf,
  rollcallDeadlineOf,
  type ApiRollcallBoarder,
  type RollcallMark,
  type RollcallStatus,
} from '@shared/hostel-rollcall'
import { formatDateTime, formatTime } from '@/lib/format'
import { useSession } from '@/store/session'

export type RollcallPill = { label: string; variant: 'good' | 'warn' | 'bad' | 'neutral'; late: boolean }

/** "22:00" → "10:00 PM". */
export const timeLabel = (hhmm: string) => formatTime(hhmm)

/**
 * A building's roll call for a night, judged at `now` against the school's time: Taken once submitted; past the time
 * and not submitted (nothing yet, or started on the phone and never sent) it is Not taken; before it, In progress
 * or Due by the time.
 */
export function rollcallStatus(
  status: RollcallStatus | 'not_taken',
  night: string,
  rollcallBy: string,
  now: Date,
): RollcallPill {
  if (status === 'submitted') return { label: 'Taken', variant: 'good', late: false }
  if (now.getTime() >= rollcallDeadlineOf(night, rollcallBy).getTime()) {
    return { label: 'Not taken', variant: 'bad', late: true }
  }
  return status === 'open'
    ? { label: 'In progress', variant: 'warn', late: false }
    : { label: `Due by ${timeLabel(rollcallBy)}`, variant: 'neutral', late: false }
}

const MARK_LABEL: Record<RollcallMark, string> = {
  present: 'Present',
  absent: 'Absent',
  on_leave: 'On leave',
  away_permitted: 'Away with permission',
}

/** A mark in words; a boarder not yet marked but on approved leave reads On leave. */
export function markLabel(b: Pick<ApiRollcallBoarder, 'mark' | 'onLeave'>): string {
  if (b.mark) return MARK_LABEL[b.mark]
  return b.onLeave ? MARK_LABEL.on_leave : 'Not marked'
}

export function markVariant(b: Pick<ApiRollcallBoarder, 'mark' | 'onLeave'>): RollcallPill['variant'] {
  switch (b.mark) {
    case 'present':
      return 'good'
    case 'absent':
      return 'bad'
    case 'away_permitted':
      return 'warn'
    default:
      return 'neutral'
  }
}

export const markWord = (mark: RollcallMark | null) => (mark ? MARK_LABEL[mark] : 'Not marked')

/** The server's clock now (hostel reads the API in every school, so it runs on the real clock, by the server's skew). */
export function hostelNow(now: Date = new Date()): Date {
  return new Date(now.getTime() + (useSession.getState().serverSkewMs ?? 0))
}

/** Tonight, as the server names it (before 06:00 it is still last night). */
export const tonight = (now: Date = hostelNow()) => nightOf(now)

/** The night before a night (YYYY-MM-DD). */
export function nightBefore(night: string): string {
  const d = new Date(`${night}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

/** An instant from the API ("2026-10-02T16:30:00.000Z") in India's time: "Fri, 2 Oct, 10:00 PM". */
export function istDateTime(iso: string): string {
  return formatDateTime(new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 16))
}
