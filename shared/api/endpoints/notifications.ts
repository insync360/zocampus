// Moved from src/data/notifications/api.ts (native app Phase 1): the web and the app call the API through the same factories.
// Calls for the notification centre and web push (Prompt 15). The contract is shared/notifications.ts; the server is
// server/src/routes/notifications.ts. Writes carry an Idempotency-Key and the CSRF header (shared/api/client.ts).
import type { NotificationPage, PushConfig, PushSubscriptionInput } from '../../notifications'
import type { EndpointClient } from './client'

export function createNotificationsApi(client: EndpointClient) {
  return {
    list: (limit = 20) => client.get<NotificationPage>('/v1/notifications', { query: { limit } }),
    unreadCount: () => client.get<{ unread: number }>('/v1/notifications/unread-count'),
    markRead: (id: string) => client.post<{ id: string; readAt: string }>(`/v1/notifications/${id}/read`, {}),
    markAllRead: () => client.post<{ updated: number }>('/v1/notifications/read-all', {}),
    pushConfig: () => client.get<PushConfig>('/v1/push/config'),
    subscribe: (subscription: PushSubscriptionInput) =>
      client.post<{ id: string }>('/v1/push/subscriptions', subscription),
    unsubscribe: (endpoint: string) => client.post<{ removed: number }>('/v1/push/subscriptions/remove', { endpoint }),
  }
}

export type NotificationsApi = ReturnType<typeof createNotificationsApi>
