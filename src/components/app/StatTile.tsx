import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MODULES, type ModuleKey } from '@/lib/design'

interface StatTileProps {
  label: string
  value: ReactNode
  sub?: ReactNode
  module: ModuleKey
  /** Defaults to the module icon; pass false to hide. */
  icon?: LucideIcon | false
  onClick?: () => void
  /** StatTileLight only: tighter padding and a smaller value, for three tiles in a narrow column. */
  compact?: boolean
  className?: string
}

/** Solid module-coloured tile with white text and a big value. For headline numbers. */
export function StatTile({ label, value, sub, module, icon, onClick, className }: StatTileProps) {
  const m = MODULES[module]
  const Icon = icon === false ? null : (icon ?? m.icon)
  const Comp = onClick ? 'button' : 'div'

  return (
    <Comp
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      className={cn(
        'flex min-w-0 flex-col gap-1 rounded-card p-5 text-left text-white',
        m.bg,
        onClick && 'cursor-pointer transition hover:brightness-110',
        className,
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-white/85">{label}</span>
        {Icon && <Icon className="size-5 shrink-0 text-white/80" aria-hidden />}
      </span>
      <span className="text-3xl leading-tight font-extrabold tracking-tight tabular-nums">{value}</span>
      {sub && <span className="text-sm text-white/80">{sub}</span>}
    </Comp>
  )
}

/** Tinted tile with a module-coloured value. For dense grids. */
export function StatTileLight({ label, value, sub, module, icon, onClick, compact, className }: StatTileProps) {
  const m = MODULES[module]
  const Icon = icon === false ? null : (icon ?? m.icon)
  const Comp = onClick ? 'button' : 'div'

  return (
    <Comp
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      className={cn(
        'flex min-w-0 flex-col gap-0.5 rounded-card text-left ring-1 ring-inset',
        compact ? 'p-3' : 'p-4',
        m.tint,
        m.ring,
        onClick && 'cursor-pointer transition hover:ring-2',
        className,
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink2">{label}</span>
        {Icon && <Icon className={cn('size-4 shrink-0', m.iconText)} aria-hidden />}
      </span>
      <span className={cn('w-fit leading-tight font-extrabold tracking-tight whitespace-nowrap tabular-nums', compact ? 'text-xl' : 'text-2xl', m.text)}>
        {value}
      </span>
      {sub && <span className="text-xs text-ink3">{sub}</span>}
    </Comp>
  )
}
