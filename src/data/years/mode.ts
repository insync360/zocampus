// What the year in view lets a screen change (Prompt 34). The server is the authority (409 year_archived in an
// archived or past year; 409 conflict `year_not_started` for anything but setup in a year that has not started); the
// screens use this to disable or hide their write controls, so nobody fills a form the API will refuse.
//
//   current    the school's current year, or a dev-switcher (mock) session: everything as usual
//   archived   an archived or past year, or a stored choice not confirmed yet by the school's years: read only
//   upcoming   a year made ready for the rollover: only its setup (admissions and students' classes, timetable, fee
//              structures, holidays, the calendar)
import { useT } from '@/i18n'
import { useAcademicYears } from './loaders'
import { viewYearOf, yearRefuses, type ViewYear, type YearWriteKind } from './mode-rules'

export { viewYearOf, yearRefuses, type ViewYear, type ViewYearMode, type YearWriteKind } from './mode-rules'

/** The year in view and what it allows. A mock session is always the current year. */
export function useViewYear(): ViewYear {
  return viewYearOf(useAcademicYears())
}

export const useViewYearMode = (): ViewYear['mode'] => useViewYear().mode
export const useYearIsArchived = (): boolean => useViewYear().mode === 'archived'
export const useYearNotStarted = (): boolean => useViewYear().mode === 'upcoming'

export interface YearWriteBlock {
  blocked: boolean
  /** Why, in the reader's language (the console stays English), or '' when not blocked. */
  reason: string
}

/**
 * Whether the year in view refuses this kind of write, and why. Screens put `disabled={... || lock.blocked}` on the
 * control and show `reason` beside it (<YearLockHint>), since a disabled button shows no tooltip.
 */
export function useYearWriteBlock(kind: YearWriteKind = 'operation'): YearWriteBlock {
  const t = useT('shell')
  const { mode, label, current } = useViewYear()
  if (!yearRefuses(mode, kind) || !label) return { blocked: false, reason: '' }
  const reason =
    mode === 'upcoming'
      ? t('yearLock.upcoming', { year: label })
      : current
        ? t('yearLock.archived', { year: label, current })
        : t('yearLock.archivedNoCurrent', { year: label })
  return { blocked: true, reason }
}
