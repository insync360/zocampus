import type { ReactNode } from 'react'

/** One titled section of the enquiry panel. */
export function Block({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line py-4 first:pt-0 last:border-0">
      <div className="mb-2.5 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">{title}</h3>
        {aside && <span className="text-xs text-ink3">{aside}</span>}
      </div>
      {children}
    </section>
  )
}
