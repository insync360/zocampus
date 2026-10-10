import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { BellRing, CircleAlert, FileMinus2, IndianRupee, Printer, Send } from 'lucide-react'
import {
  formatBillingDay,
  INVOICE_PAYMENT_MODE_LABEL,
  type InvoiceNoticeKind,
  type InvoicePaymentView,
  type InvoiceView,
} from '@shared/billing'
import { MESSAGE_STATUS_LABEL, type MessageStatus } from '@shared/uat'
import { formatPaise } from '@shared/usage'
import { formatMonthYear } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { ConfirmDialog, EmptyState, PageHeader, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { formatDay, formatInstant } from '../platformUi'
import type { PlatformOutletContext } from '../PlatformShell'
import { money, StandingPill } from './billingUi'
import { CreditNoteDialog, RecordPaymentDialog, ReversePaymentDialog, SuspendSchoolDialog } from './InvoiceDialogs'
import { InvoiceSheet } from './InvoiceSheet'
import { TraceCard } from './TraceCard'

const card = 'rounded-card bg-paper p-4 text-sm ring-1 ring-line'
const noticeStatus = (status: string) => MESSAGE_STATUS_LABEL[status as MessageStatus] ?? status

type Open = 'payment' | 'credit' | 'suspend' | InvoiceNoticeKind | null

/**
 * /platform/billing/invoices/:id (Prompt 32): an issued tax invoice, exactly as issued, and what has been recorded
 * against it since: payments, credit notes, what was sent to the school. The balance is always worked out from those.
 */
export default function InvoicePage() {
  const { user } = useOutletContext<PlatformOutletContext>()
  const owner = user.role === 'owner'
  const navigate = useNavigate()
  const { id = '' } = useParams()
  const [view, setView] = useState<InvoiceView | null>(null)
  const [error, setError] = useState<string>()
  const [open, setOpen] = useState<Open>(null)
  const [reversing, setReversing] = useState<InvoicePaymentView | null>(null)
  const [sending, setSending] = useState(false)

  const load = useCallback(() => {
    setError(undefined)
    billingApi
      .invoice(id)
      .then(setView)
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load the invoice.'))
  }, [id])
  useEffect(load, [load])

  if (error) {
    return (
      <>
        <PageHeader title="Invoice" back={{ to: '/platform/billing', label: 'Billing' }} />
        <EmptyState icon={CircleAlert} title="Could not show the invoice" description={error} action={{ label: 'Back to Billing', onClick: () => navigate('/platform/billing') }} />
      </>
    )
  }
  if (!view) return <Skeleton className="h-96 w-full" />

  const { summary, document, school } = view
  const { balance } = summary
  const monthLabel = formatMonthYear(summary.month, 'en')
  const done = (next: InvoiceView) => {
    setView(next)
    setOpen(null)
    setReversing(null)
  }

  async function send(kind: InvoiceNoticeKind) {
    setSending(true)
    try {
      const next = await billingApi.sendNotice(summary.id, kind)
      const status = next.notices[0]?.status ?? 'failed'
      if (status === 'delivered' && next.notices[0]?.live === false) {
        toast.info(kind === 'reminder' ? 'Reminder logged, not sent' : 'Invoice logged, not sent', {
          description: 'No email provider is configured here: nothing reached the school.',
        })
      } else if (status === 'delivered') {
        toast.success(kind === 'reminder' ? 'Reminder sent' : 'Invoice sent', { description: `To ${next.notices[0]?.recipientMasked ?? 'the school'}` })
      } else {
        toast.error(kind === 'reminder' ? 'Reminder not delivered' : 'Invoice not delivered', { description: noticeStatus(status) })
      }
      done(next)
    } catch (e) {
      setOpen(null)
      toast.error(kind === 'reminder' ? 'Reminder not sent' : 'Invoice not sent', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setSending(false)
    }
  }

  const fullyCredited = balance.standing === 'credited'
  return (
    <>
      <PageHeader
        title={summary.invoiceNo}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            {school.name} · {monthLabel}
            <StandingPill balance={balance} size="sm" />
          </span>
        }
        back={{ to: `/platform/billing?month=${summary.month}`, label: 'Billing' }}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to={`/platform/print/invoice/${summary.id}`}>
                <Printer aria-hidden />
                Print or save as PDF
              </Link>
            </Button>
            {owner && (
              <>
                <Button variant="outline" disabled={sending} onClick={() => setOpen('invoice')}>
                  <Send aria-hidden />
                  Send invoice
                </Button>
                {balance.outstandingPaise > 0 && (
                  <Button variant="outline" disabled={sending} onClick={() => setOpen('reminder')}>
                    <BellRing aria-hidden />
                    Send reminder
                  </Button>
                )}
                {!fullyCredited && (
                  <Button variant="outline" onClick={() => setOpen('credit')}>
                    <FileMinus2 aria-hidden />
                    Credit note
                  </Button>
                )}
                {balance.outstandingPaise > 0 && (
                  <Button onClick={() => setOpen('payment')}>
                    <IndianRupee aria-hidden />
                    Record payment
                  </Button>
                )}
              </>
            )}
          </>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="rounded-card bg-paper p-5 ring-1 ring-line lg:p-8">
          <InvoiceSheet
            kind="tax_invoice"
            number={summary.invoiceNo}
            facts={[
              ['Invoice date', formatBillingDay(summary.issuedOn)],
              ['Due', formatBillingDay(summary.dueOn)],
              ['For', monthLabel],
            ]}
            supplier={document.supplier}
            buyer={document.buyer}
            placeOfSupply={document.placeOfSupply}
            regime={document.regime}
            lines={document.lines}
            totals={document.totals}
            amountInWords={document.amountInWords}
            bank={document.bank}
            notes={document.notes}
          />
        </div>

        <aside className="space-y-4">
          <section className={card} data-testid="invoice-balance">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">Balance</h2>
              <StandingPill balance={balance} />
            </div>
            <dl className="mt-3 space-y-1.5">
              {(
                [
                  ['Invoice total', money(summary.totalPaise)],
                  ['Credit notes', balance.creditedPaise ? <>− {money(balance.creditedPaise)}</> : money(0)],
                  ['Payments received', balance.paidPaise ? <>− {money(balance.paidPaise)}</> : money(0)],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-ink2">{label}</dt>
                  <dd className="text-right text-ink">{value}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-3 border-t border-line pt-2 text-base">
                <dt className="font-bold text-ink">Outstanding</dt>
                <dd className="text-right font-extrabold text-ink">{money(balance.outstandingPaise)}</dd>
              </div>
              {balance.creditDuePaise > 0 && (
                <div className="flex justify-between gap-3">
                  <dt className="font-semibold text-ink">Owed back to the school</dt>
                  <dd className="text-right font-semibold text-ink">{money(balance.creditDuePaise)}</dd>
                </div>
              )}
            </dl>
            <p className="mt-3 text-xs text-ink3">
              Due {formatDay(summary.dueOn)}
              {balance.standing === 'overdue' ? `: ${balance.daysOverdue} ${balance.daysOverdue === 1 ? 'day' : 'days'} past due` : ''}. Grace period to the end of{' '}
              {formatDay(balance.graceEndsOn)}. Issued {formatInstant(view.issuedAt)}
              {view.issuedBy ? ` by ${view.issuedBy}` : ''}.
            </p>
            {balance.creditDuePaise > 0 && <p className="mt-2 text-xs text-ink3">Refunds are made outside School OS: nothing here pays money out.</p>}
          </section>

          <section className={card} data-testid="invoice-payments">
            <h2 className="text-sm font-bold text-ink">Payments</h2>
            {view.payments.length === 0 ? (
              <p className="mt-1 text-ink2">None recorded yet. {owner && balance.outstandingPaise > 0 ? 'Record each payment as you see it arrive in the bank.' : ''}</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {view.payments.map((p) => (
                  <li key={p.id} className="py-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className={p.reversal ? 'font-semibold text-ink3 line-through' : 'font-semibold text-ink'}>{formatPaise(p.amountPaise)}</p>
                        <p className="text-xs text-ink2">
                          {formatDay(p.paidOn)} · {INVOICE_PAYMENT_MODE_LABEL[p.mode]} · {p.reference}
                        </p>
                        {p.note && <p className="text-xs text-ink3">{p.note}</p>}
                        <p className="text-xs text-ink3">
                          Recorded {formatInstant(p.recordedAt)}
                          {p.recordedBy ? ` by ${p.recordedBy}` : ''}
                        </p>
                        {p.reversal && (
                          <p className="mt-1 text-xs font-semibold text-ink">
                            Reversed {formatInstant(p.reversal.reversedAt)}
                            {p.reversal.reversedBy ? ` by ${p.reversal.reversedBy}` : ''}: {p.reversal.reason}
                          </p>
                        )}
                      </div>
                      {owner && !p.reversal && (
                        <Button variant="outline" size="sm" onClick={() => setReversing(p)}>
                          Reverse
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={card} data-testid="invoice-credit-notes">
            <h2 className="text-sm font-bold text-ink">Credit notes</h2>
            {view.creditNotes.length === 0 ? (
              <p className="mt-1 text-ink2">None. An issued invoice is corrected only by a credit note.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {view.creditNotes.map((c) => (
                  <li key={c.id} className="py-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink tabular-nums">
                          {c.creditNoteNo} · {formatPaise(c.totals.totalPaise)}
                        </p>
                        <p className="text-xs text-ink2">
                          {formatDay(c.issuedOn)}
                          {c.issuedBy ? ` · ${c.issuedBy}` : ''}
                        </p>
                        <p className="text-xs text-ink3">{c.reason}</p>
                      </div>
                      <Button variant="outline" size="sm" asChild>
                        <Link to={`/platform/print/credit-note/${c.id}`}>Print</Link>
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {fullyCredited && (
              <p className="mt-2 text-ink2">
                Credited in full. {monthLabel} can be invoiced again from{' '}
                <Link to={`/platform/billing?month=${summary.month}`} className="font-semibold text-brand hover:underline">
                  Billing → Month
                </Link>
                .
              </p>
            )}
          </section>

          <section className={card} data-testid="invoice-notices">
            <h2 className="text-sm font-bold text-ink">Sent to the school</h2>
            <p className="mt-1 text-xs text-ink3">
              {school.billingEmail ? `Billing email: ${school.billingEmail}` : 'No billing email yet: add one under Billing → Month → Plan.'}
            </p>
            {view.notices.length === 0 ? (
              <p className="mt-1 text-ink2">Nothing has been sent. Issuing an invoice does not send it.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {view.notices.map((n) => (
                  <li key={n.id} className="text-ink2">
                    <span className="font-semibold text-ink">{n.kind === 'reminder' ? 'Reminder' : 'Invoice'}</span> ·{' '}
                    {n.status === 'delivered' && !n.live ? 'Logged only, not sent (no email provider is configured)' : noticeStatus(n.status)} · {n.recipientMasked}
                    <span className="block text-xs text-ink3">
                      {formatInstant(n.sentAt)}
                      {n.sentBy ? ` by ${n.sentBy}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {balance.outstandingPaise > 0 && (
            <section className={card} data-testid="invoice-suspend">
              <h2 className="text-sm font-bold text-ink">If it stays unpaid</h2>
              {view.suspendBlockers.length > 0 ? (
                <>
                  <p className="mt-1 text-ink2">The school can’t be suspended for this invoice yet:</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-ink2">
                    {view.suspendBlockers.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <>
                  <p className="mt-1 text-ink2">
                    The grace period is over and a reminder has gone out since the due date
                    {view.suspendNeedsContactConfirmed ? ' (logged only: no email provider is configured, so you will be asked to confirm you contacted the school)' : ''}.
                    Suspending is your decision: nothing does it by itself.
                  </p>
                  {owner && (
                    <Button variant="destructive" size="sm" className="mt-3" onClick={() => setOpen('suspend')}>
                      Suspend school
                    </Button>
                  )}
                </>
              )}
            </section>
          )}

          <TraceCard document={document} />
        </aside>
      </div>

      {open === 'payment' && <RecordPaymentDialog view={view} onClose={() => setOpen(null)} onDone={done} />}
      {open === 'credit' && <CreditNoteDialog view={view} onClose={() => setOpen(null)} onDone={done} />}
      {open === 'suspend' && <SuspendSchoolDialog view={view} onClose={() => setOpen(null)} onDone={done} />}
      {reversing && <ReversePaymentDialog view={view} payment={reversing} onClose={() => setReversing(null)} onDone={done} />}
      {(open === 'invoice' || open === 'reminder') && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setOpen(null)}
          title={open === 'reminder' ? `Send a reminder for ${summary.invoiceNo}?` : `Send ${summary.invoiceNo} to the school?`}
          description={
            school.billingEmail
              ? `An email with the invoice’s particulars${open === 'reminder' ? ` and the ${formatPaise(balance.outstandingPaise)} outstanding` : ''} goes to ${school.billingEmail}. It carries the invoice’s particulars in text, not the PDF: print the invoice from here and send the signed PDF to the school yourself.`
              : 'The school has no billing email yet. Add one under Billing → Month → Plan, then send.'
          }
          confirmLabel={open === 'reminder' ? 'Send reminder' : 'Send invoice'}
          onConfirm={() => void send(open)}
        />
      )}
    </>
  )
}
