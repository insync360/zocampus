import type { StatusKey } from '@/lib/design'
import { formatDate, parseISODate } from '@/lib/format'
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

export const daysText = (n: number) => (n === 0.5 ? 'Half day' : `${n} ${n === 1 ? 'day' : 'days'}`)

/** "Fri, 18 Sep" or "Wed, 16 Sep – Thu, 17 Sep" */
export const dateRange = (from: string, to: string) =>
  from === to ? formatDate(parseISODate(from)) : `${formatDate(parseISODate(from))} – ${formatDate(parseISODate(to))}`

export const REQUEST_STATUS: Record<LeaveRequest['status'], { label: string; variant: StatusKey }> = {
  pending: { label: 'Pending', variant: 'neutral' },
  approved: { label: 'Approved', variant: 'good' },
  rejected: { label: 'Rejected', variant: 'bad' },
}
