import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell } from 'lucide-react'
import { cn } from '@/lib/utils'
import { setAppBadge } from '@/lib/pwa'
import { MODULES } from '@/lib/design'
import { formatDateTime, formatDayMonth, formatMonthYear, parseISODate } from '@/lib/format'
import { getNotifications, TODAY_ISO, type NotificationItem } from '@/mock'
import { useDataStore, useLiveData, useSession, type AppRole } from '@/store'
import { useLang, useT } from '@/i18n'
import { useServerNotifications } from '@/data/notifications/hooks'
import { istToday } from '@/data/notifications/normalize'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useVisibleNav } from './useVisibleNav'

const LEAVE_TYPE_CODES = ['CL', 'SL', 'EL', 'LOP']

const DESTINATIONS: Record<NotificationItem['kind'], string[]> = {
  announcement: ['/parent/inbox', '/admin/communication'],
  approval: ['/staff/people', '/admin/staff'],
  payment: ['/admin/fees'],
  task: ['/staff/class/marks'],
  // API items (Prompt 15) carry their own link.
  alert: [],
}

/**
 * Bell with the five latest items for the role. Item titles are notice titles and names, so they stay as written.
 * In an API session (Prompt 15) the items come from the notification centre (GET /api/v1/notifications), read state
 * included; in a mock session from the mock, as before.
 */
export function Notifications({ role }: { role: AppRole }) {
  useLiveData()
  const t = useT('shell')
  const m = useT('me')
  const lang = useLang()
  const server = useServerNotifications()
  const user = useSession((s) => s.currentUser)
  const markAnnouncementRead = useDataStore((s) => s.markAnnouncementRead)
  const navigate = useNavigate()
  // Approvals, payments and tasks aren't stored as read; remember what was seen this session.
  const [seen, setSeen] = useState<Set<string>>(new Set())

  const items = server ? server.items : getNotifications(role, user?.id).map((n) => ({ ...n, unread: n.unread && !seen.has(n.id) }))
  const latest = items.slice(0, 5)
  const unread = server ? server.unread : items.filter((n) => n.unread).length
  // Prompt 38: the installed app's icon carries the unread count where the platform shows one (real sessions only).
  const badge = server ? unread : null
  useEffect(() => {
    if (badge !== null) setAppBadge(badge)
  }, [badge])
  // Server items are real times: "Today" is today in IST; the mock lives on its fixed day.
  const today = server ? istToday() : TODAY_ISO
  const paths = useVisibleNav(role).flatMap((g) => g.items.map((i) => i.to))

  /** Leave, payment and marks titles are written by the app, so they translate; circular titles are data. */
  function titleOf(n: NotificationItem) {
    if (!n.titleKey) return n.title
    const { leaveType, date, month, ...rest } = n.titleVars ?? {}
    return t(n.titleKey, {
      ...rest,
      // A leave type the app names is written in the reader's language; another school's own code keeps the server's name.
      ...(leaveType && LEAVE_TYPE_CODES.includes(leaveType) ? { type: m(`leaveType.${leaveType}` as 'leaveType.CL') } : {}),
      // A payroll month ("2026-09") is written in the reader's language ("September 2026"), in place of the English
      // name the push carries.
      ...(month && /^\d{4}-\d{2}$/.test(month) ? { month, monthName: formatMonthYear(month, lang) } : month ? { month } : {}),
      // A date value is an ISO day, written in the reader's language ("10 Sep").
      ...(date ? { date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? formatDayMonth(parseISODate(date), lang) : date } : {}),
    })
  }

  function markRead(n: NotificationItem) {
    if (server) {
      if (n.unread) server.markRead(n.id).catch(() => toast.error(t('markReadFailed')))
      return
    }
    if (n.kind === 'announcement') markAnnouncementRead(n.refId)
    setSeen((prev) => new Set(prev).add(n.id))
  }

  function open(n: NotificationItem) {
    markRead(n)
    // An API item's own link (checked to be an app path when it was loaded).
    if (n.link) {
      navigate(n.link)
      return
    }
    const to = DESTINATIONS[n.kind].find((p) => paths.includes(p))
    if (to) navigate(to)
    else toast.info(titleOf(n))
  }

  function markAll() {
    if (server) {
      server.markAllRead().then(
        () => toast.success(t('markedRead')),
        () => toast.error(t('markReadFailed')),
      )
      return
    }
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
                  <span className="block text-xs text-ink3">{formatDateTime(n.at, today, lang)}</span>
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
