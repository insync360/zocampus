import { Archive, CalendarClock } from 'lucide-react'
import { useT } from '@/i18n'
import { useAcademicYears } from '@/data/years/loaders'
import { selectYear } from '@/data/years/select'
import { StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'

/**
 * Prompt 34: while the year select is on another year than the school's current one, every page says so, in words and
 * with an icon (never colour alone), with the way back. An archived or past year is read-only (the API refuses every
 * write with 409 year_archived); a year made ready for the rollover is being set up. Translated for parents and
 * staff, English in the console. A dev-switcher session never shows it (the mock has one year).
 */
export function YearBanner() {
  const t = useT('shell')
  const { viewing, current, pendingLabel } = useAcademicYears()
  // Before the school's years have answered, the stored choice already decides what the screens ask for.
  const label = viewing?.label ?? pendingLabel
  if (!label) return null
  const upcoming = viewing?.state === 'upcoming'
  const Icon = upcoming ? CalendarClock : Archive
  const message = !viewing
    ? t('yearBanner.other', { year: label })
    : upcoming
      ? t('yearBanner.upcoming', { year: label })
      : current
        ? t(viewing.state === 'archived' ? 'yearBanner.archived' : 'yearBanner.past', { year: label, current })
        : t('yearBanner.archivedNoCurrent', { year: label })
  return (
    <div role="status" className="border-b border-role/30 bg-role-tint px-4 py-2 lg:px-7" data-testid="year-banner" data-year={label} data-state={viewing?.state ?? 'unknown'}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-3 gap-y-2">
        <Icon className="size-4 shrink-0 text-role" aria-hidden />
        {!upcoming && (
          <StatusPill variant="warn" size="sm">
            {t('yearBanner.readOnly')}
          </StatusPill>
        )}
        <p className="min-w-0 flex-1 text-sm font-bold text-ink">{message}</p>
        <Button size="sm" variant="outline" className="shrink-0 bg-paper" onClick={() => selectYear(null)}>
          {current ? t('yearBanner.back', { year: current }) : t('yearBanner.backToCurrent')}
        </Button>
      </div>
    </div>
  )
}
