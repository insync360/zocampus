import type { StatusKey } from '@/lib/design'
import { formatDate, formatDayMonth, formatINR, parseISODate } from '@/lib/format'
import type { ClaimStatus, Form16Record, Holiday, SalaryComponent, SalaryComponentKind } from '@/mock'

export const CLAIM_STATUS: Record<ClaimStatus, { variant: StatusKey; label: string }> = {
  submitted: { variant: 'warn', label: 'Waiting' },
  approved: { variant: 'neutral', label: 'Approved' },
  paid: { variant: 'good', label: 'Paid' },
  rejected: { variant: 'bad', label: 'Rejected' },
}

export const FORM16_STATUS: Record<Form16Record['status'], { variant: StatusKey; label: string }> = {
  issued: { variant: 'good', label: 'Issued' },
  pending: { variant: 'warn', label: 'Pending' },
  not_required: { variant: 'neutral', label: 'Not required' },
}

export const KIND_LABEL: Record<SalaryComponentKind, string> = { fixed: 'Fixed', variable: 'Variable (per day)', claim: 'Claim-based' }

export const HOLIDAY_KINDS: Holiday['kind'][] = ['National', 'State', 'Festival', 'School']

/** "40% of basic", "₹1,600 a month", "₹300 a day", "Up to ₹750 a month". */
export function componentValue(c: SalaryComponent): string {
  switch (c.unit) {
    case 'staff':
      return 'From the staff record'
    case 'percent':
      return `${c.value}% of basic`
    case 'month':
      return `${formatINR(c.value)} a month`
    case 'day':
      return `${formatINR(c.value)} a day`
    case 'cap':
      return `Up to ${formatINR(c.value)} a month`
  }
}

/** "Fri, 11 Sep" or "16 Sep – 17 Sep". */
export function dateRange(from: string, to?: string): string {
  return to && to !== from ? `${formatDayMonth(parseISODate(from))} – ${formatDayMonth(parseISODate(to))}` : formatDate(parseISODate(from))
}

/** The payroll month being run and the earliest date a salary change can take effect (the next payroll month). */
export const OPEN_MONTH = '2026-09'
export const NEXT_EFFECTIVE = '2026-10-01'
