import { useState } from 'react'
import { Smartphone, X } from 'lucide-react'
import { useT } from '@/i18n'
import { isIosSafari, isStandalone, promptInstall, useCanInstall } from '@/lib/pwa'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const DISMISSED = 'school-os-install-alerts-dismissed'

function dismissedBefore(): boolean {
  try {
    return localStorage.getItem(DISMISSED) === '1'
  } catch {
    return false
  }
}

/**
 * Prompt 15 (COM-2): "Install the app for alerts" in the parent portal. On Android Chrome (and any browser that fired
 * beforeinstallprompt) the button opens the browser's own install prompt; iPhone Safari has none, so it shows the
 * "Add to Home Screen" steps (iOS delivers web push only to an installed app). Hidden once installed, elsewhere, or
 * after the parent dismisses it on this device.
 */
export function InstallForAlerts() {
  const t = useT('shell')
  const canInstall = useCanInstall()
  const [dismissed, setDismissed] = useState(dismissedBefore)
  const ios = isIosSafari()
  if (dismissed || isStandalone() || !(canInstall || ios)) return null

  function dismiss() {
    try {
      localStorage.setItem(DISMISSED, '1')
    } catch {
      // Private mode: it may show again next time.
    }
    setDismissed(true)
  }

  return (
    <div role="region" aria-label={t('install.title')} className="border-b border-line bg-paper px-4 py-2.5 lg:px-7" data-testid="install-for-alerts">
      <div className="mx-auto flex w-full max-w-[1440px] items-start gap-3">
        <Smartphone className="mt-0.5 size-4 shrink-0 text-role" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">{t('install.title')}</p>
          <p className="text-xs text-ink2">{ios && !canInstall ? t('install.iosBody') : t('install.body')}</p>
        </div>
        {canInstall && (
          <Button
            size="sm"
            className="shrink-0"
            onClick={async () => {
              if (await promptInstall()) toast.success(t('installed'))
            }}
          >
            {t('install.button')}
          </Button>
        )}
        <Button variant="ghost" size="icon" className="size-8 shrink-0 text-ink3" aria-label={t('install.dismiss')} onClick={dismiss}>
          <X className="size-4" />
        </Button>
      </div>
    </div>
  )
}
