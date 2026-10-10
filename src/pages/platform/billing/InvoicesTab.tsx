import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ReceiptIndianRupee } from 'lucide-react'
import { formatBillingDay, type InvoiceList, type InvoiceSummary } from '@shared/billing'
import { formatPaise } from '@shared/usage'
import { formatMonthYear, formatNumber } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { DataTable, EmptyState, Skeleton, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { money, StandingPill } from './billingUi'

type Filter = 'all' | 'outstanding' | 'overdue' | 'paid'
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All invoices' },
  { value: 'outstanding', label: 'With something outstanding' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'paid', label: 'Paid in full' },
]
const PAGE_SIZE = 25

/** Billing → All invoices (Prompt 32): every issued invoice, newest first, with its standing in words. */
export function InvoicesTab() {
  const navigate = useNavigate()
  const [filter, setFilter] = useState<Filter>('all')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<InvoiceList | null>(null)
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    setError(undefined)
    billingApi
      .invoices({ filter, page, pageSize: PAGE_SIZE })
      .then((r) => live && setData(r))
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load the invoices.'))
    return () => {
      live = false
    }
  }, [filter, page, attempt])

  const columns: Column<InvoiceSummary>[] = useMemo(
    () => [
      { id: 'no', header: 'Invoice', hideable: false, cell: (i) => <span className="font-semibold text-ink tabular-nums">{i.invoiceNo}</span> },
      { id: 'school', header: 'School', hideable: false, cell: (i) => i.schoolName },
      { id: 'month', header: 'For', cell: (i) => formatMonthYear(i.month, 'en') },
      { id: 'issued', header: 'Issued', cell: (i) => <span className="whitespace-nowrap">{formatBillingDay(i.issuedOn)}</span> },
      { id: 'due', header: 'Due', cell: (i) => <span className="whitespace-nowrap">{formatBillingDay(i.dueOn)}</span> },
      { id: 'total', header: 'Total with GST', align: 'right', cell: (i) => money(i.totalPaise) },
      { id: 'outstanding', header: 'Outstanding', align: 'right', cell: (i) => money(i.balance.outstandingPaise) },
      {
        id: 'standing',
        header: 'Payment',
        hideable: false,
        cell: (i) => (
          <div>
            <StandingPill balance={i.balance} size="sm" />
            {i.balance.standing === 'overdue' && (
              <p className="mt-0.5 text-xs whitespace-nowrap text-ink3">
                {i.balance.daysOverdue} {i.balance.daysOverdue === 1 ? 'day' : 'days'} past due
              </p>
            )}
          </div>
        ),
      },
    ],
    [],
  )

  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">
        <span>{error}</span>
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </Button>
      </div>
    )
  }
  if (!data) return <Skeleton className="h-96 w-full" />
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Select
          value={filter}
          onValueChange={(v) => {
            setFilter(v as Filter)
            setPage(1)
          }}
        >
          <SelectTrigger className="w-64" aria-label="Show">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTERS.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-sm text-ink2" data-testid="invoices-outstanding">
          <strong className="font-semibold text-ink">{formatPaise(data.totals.outstandingPaise)}</strong> outstanding across all invoices ·{' '}
          {formatNumber(data.totals.overdue)} overdue
        </p>
      </div>
      <DataTable
        label="Issued invoices"
        data={data.invoices}
        columns={columns}
        getRowId={(i) => i.id}
        onRowClick={(i) => navigate(`/platform/billing/invoices/${i.id}`)}
        pagination={false}
        controls={false}
        mobileCard={(i) => (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-ink tabular-nums">{i.invoiceNo}</span>
              <StandingPill balance={i.balance} size="sm" />
            </div>
            <p className="text-sm text-ink2">
              {i.schoolName} · {formatMonthYear(i.month, 'en')}
            </p>
            <p className="text-sm text-ink tabular-nums">
              {formatPaise(i.totalPaise)} · outstanding {formatPaise(i.balance.outstandingPaise)}
            </p>
          </div>
        )}
        emptyState={
          <EmptyState
            icon={ReceiptIndianRupee}
            title={filter === 'all' ? 'No invoices issued yet' : 'No invoices match'}
            description={filter === 'all' ? 'Close a month in Usage & cost, prepare its drafts on the Month tab, then read and issue each one.' : 'Choose “All invoices” to see every invoice.'}
          />
        }
      />
      {pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-sm text-ink2">
          <span>
            Page {data.page} of {pages} · {formatNumber(data.total)} invoices
          </span>
          <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <Button variant="outline" size="sm" disabled={data.page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  )
}
