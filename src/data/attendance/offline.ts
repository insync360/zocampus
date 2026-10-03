// Sends the attendance saved on this phone (Prompt 13): when the app opens in a real session, when the browser says
// it is back online, when the signed-in person changes, and every 30 seconds while anything waits (a phone can be
// "online" with no route to the server). Called once from main.tsx. Tells the teacher what happened to each.
import { translate } from '@/i18n'
import { formatTime } from '@/lib/format'
import { toast } from '@/components/app'
import { useAttendanceCache } from '@/store/attendanceCache'
import { useSession } from '@/store/session'
import { actionErrorMessage } from '@/data/people/actions'
import { flushSavedSubmissions, queueIdentity } from './actions'
import type { FlushOutcome } from './queue'

const RETRY_MS = 30_000

function report(outcomes: FlushOutcome[]) {
  // Only the signed-in person hears about their own registers.
  const who = queueIdentity()
  for (const o of outcomes) {
    if (o.item.userId !== who?.userId || o.item.school !== who.school) continue
    if (o.kind === 'resolved') {
      toast.info(translate('teacher', 'mark.sent'), { description: translate('teacher', 'mark.sentDesc', { register: o.item.label }) })
      continue
    }
    if (o.kind === 'expired') {
      toast.error(translate('teacher', 'mark.notSent', { register: o.item.label }), { description: translate('teacher', 'mark.expiredDesc') })
      continue
    }
    if (o.kind === 'sent') {
      toast.success(translate('teacher', 'mark.sent'), { description: translate('teacher', 'mark.sentDesc', { register: o.item.label }) })
    } else if (o.kind === 'taken') {
      const details = (o.error.details ?? {}) as { markedBy?: string; markedAt?: string }
      toast.error(translate('teacher', 'mark.notSentTaken', { register: o.item.label }), {
        description: translate('teacher', 'mark.notSentTakenDesc', { name: details.markedBy ?? '—', time: details.markedAt ? formatTime(details.markedAt) : '—' }),
      })
    } else if (o.kind === 'refused') {
      toast.error(translate('teacher', 'mark.notSent', { register: o.item.label }), { description: actionErrorMessage(o.error) })
    }
  }
}

let installed = false

export function installAttendanceQueue(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const run = () => {
    if (!queueIdentity()) return
    void flushSavedSubmissions()
      .then(report)
      .catch(() => undefined)
  }
  const identityOf = () => {
    const who = queueIdentity()
    return who ? `${who.userId}@${who.school}` : ''
  }
  let identity = identityOf()
  useSession.subscribe(() => {
    const next = identityOf()
    if (next === identity) return
    identity = next
    run()
  })
  window.addEventListener('online', run)
  window.setInterval(() => {
    if (Object.keys(useAttendanceCache.getState().pending).length && navigator.onLine) run()
  }, RETRY_MS)
  run()
}
