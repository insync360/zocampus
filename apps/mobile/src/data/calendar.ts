// The school calendar (GET /v1/calendar): events and holidays between two dates. It is school-wide, but the key still
// starts with the child, so nothing cached for one child can show under another.
import { useQuery } from '@tanstack/react-query'
import { childKey } from './children'
import { commsApi } from './client'
import { addDays } from './today'

export function useCalendarEntries(childId: string | undefined, from: string, to: string) {
  return useQuery({
    queryKey: childKey(childId ?? '', 'calendar', from, to),
    queryFn: () => commsApi.calendar(from, to),
    enabled: Boolean(childId),
  })
}

/** Every holiday date in the entries, with its name (a holiday may span days; the span is capped at two months). */
export function holidayDates(
  entries: readonly { title: string; date: string; endDate: string | null; type: string }[],
): Map<string, string> {
  const out = new Map<string, string>()
  for (const e of entries) {
    if (e.type !== 'holiday') continue
    const last = e.endDate && e.endDate >= e.date ? e.endDate : e.date
    for (let d = e.date, n = 0; d <= last && n < 62; d = addDays(d, 1), n += 1) out.set(d, e.title)
  }
  return out
}
