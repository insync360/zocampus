import { Inbox, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MODULES, type ModuleKey } from '@/lib/design'
import { Button } from '@/components/ui/button'

interface EmptyStateProps {
  icon?: LucideIcon
  title: string
  /** One line: what to do next. */
  description: string
  action?: { label: string; onClick: () => void; icon?: LucideIcon }
  /** Colours the icon badge in the module colour. */
  module?: ModuleKey
  /** Tighter padding and no border, for use inside tables and panels. */
  compact?: boolean
  className?: string
}

export function EmptyState({ icon, title, description, action, module, compact, className }: EmptyStateProps) {
  const Icon = icon ?? (module ? MODULES[module].icon : Inbox)
  const ActionIcon = action?.icon

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center px-6 text-center',
        compact ? 'py-8' : 'rounded-card border border-dashed border-line bg-paper py-14',
        className,
      )}
    >
      <div
        className={cn(
          'mb-3 flex size-12 items-center justify-center rounded-full',
          module ? MODULES[module].soft : 'bg-paper2 text-ink3',
        )}
      >
        <Icon className="size-6" aria-hidden />
      </div>
      <h3 className="text-base font-bold text-ink">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-ink3">{description}</p>
      {action && (
        <Button className="mt-4" onClick={action.onClick}>
          {ActionIcon && <ActionIcon aria-hidden />}
          {action.label}
        </Button>
      )}
    </div>
  )
}
