// Opening a notification or a school web link. A tap (warm, or the one that cold-started the app) leaves its link here,
// and so does a school web link (src/webLinks.ts, with the link's school and address); the parent shell
// takes it once the session is ready and the children are loaded, selects the child the link names (only if it is
// theirs), and opens the screen (src/links.ts routeForLink). The staff shell takes it once the role's tabs are known,
// and opens the tab the link names, or Today when the role has no such tab.
import * as Notifications from 'expo-notifications'
import { router, type Href } from 'expo-router'
import { useEffect } from 'react'
import { routeForLink, type LinkSession } from './links'
import { useCanTakeLinks } from './lock/lockStore'
import { usePendingLink } from './pendingLink'
import { usePrefs } from './store/prefs'
import { divertWebLink } from './webLinks'

export { usePendingLink } from './pendingLink'

/** Takes the waiting link; a web link that is another school's, or has no screen here, is handled and gives null. */
function takePendingLink(session: LinkSession): string | null {
  const { link, school, url } = usePendingLink.getState()
  usePendingLink.getState().set(null)
  if (!link) return null
  if (school && url && divertWebLink({ link, school, url }, session)) return null
  return link
}

/** The link a tapped notification carries: FCM data `{ link, tag }` (server/src/messaging/fcm.ts). */
export function linkOfResponse(response: Notifications.NotificationResponse): string | null {
  const request = response.notification.request
  const fromContent = (request.content.data as Record<string, unknown> | null | undefined)?.link
  if (typeof fromContent === 'string') return fromContent
  // Some Android builds hand the FCM message over as the trigger instead.
  const trigger = request.trigger as { remoteMessage?: { data?: Record<string, unknown> } } | null
  const fromTrigger = trigger?.remoteMessage?.data?.link
  return typeof fromTrigger === 'string' ? fromTrigger : null
}

/**
 * Taps already handled, for the life of the JS runtime. Module scope on purpose: on Android, Back destroys the
 * activity but not the runtime, and the launcher remounts the root layout, which must not open the same tap twice.
 */
const seen = new Set<string>()

/** Records a tap once, and forgets it as the "last response" so a later launch doesn't replay it. */
function take(response: Notifications.NotificationResponse | null): void {
  if (!response) return
  const id = response.notification.request.identifier
  if (seen.has(id)) return
  seen.add(id)
  try {
    Notifications.clearLastNotificationResponse()
  } catch {
    // Not available on this platform: `seen` still stops a replay while the app runs.
  }
  const link = linkOfResponse(response)
  if (link) usePendingLink.getState().set(link)
}

/** Root layout: records every tap, including the one that launched the app, once each. */
export function useNotificationTaps(): void {
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener(take)
    void Notifications.getLastNotificationResponseAsync()
      .then(take)
      .catch(() => undefined)
    return () => sub.remove()
  }, [])
}

/** Parent shell: once the children are known, opens a waiting link. */
// Only the shell of the signed-in session takes a link, and maps it for that session only. Sign-out clears a waiting
// link (app/_layout.tsx), so it can never open under the next person.
export function useOpenPendingLink(children: readonly { id: string }[], ready: boolean): void {
  const link = usePendingLink((s) => s.link)
  const unlocked = useCanTakeLinks() // not while the app is locked, or may be about to lock (src/lock)
  useEffect(() => {
    // The lock check comes first: taking the link clears it and may open a browser tab or the mismatch screen.
    if (!link || !ready || !unlocked) return
    const taken = takePendingLink('parent')
    if (!taken) return
    const route = routeForLink(taken, children)
    if (route.childId) usePrefs.getState().setSelectedChildId(route.childId)
    router.push({ pathname: route.pathname, params: route.params } as Href)
  }, [link, ready, unlocked, children])
}

/** Staff shell: opens a waiting link on the tab it names, when the role has that tab (else Today). */
export function useOpenPendingStaffLink(tabs: readonly string[], ready: boolean): void {
  const link = usePendingLink((s) => s.link)
  const unlocked = useCanTakeLinks()
  useEffect(() => {
    if (!link || !ready || !unlocked) return
    const taken = takePendingLink('staff')
    if (!taken) return
    const route = routeForLink(taken, [], 'staff')
    const tab = route.pathname === '/(staff)' ? 'today' : route.pathname.slice('/(staff)/'.length)
    const target = tabs.includes(tab) ? route : { pathname: '/(staff)', params: {} }
    router.push({ pathname: target.pathname, params: target.params } as Href)
  }, [link, ready, unlocked, tabs])
}
