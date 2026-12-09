// Pure rules for the Learning tab: the school's "now" in India, how a homework's due date reads, and how the list
// groups. No React and no network, so each is tested on its own (__tests__/homework.test.tsx, marks.test.tsx).
import { relativeDay } from '@shared/format'
import type { ApiHomework } from '@shared/learning'
import { addDaysIso } from '@shared/timetable'

const IST_OFFSET_MS = 5.5 * 3600 * 1000

/** The date ("2026-12-05"), time ("13:10") and weekday (0 Sunday to 6 Saturday) in India at `nowMs`. */
export function istNow(nowMs: number, skewMs = 0): { date: string; time: string; weekday: number } {
  const d = new Date(nowMs + skewMs + IST_OFFSET_MS)
  const iso = d.toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), weekday: d.getUTCDay() }
}

export type DueState = 'overdue' | 'today' | 'tomorrow' | 'later'

/** How a homework's due date stands against today (IST). `done` homework is never overdue. */
export function dueState(h: Pick<ApiHomework, 'dueDate'>, today: string, done: boolean): DueState {
  if (h.dueDate < today) return done ? 'later' : 'overdue'
  const rel = relativeDay(h.dueDate, today)
  return rel === 'today' ? 'today' : rel === 'tomorrow' ? 'tomorrow' : 'later'
}

/** "2026-09-09T16:10" (IST) → "2026-09-09". */
export const postedDay = (h: Pick<ApiHomework, 'postedAt'>): string => h.postedAt.slice(0, 10)

/** Homework (newest first) grouped by the day it was posted, keeping order. */
export function groupByPostedDay<T extends Pick<ApiHomework, 'postedAt'>>(
  list: readonly T[],
): { day: string; items: T[] }[] {
  const groups: { day: string; items: T[] }[] = []
  for (const h of list) {
    const day = postedDay(h)
    const last = groups[groups.length - 1]
    if (last?.day === day) last.items.push(h)
    else groups.push({ day, items: [h] })
  }
  return groups
}

/** The seven-day-free helper the timetable uses: the date of weekday `day` (1 Monday to 6 Saturday) in the week of `monday`. */
export const dateOfDay = (monday: string, day: number): string => addDaysIso(monday, day - 1)
