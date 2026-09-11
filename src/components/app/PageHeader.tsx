import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import type { ModuleKey } from '@/lib/design'
import { ModuleChip } from './ModuleChip'

interface PageHeaderProps {
  title: ReactNode
  subtitle?: ReactNode
  back?: { to: string; label?: string }
  /** Optional module chip shown above the title. */
  module?: ModuleKey
  /** Right-side actions (primary action last). */
  actions?: ReactNode
  className?: string
}

export function PageHeader({ title, subtitle, back, module, actions, className }: PageHeaderProps) {
  const c = useT('common')
  return (
    <header className={cn('flex flex-wrap items-end justify-between gap-4 pb-6', className)}>
      <div className="min-w-0">
        {back && (
          <Link
            to={back.to}
            className="mb-2 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-ink3 hover:text-ink"
          >
            <ArrowLeft className="size-4" aria-hidden />
            {back.label ?? c('back')}
          </Link>
        )}
        {module && <ModuleChip module={module} className="mb-2" />}
        <h1 className="text-2xl font-bold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink3">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}
