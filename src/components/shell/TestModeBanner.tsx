import { FlaskConical } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useT } from '@/i18n'
import { useSchoolStatus } from '@/lib/schoolStatus'
import { useSession } from '@/store'

/**
 * Prompt 11 (PLAT-3, COM-5): every user of a school in UAT, in Handover, or of a training sandbox sees that it is a
 * test: messages reach only the test list, and payments run in test mode. From the server's state (GET /api/v1/school
 * → testMode), never the app's; translated for parents and staff, English in the console.
 */
export function TestModeBanner() {
  const t = useT('shell')
  const status = useSchoolStatus()
  const role = useSession((s) => s.currentRole)
  const mode = status?.testMode
  if (!mode || status?.readOnly) return null
  return (
    <div role="status" className="border-b border-line bg-paper px-4 py-2.5 lg:px-7" data-testid="test-mode-banner" data-mode={mode}>
      <div className="mx-auto flex w-full max-w-[1440px] items-start gap-3">
        <FlaskConical className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">{t(`testMode.title.${mode}`)}</p>
          <p className="text-xs text-ink2">{t('testMode.body')}</p>
        </div>
        {mode === 'handover' && role === 'admin' && (
          <Link to="/admin/setup?step=checklist" className="shrink-0 text-sm font-semibold text-role underline-offset-2 hover:underline">
            {t('testMode.openHandover')}
          </Link>
        )}
      </div>
    </div>
  )
}
