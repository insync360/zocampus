// API notification → the bell's NotificationItem (src/mock/index.ts), so the bell renders server items exactly as it
// renders the mock's. Pure, for the data-layer tests.
import { fillNotificationText, isAppPath, PUSH_TEXT, type NotificationEntry } from '@shared/notifications'
import type { NotificationItem } from '@/mock'

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000

/** An instant → "YYYY-MM-DDTHH:mm" in IST, the local time the bell's formatDateTime reads. */
export function istLocal(iso: string): string {
  return new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 16)
}

/** Today in IST, "YYYY-MM-DD" (the bell's "Today" / "Yesterday" for server items). */
export function istToday(now: Date = new Date()): string {
  return istLocal(now.toISOString()).slice(0, 10)
}

export function toNotificationItem(entry: NotificationEntry): NotificationItem {
  return {
    id: entry.id,
    kind: 'alert',
    // The English wording, for anything that can't translate; the bell uses titleKey + titleVars.
    title: fillNotificationText(PUSH_TEXT[entry.titleKey].en.body, entry.titleVars, 'en'),
    titleKey: entry.titleKey,
    titleVars: entry.titleVars,
    at: istLocal(entry.createdAt),
    module: entry.module,
    unread: entry.readAt === null,
    refId: entry.id,
    // Only a path inside the app is ever followed.
    link: isAppPath(entry.link) ? entry.link : undefined,
  }
}
