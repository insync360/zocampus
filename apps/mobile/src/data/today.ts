// The school's "today" (an IST date, YYYY-MM-DD). It comes from GET /v1/me, so a phone with the wrong clock still shows
// the school's day. Until /me has answered there is no today (undefined: screens show their loader and fire no
// date-based query). The phone's clock (as an IST date) is used only when /me failed, or an older server's answer
// carries no `today`.
import { useMe } from './me'

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

/** The IST date of an instant. */
export function istDate(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
}

export function useSchoolToday(): string | undefined {
  const me = useMe()
  if (me.data) return me.data.today ?? istDate()
  if (me.isError) return istDate()
  return undefined
}

/** `n` days after an ISO date. */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
