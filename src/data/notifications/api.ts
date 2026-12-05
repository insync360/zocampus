// The notification calls now live in shared/api/endpoints/notifications.ts (used by the web and the native app). This
// file keeps the web's singleton on the browser client and the web's query keys.
import { createNotificationsApi as createShared, type NotificationsApi } from '@shared/api/endpoints/notifications'
import { api, type ApiClient } from '@/lib/api'

export type { NotificationsApi } from '@shared/api/endpoints/notifications'

export function createNotificationsApi(client: ApiClient = api): NotificationsApi {
  return createShared(client)
}

export const notificationsApi = createNotificationsApi()

/** Query keys: one prefix, so a read invalidates the list and the count together. */
export const notificationKeys = {
  all: ['notifications'] as const,
  list: ['notifications', 'list'] as const,
}
