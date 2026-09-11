import type { KeyboardEvent, ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { STATUS, type ModuleKey, type StatusKey } from '@/lib/design'
import { useT } from '@/i18n'
import { Button } from '@/components/ui/button'
import { ModuleChip } from './ModuleChip'

interface AlertRowProps {
  status: StatusKey
  title: ReactNode
  meta?: ReactNode
  module?: ModuleKey
  /** Optional right-side action, e.g. "Call parent". */
  action?: { label: string; onClick: () => void }
  /** Makes the whole row clickable (drill-down). */
  onClick?: () => void
  /** Let the title and meta wrap to two lines instead of truncating (narrow columns). */
  wrap?: boolean
  className?: string
}

export function AlertRow({ status, title, meta, module, action, onClick, wrap, className }: AlertRowProps) {
  const t = useT('ui')
  const clickable = Boolean(onClick)

  function handleKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onClick?.()
    }
  }

  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={onClick}
      onKeyDown={clickable ? handleKey : undefined}
      className={cn(
        'group flex min-h-row items-center gap-3 rounded-control px-3 py-2.5',
        clickable && 'cursor-pointer hover:bg-paper2',
        className,
      )}
    >
      <span className={cn('size-2 shrink-0 rounded-full', STATUS[status].dot)} aria-hidden />
      <span className="sr-only">{t(`status.${status}`)}:</span>
      <div className="min-w-0 flex-1">
        <p className={cn('text-sm font-semibold text-ink', wrap ? 'line-clamp-2' : 'truncate')}>{title}</p>
        {meta && <p className={cn('text-xs text-ink3', wrap ? 'line-clamp-2' : 'truncate')}>{meta}</p>}
      </div>
      {module && <ModuleChip module={module} />}
      {action && (
        <Button
          size="sm"
          variant="outline"
          onClick={(e) => {
            e.stopPropagation()
            action.onClick()
          }}
        >
          {action.label}
        </Button>
      )}
      {clickable && (
        <ChevronRight className="size-4 shrink-0 text-ink3 transition-transform group-hover:translate-x-0.5" aria-hidden />
      )}
    </div>
  )
}
