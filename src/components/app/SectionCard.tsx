import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface SectionCardProps {
  title: ReactNode
  /** Muted text next to the title, e.g. a date or count. */
  aside?: ReactNode
  /** Right side of the header, e.g. a "See all" link. */
  action?: ReactNode
  children: ReactNode
  className?: string
}

/** White card with a titled header row. Use for dashboard sections and lists. */
export function SectionCard({ title, aside, action, children, className }: SectionCardProps) {
  return (
    <section className={cn('overflow-hidden rounded-card border border-line bg-paper', className)}>
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="truncate text-base font-bold text-ink">{title}</h2>
          {aside && <span className="shrink-0 text-sm text-ink3">{aside}</span>}
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}
