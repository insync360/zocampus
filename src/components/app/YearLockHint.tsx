import { Lock } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { YearWriteBlock } from '@/data/years/mode'

/**
 * Prompt 34: why a write control is disabled while another academic year is in view (a disabled button shows no
 * tooltip). Icon and words, never colour alone. Renders nothing when the year allows the write.
 */
export function YearLockHint({ lock, className }: { lock: YearWriteBlock; className?: string }) {
  if (!lock.blocked) return null
  return (
    <p role="note" className={cn('flex items-start gap-1.5 text-xs font-medium text-ink2', className)}>
      <Lock className="mt-0.5 size-3.5 shrink-0 text-ink3" aria-hidden />
      <span>{lock.reason}</span>
    </p>
  )
}
