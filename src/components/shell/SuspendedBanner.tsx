import { Lock } from 'lucide-react'
import { useT } from '@/i18n'
import { useSchoolStatus } from '@/lib/schoolStatus'

/**
 * Prompt 7: a suspended school is read-only (the API refuses every write with 423 school_suspended). Shown at the top
 * of every page of a real session at such a school; translated for parents and staff, English in the console.
 */
export function SuspendedBanner() {
  const t = useT('shell')
  const status = useSchoolStatus()
  if (!status?.readOnly) return null
  return (
    <div role="status" className="border-b border-line bg-paper px-4 py-2.5 lg:px-7" data-testid="suspended-banner">
      <div className="mx-auto flex w-full max-w-[1440px] items-start gap-3">
        <Lock className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">{t('suspended.title')}</p>
          <p className="text-xs text-ink2">{t('suspended.body')}</p>
        </div>
      </div>
    </div>
  )
}
