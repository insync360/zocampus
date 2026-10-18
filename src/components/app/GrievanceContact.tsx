import { useEffect, useState } from 'react'
import { Mail, Phone, ShieldCheck } from 'lucide-react'
import type { GrievanceOfficer } from '@shared/privacy'
import { useT } from '@/i18n'
import { privacyApi } from '@/lib/privacyApi'
import { useSession } from '@/store'

/**
 * Prompt 35 (CMP-2): the school's grievance officer, shown in Help to everyone at the school and on a parent's
 * "My data". Set in Settings → Privacy. In a demo (mock) session there is no school to ask, so nothing is shown.
 */
export function GrievanceContact({ className }: { className?: string }) {
  const t = useT('privacy')
  const live = useSession((s) => s.source === 'server' && !s.support)
  const [officer, setOfficer] = useState<GrievanceOfficer | null | undefined>(undefined)

  useEffect(() => {
    if (!live) return
    let current = true
    privacyApi
      .contact()
      .then((r) => current && setOfficer(r.officer))
      .catch(() => current && setOfficer(null))
    return () => {
      current = false
    }
  }, [live])

  if (!live || officer === undefined) return null
  return (
    <section className={`rounded-card border border-line bg-paper p-5 ${className ?? ''}`} aria-labelledby="grievance-officer">
      <h2 id="grievance-officer" className="flex items-center gap-2 text-sm font-bold text-ink">
        <ShieldCheck className="size-4 text-ink3" aria-hidden />
        {t('help.officer')}
      </h2>
      <p className="mt-0.5 text-sm text-ink2">{t('help.officerHelp')}</p>
      {officer ? (
        <dl className="mt-3 space-y-1.5 text-sm">
          <dd className="font-semibold text-ink">{officer.name}</dd>
          {officer.email && (
            <dd className="flex items-center gap-2 text-ink2">
              <Mail className="size-4 text-ink3" aria-hidden />
              <span className="sr-only">{t('help.email')}</span>
              <a className="underline" href={`mailto:${officer.email}`}>
                {officer.email}
              </a>
            </dd>
          )}
          {officer.phone && (
            <dd className="flex items-center gap-2 text-ink2">
              <Phone className="size-4 text-ink3" aria-hidden />
              <span className="sr-only">{t('help.phone')}</span>
              <a className="underline" href={`tel:${officer.phone}`}>
                {officer.phone}
              </a>
            </dd>
          )}
        </dl>
      ) : (
        <p className="mt-3 text-sm text-ink2">{t('help.none')}</p>
      )}
    </section>
  )
}
