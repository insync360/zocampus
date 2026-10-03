// Which day attendance is for (Prompt 13). The UI runs on the mock's fixed clock (Thursday 10 September 2026), which
// is right for the demo school (its database was seeded from the mock) and for a dev-switcher session. A real school's
// registers must carry the real date: in an API session for any other school, today is the IST date now.
import { HISTORY_DAYS } from '@/mock/data/students'
import { TODAY_ISO } from '@/mock/data/school'
import { useSession } from '@/store/session'
import { isApiSource } from '@/data/source'
import { DEMO_SCHOOL } from '@/data/people/bridge'

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000
/** Calendar days back that hold about 30 school days (six-day weeks, a holiday or two). */
const HISTORY_SPAN_DAYS = 36

/** Today's date in India (YYYY-MM-DD). */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
}

/** Whether attendance follows the real clock: an API session for a school other than the demo. */
export function onRealClock(): boolean {
  return isApiSource() && useSession.getState().school?.subdomain !== DEMO_SCHOOL
}

/**
 * The date registers are marked for today. A real school's follows the server's date (`today` on GET /me, kept as a
 * whole-day offset from this device's date, so a phone whose clock is off by a day, or that stays open past midnight,
 * still lands on the server's day).
 */
export function attendanceToday(now: Date = new Date()): string {
  if (!onRealClock()) return TODAY_ISO
  const offset = useSession.getState().serverDayOffset ?? 0
  return istToday(new Date(now.getTime() + offset * 86_400_000))
}

/** The first day of the teacher's history: the last 30 school days. */
export function historyFrom(): string {
  if (!onRealClock()) return HISTORY_DAYS[Math.max(0, HISTORY_DAYS.length - 30)]!
  const d = new Date(`${attendanceToday()}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - HISTORY_SPAN_DAYS)
  return d.toISOString().slice(0, 10)
}
