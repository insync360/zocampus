import { useEffect, useState } from 'react'
import { Smartphone, X } from 'lucide-react'
import { APP_IDENTITY, playStoreUrl } from '@shared/appIdentity'
import { isConsoleRole, useT } from '@/i18n'
import {
  INSTALL_SETTLE_MS,
  installOffer,
  nextDismissal,
  parseDismissal,
  type InstallDismissal,
} from '@/lib/install'
import { installPlatform, isStandalone, promptInstall, useCanInstall } from '@/lib/pwa'
import { usePushPrompt } from '@/data/notifications/device'
import type { AppRole } from '@/store'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'

// The key Prompt 15 used: its "1" (dismissed, no date) is read as one "no" (src/lib/install.ts parseDismissal).
const DISMISSED = 'school-os-install-alerts-dismissed'
/** After a sign-in the banner still waits a moment, so the "Get alerts" offer can take its turn first. */
const AFTER_SIGN_IN_MS = 1_500

function storedDismissal(): InstallDismissal | null {
  try {
    return parseDismissal(localStorage.getItem(DISMISSED), Date.now())
  } catch {
    return null
  }
}

/**
 * "Install the app for alerts" (Prompt 15, COM-2; Prompt 38). Parents and staff see it after signing in, never on
 * first paint: on Android it opens the Play listing once the app is public and the browser's own install prompt
 * until then; iPhone Safari has no prompt, so it shows the "Add to Home Screen" steps (iOS delivers web push only to
 * an installed app). Hidden inside an installed app, and for 30 days after "Dismiss" (for good after the third).
 * The rules are src/lib/install.ts.
 */
export function InstallPrompt({ role }: { role: AppRole }) {
  const t = useT('shell')
  const canInstall = useCanInstall()
  const signedInThisLoad = usePushPrompt((s) => s.signedInThisLoad)
  const pushOfferOpen = usePushPrompt((s) => s.offerOpen)
  const [dismissal, setDismissal] = useState(storedDismissal)
  const [shellUpMs, setShellUpMs] = useState(0)

  // Two moments matter: shortly after a sign-in, and once the screen has settled on a visit without one.
  useEffect(() => {
    const started = Date.now()
    const timers = [AFTER_SIGN_IN_MS, INSTALL_SETTLE_MS].map((ms) =>
      window.setTimeout(() => setShellUpMs(Date.now() - started), ms + 50),
    )
    return () => timers.forEach((id) => window.clearTimeout(id))
  }, [])

  const platform = installPlatform()
  const offer = installOffer(
    {
      platform,
      installed: isStandalone(),
      signedIn: true,
      supportView: false,
      consoleRole: isConsoleRole(role),
      canPrompt: canInstall,
      playStoreLive: APP_IDENTITY.playStoreLive,
      dismissal,
      now: Date.now(),
    },
    { signedInThisLoad: signedInThisLoad && shellUpMs >= AFTER_SIGN_IN_MS, shellUpMs, pushOfferOpen },
  )
  if (offer === 'none') return null

  function dismiss() {
    const next = nextDismissal(dismissal, Date.now())
    try {
      localStorage.setItem(DISMISSED, JSON.stringify(next))
    } catch {
      // Private mode: it may show again next time.
    }
    setDismissal(next)
  }

  const body =
    offer === 'ios'
      ? t('install.iosBody')
      : offer === 'play'
        ? t('install.playBody', { app: APP_IDENTITY.name })
        : role === 'parent'
          ? t('install.body')
          : t('install.staffBody')

  return (
    <div
      role="region"
      aria-label={t('install.title')}
      className="border-b border-line bg-paper px-4 py-2.5 lg:px-7"
      data-testid="install-prompt"
      data-offer={offer}
    >
      <div className="mx-auto flex w-full max-w-[1440px] items-start gap-3">
        <Smartphone className="mt-0.5 size-4 shrink-0 text-role" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">{t('install.title')}</p>
          <p className="text-xs text-ink2">{body}</p>
        </div>
        {offer === 'browser' && (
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
        {offer === 'play' && (
          <Button size="sm" className="shrink-0" asChild>
            <a href={playStoreUrl()} target="_blank" rel="noopener noreferrer">
              {t('install.playButton')}
            </a>
          </Button>
        )}
        <Button variant="ghost" size="icon" className="size-8 shrink-0 text-ink3" aria-label={t('install.dismiss')} onClick={dismiss}>
          <X className="size-4" />
        </Button>
      </div>
    </div>
  )
}
