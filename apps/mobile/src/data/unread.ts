// The Inbox tab's unread badge: GET /v1/notifications/unread-count, refetched every 60 s while the app is in the
// foreground (and not at all in the background).
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { notificationsApi } from './client'

export const UNREAD_KEY = ['notifications', 'unread'] as const
export const UNREAD_REFRESH_MS = 60_000

function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setActive(next === 'active'))
    return () => sub.remove()
  }, [])
  return active
}

export function useUnreadCount(): number {
  const active = useAppActive()
  const query = useQuery({
    queryKey: UNREAD_KEY,
    queryFn: () => notificationsApi.unreadCount(),
    refetchInterval: active ? UNREAD_REFRESH_MS : false,
    refetchIntervalInBackground: false,
  })
  return query.data?.unread ?? 0
}
