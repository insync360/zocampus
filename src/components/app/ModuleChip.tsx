import { cn } from '@/lib/utils'
import { MODULES, type ModuleKey } from '@/lib/design'
import { useT } from '@/i18n'

interface ModuleChipProps {
  module: ModuleKey
  /** Defaults to the module name (translated). */
  label?: string
  icon?: boolean
  className?: string
}

export function ModuleChip({ module, label, icon = true, className }: ModuleChipProps) {
  const t = useT('ui')
  const m = MODULES[module]
  const Icon = m.icon
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset',
        module === 'ai' ? 'bg-ai text-white ring-transparent' : [m.tint, m.text, m.ring],
        className,
      )}
    >
      {icon && <Icon className="size-3.5" aria-hidden />}
      {label ?? t(`module.${module}`)}
    </span>
  )
}
