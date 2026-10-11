// Choosing the academic year to look at (Prompt 34). The session store remembers the choice (`viewYear`, null for the
// school's current year); the API client sends it as X-Academic-Year on every call (src/lib/api.ts); and every
// screen's data is loaded again for that year, as on a role or school change.
//
// The server decides what a year allows: an archived year is read-only (409 year_archived on a write, whose message
// reaches the screen's own error toast through actionErrorMessage), a year made ready for the rollover reads and
// writes like the current one.
import { selectedYear, setSelectedYear } from '@/lib/api'
import { useSession } from '@/store/session'
import { reloadAllData } from '@/data/queryClient'

type YearSession = Pick<ReturnType<typeof useSession.getState>, 'source' | 'viewYear'>

/** The year the API client should ask for: only a real session looks at another year. */
export const headerYearOf = (s: YearSession): string | null => (s.source === 'server' ? s.viewYear : null)

let installed = false

/**
 * Keeps the API client's year in step with the session (a reload restores the stored choice; a sign-out, a role
 * switch or another school clears it). Called once from main.tsx, before the first request.
 */
export function installYearHeader(): void {
  setSelectedYear(headerYearOf(useSession.getState()))
  if (installed) return
  installed = true
  useSession.subscribe((state) => {
    const next = headerYearOf(state)
    if (next !== selectedYear()) setSelectedYear(next)
  })
}

/**
 * Look at another year (`null`: back to the school's current year). Stores the choice, moves the API client's header
 * and reloads everything on screen for that year. Nothing happens when it is already the year in view.
 */
export function selectYear(label: string | null): void {
  const session = useSession.getState()
  const next = session.source === 'server' ? label : null
  if (session.viewYear === next && selectedYear() === next) return
  session.setViewYear(next)
  // Before the reload asks again: the new requests must carry the new year.
  setSelectedYear(next)
  reloadAllData()
}
