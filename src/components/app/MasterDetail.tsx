import { useState, type ReactNode } from 'react'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import { Button } from '@/components/ui/button'

interface MasterDetailProps {
  list: ReactNode
  detail: ReactNode
  listTitle?: ReactNode
  /** Adds a button to hide the list column so the detail gets the full width. */
  collapsible?: boolean
  defaultCollapsed?: boolean
  className?: string
}

/** List column (360px) on the left, detail fills the rest. */
export function MasterDetail({ list, detail, listTitle, collapsible, defaultCollapsed = false, className }: MasterDetailProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const t = useT('ui')
  const showHeader = Boolean(listTitle) || collapsible

  return (
    <div
      className={cn(
        'grid min-h-[480px] overflow-hidden rounded-card border border-line bg-paper',
        collapsed ? 'grid-cols-[minmax(0,1fr)]' : 'grid-cols-[360px_minmax(0,1fr)]',
        className,
      )}
    >
      {!collapsed && (
        <aside className="flex min-h-0 flex-col border-r border-line">
          {showHeader && (
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line pr-2 pl-4">
              <span className="truncate text-sm font-bold text-ink">{listTitle}</span>
              {collapsible && (
                <Button variant="ghost" size="icon-sm" aria-label={t('masterDetail.hideList')} onClick={() => setCollapsed(true)}>
                  <PanelLeftClose />
                </Button>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">{list}</div>
        </aside>
      )}
      <section className="flex min-h-0 min-w-0 flex-col overflow-y-auto">
        {collapsed && (
          <div className="border-b border-line px-3 py-2">
            <Button variant="ghost" size="sm" onClick={() => setCollapsed(false)}>
              <PanelLeftOpen />
              {t('masterDetail.showList')}
            </Button>
          </div>
        )}
        {detail}
      </section>
    </div>
  )
}

interface MasterListItemProps {
  selected?: boolean
  onClick: () => void
  children: ReactNode
  className?: string
}

/** A selectable row for the MasterDetail list column. */
export function MasterListItem({ selected, onClick, children, className }: MasterListItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'flex w-full cursor-pointer items-center gap-3 border-b border-line px-4 py-3 text-left transition-colors hover:bg-paper2',
        selected && 'bg-role-tint shadow-[inset_3px_0_0_var(--role-accent)] hover:bg-role-tint',
        className,
      )}
    >
      {children}
    </button>
  )
}
