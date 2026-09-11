import type { StatusKey } from '@/lib/design'
import { formatDate, parseISODate } from '@/lib/format'
import { translate } from '@/i18n'
import type { LeaveRequest } from '@/mock'

/** Working days (Monday–Saturday) from `from` to `to`, inclusive. A half day counts 0.5. */
export function leaveDays({ from, to, halfDay }: { from: string; to: string; halfDay?: boolean }): number {
  if (halfDay) return 0.5
  let n = 0
  const d = parseISODate(from)
  const end = parseISODate(to)
  while (d <= end) {
    if (d.getDay() !== 0) n += 1
    d.setDate(d.getDate() + 1)
  }
  return n
}

/** "Half day", "1 day", "3 days" in the active language (English in the console). */
export const daysText = (n: number) => (n === 0.5 ? translate('common', 'att.halfDay') : translate('common', 'days', { count: n }))

/** "Fri, 18 Sep" or "Wed, 16 Sep – Thu, 17 Sep" */
export const dateRange = (from: string, to: string) =>
  from === to ? formatDate(parseISODate(from)) : `${formatDate(parseISODate(from))} – ${formatDate(parseISODate(to))}`

/** Labels are read in the active language each time (English in the console). */
export const REQUEST_STATUS: Record<LeaveRequest['status'], { label: string; variant: StatusKey }> = {
  pending: {
    get label() {
      return translate('common', 'status.pending')
    },
    variant: 'neutral',
  },
  approved: {
    get label() {
      return translate('common', 'status.approved')
    },
    variant: 'good',
  },
  rejected: {
    get label() {
      return translate('common', 'status.rejected')
    },
    variant: 'bad',
  },
}
