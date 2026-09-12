import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'

/** A grey placeholder block. Pulses, except under prefers-reduced-motion (the global rule stops the animation). */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden className={cn('animate-pulse rounded-control bg-line/70', className)} style={style} />
}

/**
 * The page-level loading state: a header, a row of stat tiles and a table of rows. AppShell shows it for 400ms the first
 * time each page opens in a session, so demos feel like real data is loading.
 */
export function PageSkeleton({ rows = 6 }: { rows?: number }) {
  const t = useT('ui')
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only">{t('loading')}</span>
      <div className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          <Skeleton className="h-7 w-64 max-w-full" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
        <Skeleton className="hidden h-control w-36 shrink-0 sm:block" />
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-paper p-5">
            <Skeleton className="h-4 w-24 max-w-full" />
            <Skeleton className="h-8 w-32 max-w-full" />
            <Skeleton className="h-3 w-20 max-w-full" />
          </div>
        ))}
      </div>
      <div className="overflow-hidden rounded-card border border-line bg-paper">
        <div className="flex h-10 items-center gap-6 border-b border-line bg-paper2 px-4">
          {[24, 32, 20, 28].map((w, i) => (
            <Skeleton key={i} className="h-3" style={{ width: `${w * 4}px` }} />
          ))}
        </div>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex h-row items-center gap-3 border-b border-line px-4 last:border-0 lg:gap-6">
            <Skeleton className="size-7 shrink-0 rounded-full" />
            <Skeleton className="h-3.5 w-48 min-w-0 shrink" />
            <Skeleton className="hidden h-3.5 w-24 sm:block" />
            <Skeleton className="ml-auto h-5 w-16 shrink-0 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  )
}
