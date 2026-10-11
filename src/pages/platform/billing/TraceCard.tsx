import { Link } from 'react-router-dom'
import type { InvoiceDocument } from '@shared/billing'
import { formatPaise } from '@shared/usage'
import { formatMonthYear } from '@/lib/format'
import { formatInstant } from '../platformUi'

/**
 * Where a document's figures come from (Prompt 32): the closed usage month and the school's plan, so every amount on
 * an invoice can be followed back to Usage & cost and the message log. Screen only: it is not part of the invoice.
 */
export function TraceCard({ document }: { document: InvoiceDocument }) {
  const { trace } = document
  const monthLabel = formatMonthYear(trace.month, 'en')
  const messaging = document.lines.filter((l) => l.kind === 'messaging').reduce((n, l) => n + l.taxablePaise, 0)
  const subscription = document.lines.find((l) => l.kind === 'subscription')
  const matches = messaging === trace.usageBilledPaise
  const logMatches = trace.messageLogBilledPaise === trace.usageBilledPaise
  return (
    <section className="rounded-card bg-paper p-4 text-sm ring-1 ring-line print:hidden" data-testid="invoice-trace">
      <h2 className="text-sm font-bold text-ink">Where the figures come from</h2>
      <dl className="mt-2 space-y-2 text-ink2">
        <div>
          <dt className="font-semibold text-ink">Usage month</dt>
          <dd>
            {monthLabel}, closed {formatInstant(trace.usageClosedAt)}.{' '}
            <Link to={`/platform/usage?month=${trace.month}`} className="font-semibold text-brand hover:underline">
              Open in Usage &amp; cost
            </Link>
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-ink">Messaging</dt>
          <dd>
            The messaging lines add up to {formatPaise(messaging)}. The closed month billed the school {formatPaise(trace.usageBilledPaise)} from the day its
            billing started (Usage &amp; cost shows the whole month, including any days before that):{' '}
            <strong className="font-semibold text-ink">{matches ? 'they match' : 'they differ'}</strong>. The message log held{' '}
            {formatPaise(trace.messageLogBilledPaise)} for the month when this was {document.lines[0]?.id ? 'issued' : 'drawn up'}:{' '}
            <strong className="font-semibold text-ink">{logMatches ? 'it matches too' : 'it has changed since the month was closed; the closed figure stands'}</strong>.
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-ink">Subscription</dt>
          <dd>
            {subscription
              ? `${
                  trace.priceSource === 'recorded'
                    ? 'The monthly price recorded for the school in the closed month'
                    : 'The school’s plan price now (the closed month recorded none for it)'
                }: ${formatPaise(Number(subscription.detail.monthlyPricePaise ?? 0))} a month${
                  subscription.detail.plan === 'annual'
                    ? `, 12 months, less ${subscription.detail.discountPct ?? 0}%`
                    : `, ${subscription.detail.billedDays ?? '—'} of ${subscription.detail.daysInMonth ?? '—'} days`
                }.`
              : 'None on this document: an earlier invoice already covers these days (an annual prepay term).'}
          </dd>
        </div>
      </dl>
    </section>
  )
}
