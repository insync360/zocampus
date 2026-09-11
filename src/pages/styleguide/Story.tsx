import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-line py-10">
      <h2 className="text-xl font-bold text-ink">{title}</h2>
      {description && <p className="mt-1 max-w-2xl text-sm text-ink3">{description}</p>}
      <div className="mt-6 flex flex-col gap-6">{children}</div>
    </section>
  )
}

export function Story({
  title,
  children,
  className,
  surface = 'paper',
}: {
  title: string
  children: ReactNode
  className?: string
  surface?: 'paper' | 'paper2'
}) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-bold tracking-wide text-ink3 uppercase">{title}</h3>
      <div className={cn('rounded-card border border-line p-5', surface === 'paper2' ? 'bg-paper2' : 'bg-paper', className)}>
        {children}
      </div>
    </div>
  )
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-paper2 px-1.5 py-0.5 font-mono text-[12px] text-ink2">{children}</code>
}
