import { useEffect, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Check, ChevronsUpDown, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MODULES } from '@/lib/design'
import { useIsTablet } from '@/lib/responsive'
import { fullName, getChildrenOf, getInbox, sectionLabel, type Student } from '@/mock'
import { useLiveData, useSession, type AppRole } from '@/store'
import { useT } from '@/i18n'
import { useChildrenLoader } from '@/data/people/loaders'
import { usePeopleCache } from '@/store/peopleCache'
import { Avatar, toast } from '@/components/app'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { findActiveItem, visibleNav, type NavItem } from './nav'

/**
 * The menu itself: the parent's child switcher, the grouped items and the bottom group. Shared by the
 * sidebar and, on a console phone, the top bar's slide-over drawer (Prompt 35).
 */
export function SidebarNav({
  role,
  railed = false,
  onNavigate,
  footer,
}: {
  role: AppRole
  railed?: boolean
  onNavigate?: () => void
  footer?: ReactNode
}) {
  useLiveData()
  const t = useT('shell')
  const activeModules = useSession((s) => s.activeModules)
  const { pathname } = useLocation()

  const groups = visibleNav(role, activeModules)
  const active = findActiveItem(groups, pathname)
  const isConsole = role === 'admin' || role === 'accountant'
  const inboxUnread = role === 'parent' ? getInbox('parent').filter((a) => a.unread).length : 0

  const renderItem = (item: NavItem) => (
    <NavRow
      key={item.to}
      item={item}
      label={item.labelKey ? t(item.labelKey) : item.label}
      active={active?.to === item.to}
      collapsed={railed}
      dot={isConsole}
      badge={item.badge === 'inbox' ? inboxUnread : 0}
      onNavigate={onNavigate}
    />
  )

  return (
    <>
      {role === 'parent' && (
        <div className="border-b border-line p-3">
          <ChildSwitcher collapsed={railed} />
        </div>
      )}

      <nav aria-label={t('mainNavigation')} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-3 [scrollbar-width:thin]">
        {groups
          .filter((g) => !g.bottom)
          .map((g, i) => (
            <div key={g.label ?? i} className={cn(i > 0 && (railed ? 'mt-2 border-t border-line pt-2' : 'mt-4'))}>
              {g.label && !railed && <p className="px-3 pb-1 text-[11px] font-bold tracking-wider text-ink3 uppercase">{g.label}</p>}
              <div className="space-y-0.5">{g.items.map(renderItem)}</div>
            </div>
          ))}
      </nav>

      <div className="space-y-0.5 border-t border-line px-2 py-2">
        {groups.filter((g) => g.bottom).flatMap((g) => g.items.map(renderItem))}
        {footer}
      </div>
    </>
  )
}

export function Sidebar({ role }: { role: AppRole }) {
  const t = useT('shell')
  const collapsed = useSession((s) => s.sidebarCollapsed)
  const toggle = useSession((s) => s.toggleSidebar)
  // Tablets always use the 64px rail (Prompt 34), the console included; phones hide the sidebar entirely.
  const tablet = useIsTablet()
  const railed = collapsed || tablet

  return (
    <aside
      className={cn(
        'hidden h-full shrink-0 flex-col border-r border-line bg-paper transition-[width] duration-150 md:flex',
        railed ? 'w-16' : 'w-60',
      )}
    >
      <SidebarNav
        role={role}
        railed={railed}
        footer={
          // On a tablet the rail is the layout, so there is nothing to collapse.
          !tablet && (
            <button
              type="button"
              onClick={toggle}
              aria-label={collapsed ? t('expandSidebar') : t('collapseSidebar')}
              aria-expanded={!collapsed}
              className={cn(
                'flex h-9 w-full cursor-pointer items-center gap-3 rounded-control px-3 text-sm font-medium text-ink3 hover:bg-paper2 hover:text-ink',
                collapsed && 'justify-center px-0',
              )}
            >
              {collapsed ? <PanelLeftOpen className="size-[18px]" aria-hidden /> : <PanelLeftClose className="size-[18px]" aria-hidden />}
              {!collapsed && t('collapse')}
            </button>
          )
        }
      />
    </aside>
  )
}

function NavRow({
  item,
  label,
  active,
  collapsed,
  dot,
  badge,
  onNavigate,
}: {
  item: NavItem
  label: string
  active: boolean
  collapsed: boolean
  dot: boolean
  badge: number
  onNavigate?: () => void
}) {
  const t = useT('shell')
  const Icon = item.icon
  const isAi = item.module === 'ai'
  const moduleBg = item.module ? MODULES[item.module].bg : 'bg-ink3/40'

  const leading =
    dot && !collapsed ? (
      <span aria-hidden className={cn('size-2 shrink-0 rounded-[2px]', moduleBg)} />
    ) : isAi ? (
      <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-md bg-ai text-white">
        <Icon className="size-3.5" />
      </span>
    ) : (
      <Icon aria-hidden className={cn('size-[18px] shrink-0', active ? 'text-role' : 'text-ink3 group-hover:text-ink2')} />
    )

  const link = (
    <Link
      to={item.to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? (badge ? t('unreadCount', { label, count: badge }) : label) : undefined}
      className={cn(
        'group relative flex h-10 items-center gap-3 rounded-control px-3 text-sm font-semibold transition-colors',
        active ? 'bg-role-tint text-role' : 'text-ink2 hover:bg-paper2 hover:text-ink',
        collapsed && 'justify-center px-0',
      )}
    >
      {active && <span aria-hidden className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-role" />}
      {leading}
      {collapsed && dot && item.module && <span aria-hidden className={cn('absolute right-3 bottom-2 size-1.5 rounded-[1px]', moduleBg)} />}
      {!collapsed && <span className="flex-1 truncate">{label}</span>}
      {badge > 0 &&
        (collapsed ? (
          <span aria-hidden className="absolute top-1.5 right-3 size-2 rounded-full bg-role ring-2 ring-paper" />
        ) : (
          <span className="min-w-5 rounded-full bg-role px-1.5 text-center text-[11px] leading-5 font-bold text-white tabular-nums">{badge}</span>
        ))}
    </Link>
  )

  if (!collapsed) return link
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{badge ? t('unreadTooltip', { label, count: badge }) : label}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Parent only: which child the portal shows. In the sidebar (or its rail) on tablets and desktops;
 * `compact` puts the same control in the top bar on phones, where there is no sidebar.
 */
export function ChildSwitcher({ collapsed = false, compact = false }: { collapsed?: boolean; compact?: boolean }) {
  const t = useT('shell')
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const selectChild = useSession((s) => s.selectChild)
  // Prompt 9: an API session loads the parent's children from the API (every parent page has this switcher).
  useChildrenLoader()
  usePeopleCache((s) => s.childIds)
  const children = user ? getChildrenOf(user.id) : []
  const current = children.find((c) => c.id === selectedId) ?? children[0]
  // A parent the mock doesn't know starts with no child selected: pick the first once the list arrives.
  useEffect(() => {
    if (current && current.id !== selectedId) selectChild(current.id)
  }, [current, selectedId, selectChild])
  if (!current) return null

  const label = (s: Student) => `${s.firstName}, ${sectionLabel(s.sectionId)}`

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t('viewingChild', { child: label(current) })}
        className={cn(
          'flex cursor-pointer items-center gap-2.5 rounded-control border border-line bg-paper text-left hover:bg-paper2',
          compact ? 'min-h-11 min-w-0 px-2 py-1.5' : 'w-full p-2',
          collapsed && !compact && 'justify-center border-0 p-1',
        )}
      >
        <Avatar name={fullName(current)} size={collapsed && !compact ? 'sm' : compact ? 'sm' : 'md'} />
        {compact ? (
          <>
            <span className="min-w-0 truncate text-sm font-bold text-ink">{label(current)}</span>
            <ChevronsUpDown className="size-4 shrink-0 text-ink3" aria-hidden />
          </>
        ) : (
          !collapsed && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-semibold text-ink3">{t('viewing')}</span>
                <span className="block truncate text-sm font-bold text-ink">{label(current)}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-ink3" aria-hidden />
            </>
          )
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side={collapsed && !compact ? 'right' : 'bottom'} className="w-56">
        <DropdownMenuLabel className="text-xs text-ink3">{t('yourChildren')}</DropdownMenuLabel>
        {children.map((c) => (
          <DropdownMenuItem
            key={c.id}
            onSelect={() => {
              if (c.id === current.id) return
              selectChild(c.id)
              toast.info(t('showingChild', { name: c.firstName }))
            }}
          >
            <Avatar name={fullName(c)} size="sm" />
            <span className="flex-1 font-semibold">{label(c)}</span>
            {c.id === current.id && <Check className="size-4 text-role" aria-label={t('selected')} />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
