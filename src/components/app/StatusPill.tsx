import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { STATUS, type StatusKey } from '@/lib/design'
import { useT } from '@/i18n'

interface StatusPillProps {
  variant?: StatusKey
  /** Defaults to the variant name (Good / Attention / Action / Neutral). */
  children?: ReactNode
  size?: 'sm' | 'md'
  className?: string
}

/** Status is shown as a dot + label. Status colours are for pills and dots only. */
export function StatusPill({ variant = 'neutral', children, size = 'md', className }: StatusPillProps) {
  const t = useT('ui')
  const s = STATUS[variant]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap text-ink2 ring-1 ring-inset',
        size === 'sm' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
        s.pill,
        className,
      )}
    >
      <StatusDot variant={variant} />
      {children ?? t(`status.${variant}`)}
    </span>
  )
}

export function StatusDot({ variant = 'neutral', className }: { variant?: StatusKey; className?: string }) {
  return <span className={cn('size-1.5 shrink-0 rounded-full', STATUS[variant].dot, className)} aria-hidden />
}
