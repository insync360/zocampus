import { create } from 'zustand'
import { yearRange } from '../../data/inboxThreads'

/**
 * What the Inbox calendar shows: the month the parent moved to (null: the linked day's month, else this month) and the
 * day a link asked for. Kept by the Inbox, not by the calendar, so a switch to another Inbox tab and back keeps the
 * month. Whether the day lies in the loaded academic year is worked out when drawn (the school's today may arrive later).
 */
export interface CalendarView {
  month: string | null
  day: string | null
}

/** "2026-12-14" when it is a real calendar day (2026-02-31 is not), else null. */
export function validDate(v: string | undefined | null): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const [y, m, d] = v.split('-').map(Number) as [number, number, number]
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? v : null
}

/** The view a calendar link opens: its day (if it is a real one) on its own month. */
export const calendarLink = (date: string | null | undefined): CalendarView => ({ month: null, day: validDate(date) })

/** The view drawn for `today`: the month shown, the day to show first, and a linked day outside the loaded year. */
export function resolveCalendarView(view: CalendarView, today: string) {
  const { from, to } = yearRange(today)
  const inYear = view.day != null && view.day >= from && view.day <= to
  const selected = inYear ? view.day : null
  return {
    month: view.month ?? (selected ? selected.slice(0, 7) : today.slice(0, 7)),
    selected,
    outside: view.day != null && !inYear ? view.day : null,
  }
}

interface CalendarViewState {
  view: CalendarView
  /** The last week-strip link applied ("2026-12-14|<at>"). */
  applied: string | null
  setView: (view: CalendarView) => void
  /** Applies a calendar day link once: the same link seen again (a revisit or a remount keeps params) is ignored. */
  applyLink: (date: string, at: string | undefined) => void
  reset: () => void
}

const INITIAL = { view: { month: null, day: null }, applied: null }

/**
 * The Inbox calendar's view, outside any component: an Inbox tab switch, a visit to another tab or a remount of the
 * Inbox keeps the month the parent moved to, and a link from Home's week strip is applied once per tap (each tap
 * carries a fresh `at`). A link without `at` (typed, or from elsewhere) applies every time it arrives.
 */
export const useCalendarView = create<CalendarViewState>((set, get) => ({
  ...INITIAL,
  setView: (view) => set({ view }),
  applyLink: (date, at) => {
    const key = `${date}|${at ?? ''}`
    if (at != null && get().applied === key) return
    set({ view: calendarLink(date), applied: key })
  },
  reset: () => set(INITIAL),
}))
