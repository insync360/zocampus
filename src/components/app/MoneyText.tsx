import { cn } from '@/lib/utils'
import { formatINR, formatINRShort } from '@/lib/format'

export type MoneyTone = 'default' | 'muted' | 'fin' | 'good' | 'warn' | 'bad'

const TONES: Record<MoneyTone, string> = {
  default: 'text-ink',
  muted: 'text-ink3',
  fin: 'text-fin',
  good: 'text-good',
  warn: 'text-warn',
  bad: 'text-bad',
}

interface MoneyTextProps {
  amount: number
  /** ₹6.2L instead of ₹6,20,000. The full amount shows on hover. */
  short?: boolean
  tone?: MoneyTone
  className?: string
}

export function MoneyText({ amount, short = false, tone = 'default', className }: MoneyTextProps) {
  return (
    <span
      title={short ? formatINR(amount) : undefined}
      className={cn('font-semibold whitespace-nowrap tabular-nums', TONES[tone], className)}
    >
      {short ? formatINRShort(amount) : formatINR(amount)}
    </span>
  )
}
