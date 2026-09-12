import { MonitorSmartphone } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Phone-only notice for the console's densest screens (Prompt 35): the timetable builder and the payroll
 * run still work on a phone, but they are laid out for a laptop or tablet. Hidden from `md` up.
 * The admin console stays in English, so this wording is not translated.
 */
export function BestOnLarger({ what, className }: { what: string; className?: string }) {
  return (
    <p
      role="note"
      className={cn(
        'mb-4 flex items-start gap-2.5 rounded-card bg-paper2 px-4 py-3 text-sm text-ink2 ring-1 ring-line ring-inset md:hidden',
        className,
      )}
    >
      <MonitorSmartphone className="mt-0.5 size-4 shrink-0 text-ink3" aria-hidden />
      <span>
        <span className="font-semibold text-ink">Best on a laptop or tablet.</span> {what} You can still use it here — scroll
        sideways to see every column.
      </span>
    </p>
  )
}
