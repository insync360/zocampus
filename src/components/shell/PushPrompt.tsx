import { useEffect, useState } from 'react'
import { BellRing } from 'lucide-react'
import { useT } from '@/i18n'
import { useSession } from '@/store'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import {
  canOfferPush,
  dismissPushOffer,
  enableDevicePush,
  pushOfferDismissed,
  usePushPrompt,
} from '@/data/notifications/device'

/** Once per page load: a device with permission already is re-subscribed silently (new session, rotated key). */
let syncedThisLoad = false

/**
 * Prompt 15 (COM-2): right after a real sign-in, offer notifications on this device, once. Never on a plain page
 * load, and the browser's own permission prompt only opens when the person clicks "Turn on notifications". A device
 * that already allowed them is quietly subscribed again on each load of a signed-in session (never a prompt). Nothing
 * in a demo (mock) session.
 */
export function PushPrompt() {
  const t = useT('shell')
  const pending = usePushPrompt((s) => s.pending)
  const source = useSession((s) => s.source)
  const userId = useSession((s) => s.currentUser?.id)
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)

  const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted'

  useEffect(() => {
    if (source !== 'server' || !userId || !granted || (syncedThisLoad && !pending)) return
    syncedThisLoad = true
    usePushPrompt.getState().clear()
    // After a sign-in always (a new session); on a reload only if the browser's subscription changed (a rotated key).
    void enableDevicePush({ ask: false, onlyIfChanged: !pending })
  }, [pending, source, userId, granted])

  useEffect(() => {
    if (!pending || source !== 'server' || !userId || granted) return
    usePushPrompt.getState().clear()
    if (pushOfferDismissed(userId)) return
    let live = true
    void canOfferPush().then((ok) => live && ok && setVisible(true))
    return () => {
      live = false
    }
  }, [pending, source, userId, granted])

  // Prompt 38: the install banner waits while this offer is on screen (one question at a time).
  const showing = visible && source === 'server'
  useEffect(() => {
    usePushPrompt.getState().setOfferOpen(showing)
    return () => usePushPrompt.getState().setOfferOpen(false)
  }, [showing])

  if (!showing) return null

  async function allow() {
    // This click subscribes; the granted-permission sync above must not do it a second time.
    syncedThisLoad = true
    setBusy(true)
    const result = await enableDevicePush()
    setBusy(false)
    setVisible(false)
    if (result === 'enabled') toast.success(t('push.enabled'))
    else if (result === 'blocked') toast.info(t('push.blocked'))
    else if (result === 'failed') toast.error(t('push.failed'))
  }

  function later() {
    if (userId) dismissPushOffer(userId)
    setVisible(false)
  }

  return (
    <div role="region" aria-label={t('push.title')} className="border-b border-line bg-paper px-4 py-2.5 lg:px-7" data-testid="push-prompt">
      <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-3">
        <BellRing className="size-4 shrink-0 text-role" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">{t('push.title')}</p>
          <p className="text-xs text-ink2">{t('push.body')}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="ghost" size="sm" onClick={later} disabled={busy}>
            {t('push.later')}
          </Button>
          <Button size="sm" onClick={() => void allow()} disabled={busy}>
            {t('push.allow')}
          </Button>
        </div>
      </div>
    </div>
  )
}
