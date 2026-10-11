import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Printer } from 'lucide-react'
import { formatBillingDay, type CreditNoteView, type InvoiceView } from '@shared/billing'
import { formatMonthYear } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { Skeleton, useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { PlatformNotFound } from '../PlatformShell'
import { InvoiceSheet } from './InvoiceSheet'

/**
 * The print views of a tax invoice and a credit note (Prompt 32): no console shell, a screen-only toolbar with Print
 * and Back, and one A4 sheet. "Print" and "Save as PDF" in the browser's dialogue give the PDF. Platform team only:
 * without a platform session the API answers 401 and this shows the console's 404.
 */
function PrintFrame({ docTitle, title, fallback, children }: { docTitle: string; title: string; fallback: string; children: ReactNode }) {
  useRoleAccent('principal')
  const navigate = useNavigate()
  useEffect(() => {
    const previous = document.title
    document.title = docTitle
    return () => {
      document.title = previous
    }
  }, [docTitle])
  return (
    <div className="min-h-screen bg-paper2 print:bg-paper">
      <style>{'@page { size: A4 portrait; margin: 12mm; }'}</style>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-line bg-paper px-6 py-3 print:hidden">
        <Button variant="ghost" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate(fallback))}>
          <ArrowLeft aria-hidden />
          Back
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-ink">{title}</p>
          <p className="truncate text-xs text-ink3">Print it, or choose “Save as PDF” in the print dialogue. A4, portrait.</p>
        </div>
        <Button onClick={() => window.print()}>
          <Printer aria-hidden />
          Print
        </Button>
      </div>
      <div className="flex justify-center px-6 py-8 print:block print:p-0">
        <main className="w-full max-w-[210mm] bg-paper p-10 text-ink shadow-sm ring-1 ring-line print:max-w-none print:p-0 print:shadow-none print:ring-0">{children}</main>
      </div>
    </div>
  )
}

function useLoaded<T>(load: () => Promise<T>, key: string): { data: T | null; missing: boolean; error: string | undefined } {
  const [data, setData] = useState<T | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    let live = true
    load()
      .then((d) => live && setData(d))
      .catch((e: unknown) => {
        if (!live) return
        if (e instanceof ApiError && (e.status === 401 || e.status === 404 || e.status === 400)) setMissing(true)
        else setError(e instanceof ApiError ? e.message : 'Could not load the document.')
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { data, missing, error }
}

const fileName = (no: string, school: string | null) => `${no.replace(/\//g, '-')} ${school ?? ''}`.trim()

/** /platform/print/invoice/:id */
export function PrintInvoice() {
  const { id = '' } = useParams()
  const { data, missing, error } = useLoaded<InvoiceView>(() => billingApi.invoice(id), id)
  if (missing) return <PlatformNotFound />
  if (error) return <p className="p-8 text-sm text-bad">{error}</p>
  if (!data) return <Skeleton className="m-8 h-96" />
  const { summary, document: doc } = data
  return (
    <PrintFrame docTitle={fileName(summary.invoiceNo, doc.buyer.name)} title={`Tax invoice ${summary.invoiceNo}`} fallback={`/platform/billing/invoices/${summary.id}`}>
      <InvoiceSheet
        kind="tax_invoice"
        number={summary.invoiceNo}
        facts={[
          ['Invoice date', formatBillingDay(summary.issuedOn)],
          ['Due', formatBillingDay(summary.dueOn)],
          ['For', formatMonthYear(summary.month, 'en')],
        ]}
        supplier={doc.supplier}
        buyer={doc.buyer}
        placeOfSupply={doc.placeOfSupply}
        regime={doc.regime}
        lines={doc.lines}
        totals={doc.totals}
        amountInWords={doc.amountInWords}
        bank={doc.bank}
        notes={doc.notes}
      />
    </PrintFrame>
  )
}

/** /platform/print/credit-note/:id */
export function PrintCreditNote() {
  const { id = '' } = useParams()
  const { data, missing, error } = useLoaded<CreditNoteView>(() => billingApi.creditNoteView(id), id)
  if (missing) return <PlatformNotFound />
  if (error) return <p className="p-8 text-sm text-bad">{error}</p>
  if (!data) return <Skeleton className="m-8 h-96" />
  return (
    <PrintFrame docTitle={fileName(data.creditNoteNo, data.buyer.name)} title={`Credit note ${data.creditNoteNo}`} fallback={`/platform/billing/invoices/${data.invoiceId}`}>
      <InvoiceSheet
        kind="credit_note"
        number={data.creditNoteNo}
        facts={[
          ['Date', formatBillingDay(data.issuedOn)],
          ['Against invoice', data.invoiceNo],
          ['Invoice date', formatBillingDay(data.invoiceIssuedOn)],
        ]}
        supplier={data.supplier}
        buyer={data.buyer}
        placeOfSupply={data.placeOfSupply}
        regime={data.regime}
        lines={data.lines}
        totals={data.totals}
        amountInWords={data.amountInWords}
        reason={data.reason}
        notes={['GST is credited on each line at the rate the invoice charged it, rounded to the nearest paisa.']}
      />
    </PrintFrame>
  )
}
