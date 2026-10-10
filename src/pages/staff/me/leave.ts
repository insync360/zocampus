import type { StatusKey } from '@/lib/design'
import { formatDate, parseISODate } from '@/lib/format'
import { translate } from '@/i18n'
import { leaveDaysOf, type LeaveRequest } from '@/mock'

/**
 * Working days a request takes: weekly offs and the school's holidays left out, a half day 0.5. One rule everywhere
 * (leaveDaysOf): a request the API holds carries the server's count; a preview is counted on the school's calendar.
 */
export function leaveDays(request: { from: string; to: string; halfDay?: boolean; days?: number }): number {
  return leaveDaysOf(request)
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
  cancelled: {
    get label() {
      return translate('common', 'status.cancelled')
    },
    variant: 'neutral',
  },
}
