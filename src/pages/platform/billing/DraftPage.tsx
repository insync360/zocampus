import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { CircleAlert, FilePlus2, Stamp } from 'lucide-react'
import { formatBillingDay, type InvoiceDraftView } from '@shared/billing'
import { formatPaise, isUsageMonth } from '@shared/usage'
import { formatMonthYear } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { Dialog, EmptyState, PageHeader, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { formatInstant } from '../platformUi'
import type { PlatformOutletContext } from '../PlatformShell'
import { InvoiceSheet } from './InvoiceSheet'
import { TraceCard } from './TraceCard'

/**
 * /platform/billing/drafts/:schoolId/:month (Prompt 32): a school's month as it would be issued now, for the owner to
 * read. A draft is not a tax invoice. Issue gives it the next number of the financial year and freezes it for good.
 */
export default function DraftPage() {
  const { user } = useOutletContext<PlatformOutletContext>()
  const owner = user.role === 'owner'
  const navigate = useNavigate()
  const { schoolId = '', month = '' } = useParams()
  const [draft, setDraft] = useState<InvoiceDraftView | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const back = { to: `/platform/billing?month=${month}`, label: 'Billing' }

  const load = useCallback(() => {
    setError(undefined)
    setDraft(null)
    if (!isUsageMonth(month)) {
      setError('That is not a month.')
      return
    }
    billingApi
      .draft(schoolId, month)
      .then(setDraft)
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load the draft.'))
  }, [schoolId, month])
  useEffect(load, [load])

  async function prepare() {
    setBusy(true)
    try {
      await billingApi.prepareDrafts(month)
      toast.success('Draft prepared', { description: 'Read it through, then issue it.' })
      load()
    } catch (e) {
      toast.error('Draft not prepared', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setBusy(false)
    }
  }

  async function issue() {
    if (!draft) return
    setBusy(true)
    try {
      const view = await billingApi.issue({ schoolId, month, contentHash: draft.contentHash })
      toast.success('Invoice issued', { description: `${view.summary.invoiceNo} · ${formatPaise(view.summary.totalPaise)}` })
      navigate(`/platform/billing/invoices/${view.summary.id}`, { replace: true })
    } catch (e) {
      setConfirming(false)
      toast.error('Invoice not issued', { description: e instanceof ApiError ? e.message : 'Try again.' })
      // The draft may be out of date, or the month already invoiced: show how things stand now.
      load()
    } finally {
      setBusy(false)
    }
  }

  if (error) {
    return (
      <>
        <PageHeader title="Draft invoice" back={back} />
        <EmptyState icon={CircleAlert} title="There is no draft to show" description={error} action={{ label: 'Back to Billing', onClick: () => navigate(back.to) }} />
      </>
    )
  }
  if (!draft) return <Skeleton className="h-96 w-full" />

  const { document } = draft
  const monthLabel = formatMonthYear(document.month, 'en')
  const prepared = draft.preparedAt !== null
  const canIssue = owner && prepared && draft.blockers.length === 0

  return (
    <>
      <PageHeader
        title={`Draft invoice: ${document.buyer.name ?? 'School'}`}
        subtitle={`${monthLabel} · not a tax invoice until it is issued`}
        back={back}
        actions={
          owner && (
            <>
              {!prepared && (
                <Button variant="outline" disabled={busy} onClick={() => void prepare()}>
                  <FilePlus2 aria-hidden />
                  Prepare draft
                </Button>
              )}
              <Button disabled={!canIssue || busy} onClick={() => setConfirming(true)}>
                <Stamp aria-hidden />
                Issue invoice
              </Button>
            </>
          )
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="rounded-card bg-paper p-5 ring-1 ring-line lg:p-8">
          <InvoiceSheet
            kind="draft"
            number={null}
            facts={[
              ['Invoice date', 'The day it is issued'],
              ['Due', `${document.paymentTermsDays} days after the invoice date`],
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
          <section className="rounded-card bg-paper p-4 text-sm ring-1 ring-line" data-testid="draft-status">
            <h2 className="text-sm font-bold text-ink">Before it can be issued</h2>
            {draft.blockers.length > 0 ? (
              <>
                <p className="mt-1 font-semibold text-ink">It can’t be issued yet:</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-ink2">
                  {draft.blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
                {draft.blockers.some((b) => b.startsWith('Supplier settings')) && (
                  <Link to="/platform/billing?tab=supplier" className="mt-2 inline-block font-semibold text-brand hover:underline">
                    Open Supplier details
                  </Link>
                )}
              </>
            ) : prepared ? (
              <p className="mt-1 text-ink2">
                Prepared {formatInstant(draft.preparedAt!)} {draft.preparedBy ? `by ${draft.preparedBy}` : 'by the nightly job'}. Nothing stops it: read it
                through, then issue it.
              </p>
            ) : (
              <p className="mt-1 text-ink2">
                This is how the invoice would read now, but no draft of exactly this has been prepared (or the details it was built from have changed since).
                {owner ? ' Press “Prepare draft”, read it, then issue it.' : ''}
              </p>
            )}
            {document.replacesInvoiceNo && <p className="mt-2 text-ink2">It replaces {document.replacesInvoiceNo}, which was credited in full (revision {document.revision}).</p>}
            {!owner && <p className="mt-2 text-ink2">Only a platform owner issues invoices.</p>}
          </section>
          <TraceCard document={document} />
        </aside>
      </div>

      {confirming && (
        <Dialog
          open
          onOpenChange={(o) => !o && setConfirming(false)}
          title={`Issue the invoice for ${monthLabel}?`}
          description={`${document.buyer.name ?? 'The school'} · ${formatPaise(document.totals.totalPaise)} with GST`}
          footer={
            <>
              <Button variant="outline" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void issue()}>
                Issue invoice
              </Button>
            </>
          }
        >
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink2">
            <li>It gets the next invoice number of the financial year and today’s date ({formatBillingDay(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))} in India).</li>
            <li>From then on it can never be changed or deleted. A mistake is corrected with a credit note against it.</li>
            <li>Nothing is sent to the school until you press “Send invoice” on the issued invoice.</li>
          </ul>
        </Dialog>
      )}
    </>
  )
}
