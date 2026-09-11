import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'

/** The heading of a settings section: title, one line of help and actions on the right. */
export function SectionHeading({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-lg font-bold text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-ink2">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

/** A labelled form field with an optional hint and error. */
export function Field({ id, label, hint, error, className, children }: { id?: string; label: string; hint?: string; error?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={id} className="text-ink2">
        {label}
      </Label>
      {children}
      {error ? <p className="text-xs font-medium text-bad">{error}</p> : hint ? <p className="text-xs text-ink3">{hint}</p> : null}
    </div>
  )
}

/** White card for a block of settings. */
export function Panel({ title, description, children, className }: { title?: string; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-card border border-line bg-paper p-5', className)}>
      {title && <h3 className="text-sm font-bold text-ink">{title}</h3>}
      {description && <p className="mt-0.5 text-sm text-ink2">{description}</p>}
      <div className={cn(title || description ? 'mt-4' : undefined)}>{children}</div>
    </section>
  )
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Every settings section gets a way to jump to another section. */
export interface SectionProps {
  onNavigate: (section: string) => void
}
