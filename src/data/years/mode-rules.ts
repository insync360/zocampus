// The pure rules behind src/data/years/mode.ts (no React, no i18n), so they are unit-tested as they are.
import type { AcademicYearsView } from './loaders'

export type ViewYearMode = 'current' | 'archived' | 'upcoming'

/** `setup`: the year's own setup, allowed while it has not started. `operation`: day-to-day work (the default). */
export type YearWriteKind = 'setup' | 'operation'

export interface ViewYear {
  mode: ViewYearMode
  /** The year in view when it isn't the current one ("2026-27"), else null. */
  label: string | null
  /** The school's current year, when known. */
  current: string | null
}

export function viewYearOf(view: Pick<AcademicYearsView, 'viewing' | 'pendingLabel' | 'current'>): ViewYear {
  if (view.viewing) return { mode: view.viewing.state === 'upcoming' ? 'upcoming' : 'archived', label: view.viewing.label, current: view.current }
  // A stored choice the years list hasn't confirmed yet: the requests already ask for it, so treat it as read only.
  if (view.pendingLabel) return { mode: 'archived', label: view.pendingLabel, current: view.current }
  return { mode: 'current', label: null, current: view.current }
}

/** Whether a write of this kind is refused in this mode. */
export function yearRefuses(mode: ViewYearMode, kind: YearWriteKind = 'operation'): boolean {
  if (mode === 'archived') return true
  if (mode === 'upcoming') return kind === 'operation'
  return false
}
