import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MODULES } from '@/lib/design'
import { formatDateTime } from '@/lib/format'
import { getNotifications, TODAY_ISO, type NotificationItem } from '@/mock'
import { useDataStore, useLiveData, useSession, type AppRole } from '@/store'
import { useT } from '@/i18n'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { NAV } from './nav'

const DESTINATIONS: Record<NotificationItem['kind'], string[]> = {
  announcement: ['/parent/inbox', '/admin/communication'],
  approval: ['/staff/people', '/admin/staff'],
  payment: ['/admin/fees'],
  task: ['/staff/class/marks'],
}

/** Bell with the five latest items for the role. Item titles are notice titles and names, so they stay as written. */
export function Notifications({ role }: { role: AppRole }) {
  useLiveData()
  const t = useT('shell')
  const m = useT('me')
  const user = useSession((s) => s.currentUser)
  const markAnnouncementRead = useDataStore((s) => s.markAnnouncementRead)
  const navigate = useNavigate()
  // Approvals, payments and tasks aren't stored as read; remember what was seen this session.
  const [seen, setSeen] = useState<Set<string>>(new Set())

  const items = getNotifications(role, user?.id).map((n) => ({ ...n, unread: n.unread && !seen.has(n.id) }))
  const latest = items.slice(0, 5)
  const unread = items.filter((n) => n.unread).length
  const paths = NAV[role].flatMap((g) => g.items.map((i) => i.to))

  /** Leave, payment and marks titles are written by the app, so they translate; circular titles are data. */
  function titleOf(n: NotificationItem) {
    if (!n.titleKey) return n.title
    const { leaveType, ...rest } = n.titleVars ?? {}
    return t(n.titleKey, { ...rest, ...(leaveType ? { type: m(`leaveType.${leaveType}` as 'leaveType.CL') } : {}) })
  }

  function markRead(n: NotificationItem) {
    if (n.kind === 'announcement') markAnnouncementRead(n.refId)
    setSeen((prev) => new Set(prev).add(n.id))
  }

  function open(n: NotificationItem) {
    markRead(n)
    const to = DESTINATIONS[n.kind].find((p) => paths.includes(p))
    if (to) navigate(to)
    else toast.info(titleOf(n))
  }

  function markAll() {
    items.filter((n) => n.unread).forEach(markRead)
    toast.success(t('markedRead'))
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={unread ? t('notificationsUnread', { count: unread }) : t('notifications')} className="relative text-ink2">
          <Bell className="size-5" />
          {unread > 0 && (
            <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-role px-1 text-[10px] font-bold text-white ring-2 ring-paper tabular-nums">
              {unread}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-96 p-0">
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <p className="text-sm font-bold text-ink">{t('notifications')}</p>
          <span className="text-xs text-ink3">{unread ? t('unread', { count: unread }) : t('allCaughtUp')}</span>
        </div>
        {latest.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-ink3">{t('nothingNew')}</p>
        ) : (
          latest.map((n) => {
            const Icon = MODULES[n.module].icon
            return (
              <DropdownMenuItem key={n.id} onSelect={() => open(n)} className="items-start gap-3 rounded-none px-4 py-3">
                <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full', MODULES[n.module].soft)}>
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-sm leading-snug', n.unread ? 'font-semibold text-ink' : 'text-ink2')}>{titleOf(n)}</span>
                  <span className="block text-xs text-ink3">{formatDateTime(n.at, TODAY_ISO)}</span>
                </span>
                {n.unread && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-role" aria-label={t('unreadDot')} />}
              </DropdownMenuItem>
            )
          })
        )}
        <DropdownMenuSeparator className="my-0" />
        <div className="flex">
          <DropdownMenuItem disabled={!unread} onSelect={markAll} className="flex-1 justify-center rounded-none py-2.5 text-center font-semibold text-role">
            {t('markAllRead')}
          </DropdownMenuItem>
          {DESTINATIONS.announcement.some((p) => paths.includes(p)) && (
            <DropdownMenuItem
              onSelect={() => navigate(DESTINATIONS.announcement.find((p) => paths.includes(p))!)}
              className="flex-1 justify-center rounded-none py-2.5 text-center font-semibold text-ink2"
            >
              {t('viewAll')}
            </DropdownMenuItem>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
