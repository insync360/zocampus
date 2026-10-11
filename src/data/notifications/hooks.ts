// The bell's data in an API session (Prompt 15, through the Prompt 9 pattern): the person's latest items from the
// notification centre, refreshed every minute (an absent alert arrives without a reload), and the read actions, which
// refresh the list and the count. In a mock session nothing is fetched; the bell keeps reading the mock.
import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { NotificationItem } from '@/mock'
import { useDataSource } from '@/data/source'
import { useSession } from '@/store/session'
import { notificationKeys, notificationsApi, type NotificationsApi } from './api'
import { toNotificationItem } from './normalize'

export interface ServerNotifications {
  items: NotificationItem[]
  unread: number
  markRead(id: string): Promise<void>
  markAllRead(): Promise<void>
}

/** The ids of the bell's staff leave and claim items, as one string (it changes when one arrives). */
export function hrNoticeIds(entries: readonly { id: string; titleKey: string }[]): string {
  return entries
    .filter((e) => e.titleKey.startsWith('notice.leave') || e.titleKey.startsWith('notice.claim'))
    .map((e) => e.id)
    .join(',')
}

/** The ids of the bell's "payslip ready" items, as one string (it changes when one arrives). */
export function payslipNoticeIds(entries: readonly { id: string; titleKey: string }[]): string {
  return entries
    .filter((e) => e.titleKey === 'notice.payslip')
    .map((e) => e.id)
    .join(',')
}

/** How many items the bell fetches (it shows the first five). */
const BELL_ITEMS = 20

export function useServerNotifications(api: NotificationsApi = notificationsApi): ServerNotifications | null {
  const source = useDataSource()
  const client = useQueryClient()
  // A support view (Prompt 33) is nobody at the school: it has no notifications, and asking would only be refused.
  const supportView = useSession((s) => s.support !== null)
  const enabled = source === 'api' && !supportView
  const list = useQuery({
    queryKey: notificationKeys.list,
    queryFn: () => api.list(BELL_ITEMS),
    enabled,
    refetchInterval: 60_000,
  })
  const refresh = () => client.invalidateQueries({ queryKey: notificationKeys.all })
  // Prompt 28: a new leave or claim item (a request for the people who decide, a decision for the person who asked)
  // means the HR queues, balances and the person's own requests have moved: read them again.
  const hrItems = hrNoticeIds(list.data?.entries ?? [])
  const seenHrItems = useRef<string | null>(null)
  useEffect(() => {
    if (!enabled || list.data === undefined) return
    if (seenHrItems.current !== null && seenHrItems.current !== hrItems) void client.invalidateQueries({ queryKey: ['hr'] })
    seenHrItems.current = hrItems
  }, [enabled, list.data, hrItems, client])
  // Prompt 29: a new "payslip ready" item means a run was published: the person's payslips (and the claims it paid)
  // are read again.
  const payslipItems = payslipNoticeIds(list.data?.entries ?? [])
  const seenPayslipItems = useRef<string | null>(null)
  useEffect(() => {
    if (!enabled || list.data === undefined) return
    if (seenPayslipItems.current !== null && seenPayslipItems.current !== payslipItems) {
      void client.invalidateQueries({ queryKey: ['payroll'] })
      void client.invalidateQueries({ queryKey: ['hr'] })
    }
    seenPayslipItems.current = payslipItems
  }, [enabled, list.data, payslipItems, client])
  const read = useMutation({ mutationFn: (id: string) => api.markRead(id), onSettled: refresh })
  const readAll = useMutation({ mutationFn: () => api.markAllRead(), onSettled: refresh })
  if (supportView) return { items: [], unread: 0, markRead: async () => undefined, markAllRead: async () => undefined }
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
