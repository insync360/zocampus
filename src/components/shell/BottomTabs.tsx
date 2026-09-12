import { Link, useLocation } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { getInbox } from '@/mock'
import { useLiveData, useSession, type AppRole } from '@/store'
import { useT } from '@/i18n'
import { findActiveItem, visibleNav, type NavItem } from './nav'

/**
 * Phone navigation (Prompt 34): the role's first five visible menu items, icon above label,
 * active tab in the role accent. Hidden from `md` up, where the sidebar or its rail takes over.
 * It is a flex sibling of the content area, not fixed, so sticky page footers sit above it.
 */
export function BottomTabs({ role }: { role: AppRole }) {
  useLiveData()
  const t = useT('shell')
  const activeModules = useSession((s) => s.activeModules)
  const { pathname } = useLocation()

  const groups = visibleNav(role, activeModules)
  const items = groups.flatMap((g) => g.items).slice(0, 5)
  const active = findActiveItem(groups, pathname)
  const inboxUnread = role === 'parent' ? getInbox('parent').filter((a) => a.unread).length : 0

  if (items.length === 0) return null

  return (
    <nav
      aria-label={t('mainNavigation')}
      className="flex shrink-0 border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {items.map((item: NavItem) => {
        const on = active?.to === item.to
        const label = item.labelKey ? t(item.labelKey) : item.label
        const badge = item.badge === 'inbox' ? inboxUnread : 0
        const Icon = item.icon
        return (
          <Link
            key={item.to}
            to={item.to}
            aria-current={on ? 'page' : undefined}
            aria-label={badge ? t('unreadCount', { label, count: badge }) : undefined}
            className={cn(
              'relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-semibold',
              on ? 'text-role' : 'text-ink3',
            )}
          >
            {on && <span aria-hidden className="absolute inset-x-3 top-0 h-[3px] rounded-b-full bg-role" />}
            <span className="relative">
              <Icon aria-hidden className={cn('size-5', item.module === 'ai' && !on && 'text-brand')} />
              {badge > 0 && <span aria-hidden className="absolute -top-0.5 -right-1.5 size-2 rounded-full bg-role ring-2 ring-paper" />}
            </span>
            <span className="w-full truncate text-center">{label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
