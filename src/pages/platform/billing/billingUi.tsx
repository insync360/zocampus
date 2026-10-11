import {
  GST_HALF_RATE_BP,
  GST_RATE_BP,
  standingText,
  type InvoiceBalance,
  type InvoiceStanding,
} from '@shared/billing'
import { formatPaise } from '@shared/usage'
import type { StatusKey } from '@/lib/design'
import { StatusPill } from '@/components/app'

/** The standing's colour only repeats its words (Paid, Part paid, Overdue …): the label is always shown. */
const STANDING_VARIANT: Record<InvoiceStanding, StatusKey> = {
  paid: 'good',
  part_paid: 'warn',
  unpaid: 'neutral',
  overdue: 'bad',
  credited: 'neutral',
}

export function StandingPill({ balance, size }: { balance: Pick<InvoiceBalance, 'standing' | 'paidPaise'>; size?: 'sm' | 'md' }) {
  return (
    <StatusPill variant={STANDING_VARIANT[balance.standing]} size={size}>
      {standingText(balance)}
    </StatusPill>
  )
}

/** ₹ in the Indian format, always with paise. */
export const money = (paise: number) => <span className="tabular-nums whitespace-nowrap">{formatPaise(paise)}</span>

/** "9%" for 900 basis points. */
export const pctOf = (bp: number) => `${bp / 100}%`
export const CGST_LABEL = `CGST ${pctOf(GST_HALF_RATE_BP)}`
export const SGST_LABEL = `SGST ${pctOf(GST_HALF_RATE_BP)}`
export const IGST_LABEL = `IGST ${pctOf(GST_RATE_BP)}`

/** The rules, in the words the page states them in (shared/billing.ts holds the arithmetic). */
export const BILLING_RULES: { title: string; text: string }[] = [
  {
    title: 'What a month’s invoice carries',
    text: 'The subscription for the month and one line per paid messaging channel with what the school was billed that month (provider cost plus its markup), taken from the closed month in Usage & cost. Messages sent before a school’s billing started are not invoiced. The demo school, training sandboxes and schools whose billing has not started are never invoiced. No day’s subscription is ever invoiced twice, whatever order months are issued in.',
  },
  {
    title: 'A part month',
    text: 'A school is charged for each day it was on the service, from its billing start date to the day it was offboarded, both included: the monthly price × those days ÷ the days in the month, rounded to the nearest paisa (half a paisa goes up). A full month is exactly the monthly price. Days on which a school is suspended are charged.',
  },
  {
    title: 'Annual prepay',
    text: 'Twelve months at the monthly price, less the school’s discount, invoiced with the first month of each 12-month term. The other months of the term carry messaging only, and no invoice at all when no paid messages were sent. A term is not started while an earlier month’s subscription was never invoiced, and a school that has been offboarded is charged its last days by the day instead of a new term.',
  },
  {
    title: 'GST',
    text: `18% on every line. The place of supply is the school’s state: when it is the supplier’s state the tax is ${CGST_LABEL} + ${SGST_LABEL}, otherwise ${IGST_LABEL}. Each is worked out per line and rounded to the nearest paisa on its own; the invoice totals are the sums of the lines and are not rounded to the rupee.`,
  },
  {
    title: 'Numbers',
    text: 'INV/26-27/00001 for invoices and CRN/26-27/00001 for credit notes: one series each per financial year (April to March), taken in order with no gaps and never used twice.',
  },
  {
    title: 'Corrections',
    text: 'An issued invoice never changes. It is corrected by a credit note against it. Once an invoice is credited in full, the month can be invoiced again with a new number. Nothing is deleted.',
  },
  {
    title: 'Overdue',
    text: 'An invoice is overdue the day after its due date. Reminders are sent by hand. After the grace period, with a reminder sent since the due date, an owner may suspend the school from the invoice. Where no email provider is configured a reminder is only logged, and the owner must confirm having contacted the school. Nothing suspends a school by itself.',
  },
]
