import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Ellipsis } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getInbox } from '@/mock'
import { useLiveData, useSession, type AppRole } from '@/store'
import { isConsoleRole, useT } from '@/i18n'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { findActiveItem, visibleNav, type NavItem } from './nav'

/**
 * Phone navigation (Prompt 34): five tabs, icon above label, active tab in the role accent. Hidden from `md`
 * up, where the sidebar or its rail takes over. It is a flex sibling of the content area, not fixed, so a
 * page's sticky footer sits above it. A role with more than five menu items (the teacher has six) keeps four
 * tabs and a More menu, so nothing in the menu is out of reach.
 */
export function BottomTabs({ role }: { role: AppRole }) {
  useLiveData()
  const t = useT('shell')
  const activeModules = useSession((s) => s.activeModules)
  const { pathname } = useLocation()
  const navigate = useNavigate()

  const groups = visibleNav(role, activeModules)
  const all = groups.flatMap((g) => g.items)
  const overflow = all.length > 5 ? all.slice(4) : []
  const items = all.length > 5 ? all.slice(0, 4) : all
  const active = findActiveItem(groups, pathname)
  const inboxUnread = role === 'parent' ? getInbox('parent').filter((a) => a.unread).length : 0

  // The console has far more than five items, so it uses the top bar's menu drawer instead (Prompt 35).
  if (all.length === 0 || isConsoleRole(role)) return null

  const labelOf = (item: NavItem) => (item.labelKey ? t(item.labelKey) : item.label)
  const tabClass = (on: boolean) =>
    cn(
      'relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-semibold',
      on ? 'text-role' : 'text-ink3',
    )

  return (
    <nav
      aria-label={t('mainNavigation')}
      className="flex shrink-0 border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {items.map((item) => {
        const on = active?.to === item.to
        const label = labelOf(item)
        const badge = item.badge === 'inbox' ? inboxUnread : 0
        const Icon = item.icon
        return (
          <Link
            key={item.to}
            to={item.to}
            aria-current={on ? 'page' : undefined}
            aria-label={badge ? t('unreadCount', { label, count: badge }) : undefined}
            className={tabClass(on)}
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

      {overflow.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger className={cn(tabClass(overflow.some((i) => i.to === active?.to)), 'cursor-pointer')}>
            {overflow.some((i) => i.to === active?.to) && <span aria-hidden className="absolute inset-x-3 top-0 h-[3px] rounded-b-full bg-role" />}
            <Ellipsis aria-hidden className="size-5" />
            <span className="w-full truncate text-center">{t('nav.more')}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="w-52">
            <DropdownMenuLabel className="text-xs text-ink3">{t('nav.moreMenu')}</DropdownMenuLabel>
            {overflow.map((item) => {
              const Icon = item.icon
              return (
                <DropdownMenuItem key={item.to} onSelect={() => navigate(item.to)}>
                  <Icon aria-hidden className={cn('size-4', active?.to === item.to ? 'text-role' : 'text-ink3')} />
                  <span className="font-semibold">{labelOf(item)}</span>
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  )
}
