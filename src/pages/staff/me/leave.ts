import type { StatusKey } from '@/lib/design'
import { formatDate, parseISODate } from '@/lib/format'
import { translate } from '@/i18n'
import { ApiError } from '@/lib/api'
import { ClaimUploadError } from '@/data/hr/api'
import { actionErrorMessage } from '@/data/people/actions'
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

/** The server's refusal reasons the staff screens say in the reader's language (the `me` locale's `refusal.*` keys). */
const REFUSALS = [
  'overlapping_request',
  'insufficient_balance',
  'no_working_days',
  'too_early',
  'spans_years',
  'outside_year',
  'half_day_range',
  'started',
  'already_closed',
  'already_decided',
  'not_on_staff',
  'expense_too_old',
  'receipt_reused',
] as const
type Refusal = (typeof REFUSALS)[number]

/**
 * Why a leave or claim write didn't go through, in the active language: a refusal the server names by its reason, a bill
 * that couldn't be uploaded, or else the server's own words.
 */
export function hrErrorMessage(error: unknown): string {
  if (error instanceof ClaimUploadError) return translate('me', 'claims.err.upload')
  if (error instanceof ApiError) {
    const reason = (error.details as { reason?: unknown } | null | undefined)?.reason
    if (typeof reason === 'string' && (REFUSALS as readonly string[]).includes(reason)) return translate('me', `refusal.${reason as Refusal}`)
  }
  return actionErrorMessage(error)
}
