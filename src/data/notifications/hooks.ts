// The bell's data in an API session (Prompt 15, through the Prompt 9 pattern): the person's latest items from the
// notification centre, refreshed every minute (an absent alert arrives without a reload), and the read actions, which
// refresh the list and the count. In a mock session nothing is fetched; the bell keeps reading the mock.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { NotificationItem } from '@/mock'
import { useDataSource } from '@/data/source'
import { notificationKeys, notificationsApi, type NotificationsApi } from './api'
import { toNotificationItem } from './normalize'

export interface ServerNotifications {
  items: NotificationItem[]
  unread: number
  markRead(id: string): Promise<void>
  markAllRead(): Promise<void>
}

/** How many items the bell fetches (it shows the first five). */
const BELL_ITEMS = 20

export function useServerNotifications(api: NotificationsApi = notificationsApi): ServerNotifications | null {
  const source = useDataSource()
  const client = useQueryClient()
  const enabled = source === 'api'
  const list = useQuery({
    queryKey: notificationKeys.list,
    queryFn: () => api.list(BELL_ITEMS),
    enabled,
    refetchInterval: 60_000,
  })
  const refresh = () => client.invalidateQueries({ queryKey: notificationKeys.all })
  const read = useMutation({ mutationFn: (id: string) => api.markRead(id), onSettled: refresh })
  const readAll = useMutation({ mutationFn: () => api.markAllRead(), onSettled: refresh })
  if (!enabled) return null
  return {
    items: (list.data?.entries ?? []).map(toNotificationItem),
    unread: list.data?.unread ?? 0,
    markRead: async (id) => {
      await read.mutateAsync(id)
    },
    markAllRead: async () => {
      await readAll.mutateAsync()
    },
  }
}
