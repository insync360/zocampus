// The Inbox tab's badge: the family's unread circulars plus unread messages from teachers, from the Inbox's own
// answers (GET /v1/circulars/inbox, GET /v1/threads), polled every 60 s while the app is in the foreground.
//
// Not /v1/notifications/unread-count: that counts the web's bell (homework, fees, results too), and the app has no bell
// to clear those from, so the badge would never go down. Every item counted here is cleared by opening it in the
// Inbox. The web's own Inbox tab counts unread circulars; the app adds teachers' messages because, without a bell,
// the Inbox is where a new message is noticed.
import { INBOX_KEYS, INBOX_REFRESH_MS, useCirculars } from './inbox'
import { useThreads } from './inboxThreads'

/** Invalidate this to refresh the badge (it covers every Inbox query). */
export const UNREAD_KEY = INBOX_KEYS.all
export const UNREAD_REFRESH_MS = INBOX_REFRESH_MS

export function useUnreadCount(): number {
  const circulars = useCirculars()
  const threads = useThreads()
  const messages = (threads.data?.threads ?? []).reduce((sum, t) => sum + t.unread, 0)
  return (circulars.data?.unread ?? 0) + messages
}
