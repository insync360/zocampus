// A support view in the app (Prompt 33, BILL-5): a platform team member looking at one school, read-only.
//
// - installSupportViewHandling() (main.tsx, once): what the whole app does when the API says the view is over
//   (support_ended: forget the session and say why) or that it tried to change something (support_read_only: one
//   toast, however many calls were refused).
// - useServerNow(): the server's clock, ticking, for countdowns that must not trust the device's.
// - The wording of the banner and of the two support pages. English only: the reader is the platform team (the
//   screens around it are the console's, which is English for everyone).
import { useEffect, useState } from 'react'
import { toast } from '@/components/app/Toast'
import { useSession } from '@/store/session'
import { endSupportView } from '@/store/serverSession'
import { setApiErrorListener } from './api'

export const SUPPORT_VIEW_TEXT = {
  label: 'Support view',
  team: 'School OS support',
  readOnly: 'read-only',
  viewing: 'is viewing',
  reason: 'Reason',
  grantedBy: 'Granted by',
  breakGlass: 'Opened without consent (break-glass)',
  endsIn: 'Ends in',
  ending: 'Ending…',
  leave: 'Leave support view',
  leaving: 'Leaving…',
  recorded: 'Every page you open is recorded in the school’s audit log.',
  refusedWrite: 'This is a support view: nothing can be changed',
  refusedWriteDetail: 'The attempt was recorded in the school’s audit log.',
} as const

let lastRefusalToast = 0

/** Wires the app-wide reactions to a support view's refusals. Call once. */
export function installSupportViewHandling(): void {
  setApiErrorListener((error) => {
    if (error.code === 'support_ended') {
      // While a new code is being redeemed, an old cookie's ending is not this page's news.
      if (globalThis.location?.pathname.startsWith('/support/enter')) return
      // Only a support view ends this way. Anyone else holding a stale support cookie is simply signed out.
      const session = useSession.getState()
      if (session.support) endSupportView()
      else if (session.source === 'server') session.signOut()
      return
    }
    if (error.code === 'support_read_only') {
      // A screen may fire several writes at once: say it once.
      const now = Date.now()
      if (now - lastRefusalToast < 4_000) return
      lastRefusalToast = now
      toast.error(SUPPORT_VIEW_TEXT.refusedWrite, { description: SUPPORT_VIEW_TEXT.refusedWriteDetail })
    }
  })
}

/** The server's time (ms), re-read every `everyMs`: the device's clock corrected by the skew /api/v1/me measured. */
export function useServerNow(everyMs = 1_000, skewMs?: number): number {
  const sessionSkew = useSession((s) => s.serverSkewMs)
  const skew = skewMs ?? sessionSkew
  const [now, setNow] = useState(() => Date.now() + skew)
  useEffect(() => {
    setNow(Date.now() + skew)
    const timer = setInterval(() => setNow(Date.now() + skew), everyMs)
    return () => clearInterval(timer)
  }, [everyMs, skew])
  return now
}

/** "12:05" (minutes:seconds) left until `untilMs`; "0:00" once past. */
export function countdown(untilMs: number, nowMs: number): string {
  const left = Math.max(0, Math.ceil((untilMs - nowMs) / 1000))
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
}
